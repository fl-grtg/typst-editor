"""Yjs-compatible sync server in Python (pycrdt).

Write-behind persistence:
  WS updates only mark rooms dirty; a background flusher persists dirty rooms
  every WRITE_BEHIND_FLUSH_SECONDS and on last disconnect. A `kill -9` loses
  at most WRITE_BEHIND_FLUSH_SECONDS of edits (see the constant below).

No synchronous DB access runs on the event loop in the WS hot path:
  initial checks, room load, role/session/trash rechecks and the final save
  all go through `asyncio.to_thread`. Role, trash status and session live in
  room state and are invalidated on share/unshare/delete/logout.
"""
from __future__ import annotations

import asyncio
import logging
import re
import sqlite3
import threading
import time
from bisect import bisect_left, bisect_right
from collections.abc import Callable, Iterator
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, field
from itertools import accumulate
from typing import Any, Literal
from urllib.parse import urlparse

from fastapi import HTTPException, WebSocket
from fastapi.websockets import WebSocketDisconnect
from pycrdt import Doc, Text

from backend import auth, db, textdiff
from backend.constants import AWARE_MAX, CACHE_TTL, MAX_TXT, MAX_TXT_LABEL, ROOMS_MAX, SESSION_RECHECK_TTL
from backend.services import quota as _quota
from backend.services.locks import _named_lock

log = logging.getLogger("typst.sync")


MSG_SYNC = 0
MSG_AWARENESS = 1
STEP1 = 0
STEP2 = 1
UPDATE = 2

# Max loss window on a hard crash (the documented kill -9 loss bound).
# Flush every 2s + on last disconnect.
WRITE_BEHIND_FLUSH_SECONDS = 2.0
# Short-lived quota cache in sync.py ONLY (quota internals stay in
# services/quota.py). Keyed by owner -> (is_over, monotonic_ts).
QUOTA_CACHE_TTL = 10.0
# Trash-status cache per room (invalidated on drop/kick/delete).
# TTL is 0 (revalidate on every WS message via to_thread): trash/delete must
# kick immediately, like every message did before the cache existed. The room
# still holds the last value (r.trashed) so flush/drop paths share state,
# but message guards never serve stale.
TRASH_CACHE_TTL = 0.0



@dataclass(eq=False)
class Room:
    """One live document or project file: its CRDT, its sockets and their cached verdicts."""
    doc: Doc
    text_len: int = 0
    max_len: int = MAX_TXT
    base: str | None = None  # file rooms: version of the file text the room last merged or saved
    file_text: str = ""  # file rooms: that file text
    conns: set[WebSocket] = field(default_factory=set)
    users: dict[WebSocket, str | None] = field(default_factory=dict)
    tokens: dict[WebSocket, str] = field(default_factory=dict)
    sess_at: dict[WebSocket, float] = field(default_factory=dict)
    role_cache: dict[str, tuple[str | None, float]] = field(default_factory=dict)
    writers: set[str | None] = field(default_factory=set)
    saved: float = 0.0
    dirty: bool = False
    dirty_since: float = 0.0
    trashed: bool = False
    trashed_at: float = 0.0
    trashing: bool = False
    quota_blocked: bool = False
    quota_blocked_at: float = 0.0
    pins: int = 0
    doc_lock: threading.RLock = field(default_factory=threading.RLock)  # every Doc access; RLock: _size_ok nests in handle
    save_lock: threading.RLock = field(default_factory=threading.RLock)  # orders snapshot + commit (_persist); row writers take it too

    def forget(self, ws: WebSocket) -> None:
        self.conns.discard(ws)
        self.users.pop(ws, None)
        self.tokens.pop(ws, None)
        self.sess_at.pop(ws, None)

    def take_writers(self) -> set[str | None]:
        writers, self.writers = self.writers, set()
        return writers


rooms: dict[str, Room] = {}
_sess_cache: dict[str, tuple[str | None, float]] = {}
_quota_cache: dict[str, tuple[bool, float]] = {}
_flush_task: asyncio.Task | None = None

# A socket further behind than this many messages is closed (it reconnects and catches up by sync step 1).
SEND_QUEUE_MAX = 64
_outq: dict[WebSocket, asyncio.Queue] = {}
_pending: set[WebSocket] = set()  # registered sockets whose access is still being rechecked

# Guards the rooms dict and pin counts only: never held across DB I/O (a room
# loads under its own named lock, saves under the room's save_lock).
_ROOMS_LOCK = threading.RLock()


FILE_ROOM = "f:"  # room key of a project text file: f:<project_id>/<path> (services/file_rooms.py)


def online_users(exclude: str) -> dict[str, set[str]]:
    """Other connected users by room. Sockets join and leave on the event loop."""
    with _ROOMS_LOCK:
        return {key: users for key, r in rooms.items()
                if (users := {u for u in r.users.copy().values() if u and u != exclude})}


def _is_file(key: str) -> bool:
    return key.startswith(FILE_ROOM)


def _store(key: str) -> Any:
    """Where a room loads, saves and checks access: the docs table or a project file."""
    if _is_file(key):
        from backend.services import file_rooms
        return file_rooms
    return db


def _owner(key: str) -> str:
    return _store(key).owner(key, "") if _is_file(key) else _quota.doc_owner(key, "")


def _save(key: str, r: Room, yjs: bytes, text: str) -> bool:
    if not _is_file(key):
        return db.save_room(key, yjs, text)
    from backend.services import file_rooms
    v = file_rooms.save_room(key, yjs, text, r.base)  # RuntimeError: written elsewhere since, the flusher merges first
    changed = bool(v and v != r.base)
    if v:
        r.base, r.file_text = v, text
    return changed


def _mark_quota_blocked(r: Room, blocked: bool) -> None:
    r.quota_blocked = blocked
    r.quota_blocked_at = time.monotonic() if blocked else 0.0


def save_status(doc_id: str) -> dict | None:
    """Visible save state for over-quota dirt (B4/G4-4).

    Returns None when no room is cached; otherwise
    {"dirty": bool, "quota_blocked": bool, "quota_blocked_at": float,
     "saved": float}. Over-quota dirt stays dirty + blocked (never silently
    persisted nor dropped); the next connect can surface this to the user.
    """
    r = rooms.get(doc_id)
    if not r:
        return None
    return {"dirty": r.dirty,
            "quota_blocked": r.quota_blocked,
            "quota_blocked_at": r.quota_blocked_at,
            "saved": r.saved}


def _quota_ok_sync(doc_id: str) -> bool:
    """Quota verdict of every persist path, cached per owner for QUOTA_CACHE_TTL (invalidate_quota_cache
    after quota-relevant writes). Fail-closed: any DB error -> False (keep dirty)."""
    try:
        owner = _owner(doc_id)
    except Exception as e:
        log.warning("quota_sync owner failed for %s: %s", doc_id, e)
        return False
    if not owner:
        return False
    now = time.monotonic()
    hit = _quota_cache.get(owner)
    if hit and now - hit[1] < QUOTA_CACHE_TTL:
        return not hit[0]
    try:
        over = _quota.is_over_quota(owner)
    except Exception as e:
        log.warning("quota_sync check failed for %s: %s", doc_id, e)
        return hit[0] is False if hit else False
    _quota_cache[owner] = (over, now)
    if len(_quota_cache) > 5000:
        _quota_cache.clear()
    return not over


def read_var(data: bytes, pos: int) -> tuple[int, int]:
    n = s = 0
    while True:
        if pos >= len(data):
            raise ValueError("short")
        b = data[pos]
        pos += 1
        n |= (b & 0x7F) << s
        s += 7
        if not b & 0x80:
            return n, pos


def write_var(n: int) -> bytes:
    out = bytearray()
    while n > 127:
        out.append(0x80 | (n & 0x7F))
        n >>= 7
    out.append(n)
    return bytes(out)


def blob(*parts: bytes) -> bytes:
    return b"".join(parts)


def _load(doc_id: str) -> Room:
    """A room from the DB: the stored CRDT state brought up to the stored text by spans. The text is
    authoritative (a REST save or restore that died before its CRDT write leaves it newer), and spans keep
    the CRDT identities, so a client still holding that state never gets the text twice."""
    # A file's state, text and version come as one snapshot: a write in between would be seeded over.
    yjs, content, *version = _store(doc_id).get_room_state(doc_id)
    doc: Doc = Doc()
    if yjs:
        try:
            doc.apply_update(yjs)
        except Exception as e:
            log.warning("room %s: corrupt yjs, rebuild from content: %s", doc_id, e)
            doc = Doc()  # fresh: never append content onto half-applied state
    text = doc.get("typst", type=Text)
    old = str(text)
    spans = text_spans(old, content)
    if spans:
        with doc.transaction():
            apply_spans(text, old, spans)
    try:
        trashed_now = _store(doc_id).is_trashed(doc_id)
    except Exception as e:
        log.warning("room %s: trashed check failed, assume open: %s", doc_id, e)
        trashed_now = False
    now = time.monotonic()
    r = Room(doc, text_len=len(content.encode("utf-8")), saved=now, dirty=bool(spans), dirty_since=now if spans else 0.0,
             trashed=trashed_now, trashed_at=now)
    if _is_file(doc_id):
        r.base, r.file_text, r.max_len = version[0], content, _store(doc_id).max_len(doc_id)
    return r


def room(doc_id: str, pin: bool = False) -> Room:
    """The live room of a doc, loaded once (room() runs in worker threads: parallel first connects must
    not create two Docs). pin=True keeps it cached until _unpin: a socket registering, an edit running."""
    with _ROOMS_LOCK:
        r = rooms.get(doc_id)
        if r is not None:
            r.pins = r.pins + pin
            return r
    with _named_lock(f"room:{doc_id}"):  # one loader per doc; its I/O never holds _ROOMS_LOCK
        with _ROOMS_LOCK:
            r = rooms.get(doc_id)
            if r is not None:
                r.pins = r.pins + pin
                return r
            if len(rooms) >= ROOMS_MAX:
                # Soft cap: drop the stalest idle clean room; dirty ones go once the flusher saved them.
                idle = [k for k, v in rooms.items() if not v.conns and not v.dirty and not v.pins]
                if idle:
                    rooms.pop(min(idle, key=lambda k: rooms[k].saved))
        r = _load(doc_id)
        with _ROOMS_LOCK:
            r.pins = int(pin)
            rooms[doc_id] = r
        if r.dirty and not r.trashed:
            _persist(doc_id, r)  # the new CRDT identities are saved at once; a dirty room is never evicted before
    return r


async def _pinned_room(doc_id: str) -> Room:
    """room(doc_id, pin=True) from a worker; a caller cancelled meanwhile still releases the pin."""
    task = asyncio.ensure_future(asyncio.to_thread(room, doc_id, True))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        def release(t: asyncio.Future) -> None:
            if not t.cancelled() and t.exception() is None:
                _unpin(t.result())
        task.add_done_callback(release)
        raise


def loading(doc_id: str) -> Any:
    """The loader lock of a doc's room: a REST write that changes the row without a room holds it,
    so a room loading meanwhile cannot save its older read over that write."""
    return _named_lock(f"room:{doc_id}")


def _hold(stack: ExitStack, doc_id: str) -> Room | None:
    """Pin a doc's open room and hold its save_lock until the stack closes: no flush lands in between."""
    with _ROOMS_LOCK:
        r = rooms.get(doc_id)
        if r is None:
            return None
        r.pins = r.pins + 1
    stack.callback(_unpin, r)
    stack.enter_context(r.save_lock)
    return r


def reopen(doc_id: str) -> None:
    """A restored doc's room (if one outlived the trash) takes edits again. Under the loader lock, like
    trash_snapshots, and only while the row is still live: a newer trash keeps its barrier."""
    with loading(doc_id):
        r = rooms.get(doc_id)
        if r and not fresh_trashed(doc_id):
            with r.doc_lock:
                r.trashed = r.trashing = False


@contextmanager
def held(doc_id: str) -> Iterator[Room | None]:
    """The open room of a doc (or None), pinned and its save_lock held: take it before a write transaction."""
    with ExitStack() as stack:
        yield _hold(stack, doc_id)


@contextmanager
def trash_snapshots(doc_ids: list[str]) -> Iterator[dict[str, tuple[bytes, str]]]:
    """For trash: the latest text of each open room, taken before the write transaction (save_locks
    sorted, like the accepts; no room lock inside the transaction). From the snapshot on the room takes
    no edit (it would be lost): until the trash fails, or for good once it committed (reopen on restore). Over-quota dirt was never saved: left out."""
    snaps: dict[str, tuple[bytes, str]] = {}
    closed: list[tuple[str, Room]] = []
    with ExitStack() as stack:
        try:
            for doc_id in sorted(doc_ids):
                stack.enter_context(loading(doc_id))  # no cold room opens past this snapshot
                r = _hold(stack, doc_id)
                if r is None:
                    continue
                with r.doc_lock:
                    r.trashing = True
                    closed.append((doc_id, r))
                    if not r.quota_blocked:
                        snaps[doc_id] = r.doc.get_update(), str(r.doc.get("typst", type=Text))
            yield snaps
        finally:
            for doc_id, r in closed:
                trashed = fresh_trashed(doc_id)  # committed: the barrier stays until a restore reopens the room (reopen)
                with r.doc_lock:
                    r.trashed, r.trashed_at, r.trashing = trashed, time.monotonic(), trashed


def _unpin(r: Room) -> None:
    with _ROOMS_LOCK:
        r.pins = r.pins - 1


def _pop_idle(doc_id: str, r: Room) -> bool:
    """Forget a room nobody uses: no socket, no unsaved edit, no caller between lookup and use (pins)."""
    with _ROOMS_LOCK:
        if rooms.get(doc_id) is not r or r.conns or r.dirty or r.pins:
            return False
        rooms.pop(doc_id)
    _drop_locks(doc_id)
    return True


async def _role_async(r: Room, user: str, doc_id: str) -> str | None:
    """Cached role without blocking the loop (to_thread on miss)."""
    now = time.monotonic()
    hit = r.role_cache.get(user)
    if hit and now - hit[1] < CACHE_TTL:
        return hit[0]
    try:
        role = await asyncio.to_thread(_store(doc_id).doc_role, user, doc_id)
    except Exception as e:
        log.warning("role_async %s/%s failed: %s", doc_id, user, e)
        return hit[0] if hit else None
    r.role_cache[user] = (role, now)
    return role

async def _session_async(token: str) -> str | None:
    """Cached session check without blocking the loop.

    Fail-closed: any DB exception -> None (no verified user), never a
    stale cached user. A stale True would admit a revoked/expired session.
    """
    now = time.monotonic()
    hit = _sess_cache.get(token)
    if hit and now - hit[1] < SESSION_RECHECK_TTL:
        return hit[0]
    try:
        current = await asyncio.to_thread(auth.verify_session, token)
    except Exception as e:
        log.warning("session_async verify failed: %s", e)
        return None
    _sess_cache[token] = (current, now)
    if len(_sess_cache) > 5000:
        _sess_cache.clear()
    return current


def fresh_trashed(doc_id: str) -> bool:
    """Trashed, or gone: a deleted doc has nothing to save into either."""
    try:
        return _store(doc_id).is_trashed(doc_id) if _is_file(doc_id) else db.trashed_or_gone(doc_id)
    except Exception as e:
        log.warning("trashed check failed for %s, keep open/dirty: %s", doc_id, e)
        return False


async def _trashed_async(doc_id: str, r: Room | None = None) -> bool:
    """Room-cached trash status without blocking the loop."""
    now = time.monotonic()
    if r is not None:
        if now - r.trashed_at < TRASH_CACHE_TTL:
            return r.trashed
    try:
        trashed = await asyncio.to_thread(_store(doc_id).is_trashed, doc_id)
    except Exception as e:
        log.warning("trashed_async failed for %s: %s", doc_id, e)
        if r is not None:
            return r.trashed
        return False
    if r is not None:
        r.trashed = trashed
        r.trashed_at = now
    return trashed


def fresh_trashed_ok(doc_id: str) -> bool:
    # True when persisting is safe (doc not trashed).
    return not fresh_trashed(doc_id)


def drop_role_cache(username: str) -> None:
    # Drop cached roles for one user (share/unshare/rename).
    # B1-1: snapshot under _ROOMS_LOCK (room() workers mutate rooms).
    with _ROOMS_LOCK:
        _all = list(rooms.values())
    for r in _all:
        r.role_cache.pop(username, None)


def drop_sess_cache(username: str) -> None:
    # Drop cached session lookups for one user (logout/kick/rename).
    for tok, (u, _ts) in list(_sess_cache.items()):
        if u == username:
            _sess_cache.pop(tok, None)


def _drop_locks(doc_id: str) -> None:
    # Room gone: drop per-doc locks (lazy import keeps sync free of import cycles).
    try:
        from backend.services.locks import _drop_doc_locks
        _drop_doc_locks(doc_id)
    except Exception as e:
        log.warning("drop_locks %s failed: %s", doc_id, e)


def drop_sess_token(token: str) -> str | None:
    # Public API: drop one cached session token, return its user (logout path).
    hit = _sess_cache.pop(token, None)
    if hit and hit[0]:
        drop_sess_cache(hit[0])
        return hit[0]
    return hit[0] if hit else None

def invalidate_quota_cache(owner: str = "") -> None:
    """Drop quota cache entries.

    Call invalidate_quota_cache(owner) after quota-relevant writes
    (avatar, files, templates) so the WS path re-reads instead of serving a
    stale over/under-quota verdict for up to QUOTA_CACHE_TTL.
    """
    if owner:
        _quota_cache.pop(owner, None)
    else:
        _quota_cache.clear()


def _size_ok(r: Room, payload: bytes) -> bool:
    """Whether the room text stays within its limit after payload. Payload bytes over-estimate the added text
    (Yjs metadata), so only an edit near the limit pays for the exact check on a trial copy."""
    if r.text_len + len(payload) <= r.max_len:
        return True
    try:
        with r.doc_lock:  # a flusher snapshot in a worker never races the apply on the loop
            if len(str(r.doc.get("typst", type=Text)).encode("utf-8")) + len(payload) <= r.max_len:
                return True
            src = r.doc.get_update()
        trial: Doc = Doc()
        trial.apply_update(src)
        trial.apply_update(payload)
        return len(str(trial.get("typst", type=Text)).encode("utf-8")) <= r.max_len
    except Exception as e:
        log.warning("size check failed, reject: %s", e)
        return False


def _mark_dirty(doc_id: str, r: Room) -> None:
    now = time.monotonic()
    r.dirty = True
    if not r.dirty_since:
        r.dirty_since = now


async def _flush_one(doc_id: str, r: Room) -> bool:
    """Persist one dirty room via to_thread (flusher + disconnect path)."""
    if not r.dirty:
        return True
    return await asyncio.to_thread(_persist, doc_id, r)


async def _flusher_loop() -> None:
    try:
        while True:
            try:
                await asyncio.sleep(WRITE_BEHIND_FLUSH_SECONDS)
            except asyncio.CancelledError:
                break
            except Exception as e:
                log.warning("flusher sleep failed: %s", e)
                break
            try:
                await sync_file_rooms()
            except Exception as e:
                log.warning("file room sync failed: %s", e)
            # B1-1: snapshot + pops take _ROOMS_LOCK (creator holds it too).
            with _ROOMS_LOCK:
                _snapshot = list(rooms.items())
            for doc_id, r in _snapshot:
                if not r.dirty:
                    continue
                try:
                    await _flush_one(doc_id, r)
                except asyncio.CancelledError:
                    return
                except Exception as e:
                    log.warning("flusher %s failed: %s", doc_id, e)
                _pop_idle(doc_id, r)
    except asyncio.CancelledError as e:
        log.debug("flusher loop cancelled: %s", e)
    except Exception as e:
        log.warning("flusher loop died: %s", e)


PAIRED = 10_000_000  # words compared with words, from where a chance match no longer counts (textdiff.solid)
_TOKEN = re.compile(r"\w+|\s+|.", re.S)
_WORDS = re.compile(r"\w+")
_GOES_ON = re.compile(r"\.?\w")
_CELL, _CELL_BEFORE = re.compile(r"[;,\t]"), re.compile(r"[;,\t]\Z")  # a new table cell behind one, or before it
_CLOSES = re.compile(r'[;,\t)\]}\r\n]|"[;,\t]')
_WORD, _WORD_START, _WORD_END = re.compile(r"\w"), re.compile(r"\w*"), re.compile(r"\w+\Z")


def _fine_spans(old: str, new: str, work: textdiff.Work) -> list[tuple[int, int, str]]:
    """text_spans split into changed words inside each changed block: two edits on one line stay apart,
    while one word changed on both sides stays one span (a clash, never a mix of both)."""
    out = []
    for s, e, n in text_spans(old, new, work, exact=True):
        a, b = _TOKEN.findall(old[s:e]), _TOKEN.findall(n)
        size = len(a) * len(b)
        pos = [0]
        for t in a:
            pos.append(pos[-1] + len(t))
        little = size <= 10_000  # cheap enough to do exactly in any case
        ranges = textdiff.changes(a, b, textdiff.Work() if little else work)
        if size > PAIRED or (work.left <= 0 and (not little or "\n" in old[s:e] + n)):
            ranges = textdiff.solid(a, b, ranges)
        for i1, i2, j1, j2 in ranges:
            gone, new = "".join(a[i1:i2]), "".join(b[j1:j2])
            if gone.isspace() and new.startswith(gone):  # text behind a line break or space, which itself stays
                i1, new = i2, new[len(gone):]
            out.append((s + pos[i1], s + pos[i2], new))
    return out


def _whole_words(old: str, spans: list[tuple[int, int, str]]) -> list[tuple[int, int, str]]:
    """The spans up to the ends of the words they cut: text put next to one never lands inside a word."""
    out: list[tuple[int, int, str]] = []
    last = 0  # where the span before ended by itself
    for s, e, new in spans:
        # Only a word that is cut, or that the new text would join: a cut between two words changes neither.
        head = _WORD_END.search(old, max(last, s - 200), s) if _WORD.search(old[s:s + 1] + new[:1]) else None
        tail = _WORD_START.match(old, e, e + 200) if _WORD.search(old[max(e - 1, 0):e] + new[-1:]) else None
        start, stop = head.start() if head else s, tail.end() if tail else e
        new = old[start:s] + new + old[e:stop]
        if out and start < out[-1][1]:  # both in one word
            first, after, text = out.pop()
            start, new = first, text[:len(text) - (after - last)] + old[last:start] + new
        out.append((start, stop, new))
        last = e
    return out


def merge3(base: str, ours: str, theirs: str, work: textdiff.Work | None = None, both: bool = True, mine: list[tuple[int, int, str]] | None = None) -> str:
    """Their changes (base -> theirs) on top of ours (base -> ours); where both changed the same word, ours wins. Where they
    added more than that, or the diff was cut short and a span can hold more than the clash, their lines stay below ours
    (both=False: ours wins there too).
    mine: _linear_spans(base, ours) when known, for a merge without a budget."""
    if ours == base or theirs == ours:
        return theirs
    if theirs == base:
        return ours
    work = work or textdiff.Work()
    exact = work.left > 0
    if exact:
        spans = _fine_spans(base, ours, work), _fine_spans(base, theirs, work)
        if work.out:
            spans = _whole_words(base, spans[0]), _whole_words(base, spans[1])
        merged, clash, size = _merge(base, ours, theirs, *spans, both, not work.out)
        if not clash and size <= 1000:
            return merged
    # Rows that repeat can mislead the diff: into a clash that is none, a row at the wrong place, a doubled passage.
    # Item by item both texts of a clash stay, so nothing is lost by taking that merge when it changes much less.
    tight, clash_too, size_too = _merge(base, ours, theirs, mine or _linear_spans(base, ours), _linear_spans(base, theirs), both, False)
    grown = len(ours) + len(theirs) - len(base) + 1000
    return tight if not exact or size_too * 2 < size or (clash and not clash_too) or max(0, len(tight) - grown) * 2 < len(merged) - grown else merged


def _linear_spans(old: str, new: str) -> list[tuple[int, int, str]]:
    return _whole_words(old, _fine_spans(old, new, textdiff.Work(0)))


def _joins(left: str, right: str) -> bool:
    """Whether they make one word, or one number."""
    return bool(_WORD.match(left[-1:]) and _GOES_ON.match(right))


def _words_changed(base: str, spans: list[tuple[int, int, str]]) -> list[int]:
    """For each span how many words its change writes; spans with no word between them are one change."""
    runs: list[list[int]] = []  # (spans, words)
    last = 0
    for s, e, new in spans:
        if not runs or _WORD.search(base, last, s):
            runs.append([0, 0])
        runs[-1][0] += 1
        runs[-1][1] += len(_WORDS.findall(new))
        last = e
    return [words for count, words in runs for _ in range(count)]


def _has(text: str, part: str) -> bool:
    """Whether `part` is in `text`, not inside of other words. A single word has to be at an end: elsewhere it is chance."""
    if not _WORD.search(part):
        return False
    text = text.strip()
    if len(_WORDS.findall(part, 0, 200)) < 2:
        return (text.startswith(part) and not _joins(part, text[len(part):])) or (text.endswith(part) and not _joins(text[:-len(part)], part))
    at = -1
    for _ in range(100):  # each is quick to look at, but there can be as many as letters
        at = text.find(part, at + 1)
        if at < 0:
            break
        if not _joins(text[max(0, at - 1):at], part) and not _joins(part, text[at + len(part):at + len(part) + 2]):
            return True
    return False


def _side_by_side(base: str, at: int, new: str, mine: list[tuple[int, int, str]]) -> str | None:
    """Our insertion and theirs at the same place in one text; None when they cannot share a line."""
    if len(mine) != 1 or mine[0][:2] != (at, at):
        return None
    n, left, right = mine[0][2], base[max(0, at - 1):at], base[at:at + 2]
    ours, typed = n.rstrip(), new.strip()
    if _has(n, typed) or (not typed and new in n):  # the write was made from a text that had it already
        return n
    if _WORD.search(ours) and new.startswith(ours) and not _joins(ours, new[len(ours):len(ours) + 2]):  # and they typed on
        return new if new[len(ours):].startswith(n[len(ours):]) else new.rstrip() + max(n[len(ours):], new[len(new.rstrip()):], key=len)
    shared = _same_start(n, new)
    if _WORD.search(n[:shared]):  # two versions of one text
        return None
    cell, their_cell = _CELL.match(n), _CELL.match(new)
    before, their_before = _CELL_BEFORE.search(n[-1:]), _CELL_BEFORE.search(new[-1:])
    if (cell and their_cell) or (before and their_before) or (_joins(left, n) and _joins(left, new)):
        return None
    # What goes on with the text before the place stays with it, and what belongs to the text after it with that.
    if _joins(left, new) or their_before or (_joins(n, right) and not _joins(new, right)) \
            or (_CLOSES.match(n) and not _CLOSES.match(new)) or (n[0] in "\r\n" and new[0] not in "\r\n"):
        n, new = new, n
    if n[-1:].isspace() or new[0].isspace():
        return n + new
    return n + ("\n" if "\n" in n + new and not _CLOSES.match(new) else ", " if left + right[:1] == "()" else " " if _joins(n, new) else "") + new


def _merge(base: str, ours: str, theirs: str, mine: list[tuple[int, int, str]], others: list[tuple[int, int, str]], both: bool,
           exact: bool) -> tuple[str, bool, int]:
    """(merged text, whether both sides changed one place, how much text the two diffs change).
    both: their lines of such a place stay as lines of their own below ours; inside a line they would break words and table cells.
    exact: the spans are as small as they get, so one changed word of theirs is no more than that and gives way to ours."""
    def clashing(ts: int, te: int, new: str, ms: int, me: int, n: str) -> bool:
        if max(ts, ms) < min(te, me):
            return True
        if exact and (ts == te or ms == me):  # an insertion right at a change: the same word when it continues that one
            put = new if ts == te else n
            if _CELL.match(put) or _CELL_BEFORE.search(put):  # rows that repeat can put cells of two rows next to each other
                return True
            if me <= ts and (_joins(n or base[ms:me], new or base[ts:te]) or _joins(base[ms:me], new)):
                return True
            if te <= ms and (_joins(new or base[ts:te], n or base[ms:me]) or _joins(new, base[ms:me])):
                return True
        left = n if me <= ts else new
        if "\n" in left and left[-1] != "\n":  # it would go on in another line
            return True
        if (ts == te and "\n" in base[ms:me] and new[-1:] != "\n") or (ms == me and "\n" in base[ts:te] and n[-1:] != "\n"):  # the line it was put into goes
            return True
        return ts < ms < te or ms < ts < me or ts == te == ms == me
    starts, ends = [s for s, _, _ in mine], [e for _, e, _ in mine]  # both rise, so only the neighbours can clash
    moved = [0, *accumulate(len(n) - (e - s) for s, e, n in mine)]
    out, at, clash, size, grown, kept_to = [], 0, False, 0, 0, 0
    kept: list[tuple[int, str, bool]] = []  # (where, text, as lines of their own)
    for (ts, te, new), words in zip(others, _words_changed(base, others), strict=True):
        first, last = bisect_left(ends, ts), bisect_right(starts, te)  # overlaps or touches
        side = _side_by_side(base, ts, new, mine[first:last]) if both and ts == te else None
        if side is not None:
            d = moved[first]
            out += [ours[at:ts + d], side]
            size += ts + d - at + len(side)
            at = ts + d + len(mine[first][2])
        elif any(clashing(ts, te, new, *span) for span in mine[first:last]):
            if (ts, te, new) not in mine[first:last]:
                clash = True
                word = exact and words < 2 and (ts < te or _joins(base[max(0, ts - 1):ts], new) or _joins(new, base[ts:ts + 2]))
                if both and not word and new.strip() and all(new != n for _, _, n in mine[first:last]):
                    place = size + max(0, ends[last - 1] + moved[last] - at)
                    top, low = max(kept_to, theirs.rfind("\n", 0, ts + grown) + 1), theirs.find("\n", ts + grown + len(new)) + 1 or len(theirs)
                    if low - top > 5000:  # no table row: only what is new there, apart from the words around it
                        kept.append((place, f" {new.strip()} ", False))
                        grown += len(new) - (te - ts)
                        continue
                    before = set(base[base.rfind("\n", 0, ts) + 1:base.find("\n", te) + 1 or len(base)].splitlines())
                    kept.append((place, "".join(x.rstrip("\r\n") + "\n" for x in theirs[top:low].splitlines() if x not in before), True))
                    kept_to = low
        else:
            d = moved[bisect_right(ends, ts)]
            out += [ours[at:ts + d], new]
            size += ts + d - at + len(new)
            at = te + d
        grown += len(new) - (te - ts)
    merged = "".join([*out, ours[at:]])
    parts, at = [], 0
    for place, lines, whole in kept:
        end = max(at, place if not whole or merged[max(0, place - 1):place] in ("", "\n") else merged.find("\n", place) + 1 or len(merged))
        parts += [merged[at:end], "\n" if whole and lines and end and merged[end - 1] != "\n" else "", lines]
        at = end
    return "".join([*parts, merged[at:]]), clash, sum(e - s + len(n) for s, e, n in [*mine, *others])


def _apply(r: Room, text: Text, places: list[Place], ready: Callable[[], None], done: Callable[[str, str], None]) -> None:
    ready()
    now = str(text)
    if places:
        with r.doc.transaction():
            _put(text, places)
    done(now, str(text) if places else now)


def _over_typing(r: Room, spans: Callable[[str, textdiff.Work], list[tuple[int, int, str]]], ready: Callable[[], None],
                 done: Callable[[str, str], None], keep: bool = True) -> None:
    """Apply spans(live text, work) without holding doc_lock while they are computed (sockets take it on the event loop).
    The room reports what others type meanwhile, and the spans move with it. They are computed again when the typing touched
    one of them, made the text too long, or happened at all (keep=False); the last time under the lock, in linear time.
    Under the lock: ready() may refuse by raising, then the edit, then done(text before, text after)."""
    for _ in range(3):
        if _try_over_typing(r, spans, ready, done, keep):
            return
    with r.doc_lock:
        text = r.doc.get("typst", type=Text)
        now = str(text)
        _apply(r, text, _places(now, spans(now, textdiff.Work(0))), ready, done)


def _try_over_typing(r: Room, spans: Callable[[str, textdiff.Work], list[tuple[int, int, str]]], ready: Callable[[], None],
                     done: Callable[[str, str], None], keep: bool) -> bool:
    typed: list[list[dict]] = []
    with r.doc_lock:
        text = r.doc.get("typst", type=Text)
        old = str(text)
        watch: Any = text.observe(lambda event: typed.append(event.delta))
    places: list[Place] | None = None
    try:
        places = _places(old, spans(old, textdiff.Work()))
    finally:
        with r.doc_lock:
            text.unobserve(watch)
            watch = None  # freed here: an exception carries this frame to another thread, and pycrdt wants it freed where it was made
            for delta in typed:
                places = _shift(places, delta) if places is not None and keep else None
            if places and typed and len(str(text).encode()) + sum(len(new.encode()) - (b1 - b0) for b0, b1, new in places) > r.max_len:
                places = None
            if places is not None:
                _apply(r, text, places, ready, done)
    return places is not None


def _merge_file(key: str, r: Room, version: str, theirs: str, force: bool) -> bytes | None:
    """Merge the file text written elsewhere into the room; returns the update to broadcast. Where the write
    and live edits touch the same span the write wins: it was acknowledged to its writer (accept, MCP, restore)."""
    out: list[bytes | None] = []
    copy = ""  # the live text, when some of it does not stay in the merge
    tries: list[int] = []
    mine: list[tuple[int, int, str]] | None = None

    def spans(ours: str, work: textdiff.Work) -> list[tuple[int, int, str]]:
        nonlocal copy, mine
        copy, merged, budget = "", theirs, work.left
        tries.append(budget)
        if not force:
            if len(tries) == 2:  # typed over once: the last try, under the lock, finds this half of its work done
                mine = _linear_spans(r.file_text, theirs)
            merged = merge3(r.file_text, theirs, ours, work, mine=mine)
            if len(merged.encode()) > r.max_len:  # rows that repeat can mislead the diff into doubling a passage; item by item it does not
                merged = merge3(r.file_text, theirs, ours, textdiff.Work(0), mine=mine)
            if len(merged.encode()) > r.max_len:  # still too long with both texts of each clash
                shorter = merge3(r.file_text, theirs, ours, textdiff.Work(0), both=False, mine=mine)
                if len(shorter.encode()) <= r.max_len:  # else nothing is dropped, and saving reports the size
                    copy, merged = ours, shorter
        return text_spans(ours, merged, textdiff.Work(budget))

    def done(ours: str, merged: str) -> None:
        r.base, r.file_text = version, theirs
        r.text_len = len(merged.encode("utf-8"))
        if merged != ours or merged != theirs:
            _mark_dirty(key, r)  # new CRDT identities are saved too, even when the file bytes stay
        out.append(r.doc.get_update() if merged != ours else None)

    _over_typing(r, spans, lambda: None, done, keep=not force)
    if copy:
        try:
            _store(key).keep(key, copy)
            log.warning("merge %s: too long with both sides, a copy of the live text is in the trash", key)
        except Exception as e:  # the merge itself still has to reach the editors
            log.error("merge %s: no copy of the live text could be kept: %s", key, e)
    return out[0]


def _catch_up(key: str, r: Room, force: bool) -> bytes | None | Literal[False]:
    """Bring a file room up to the file; False when the file is gone. The merge is saved before it is broadcast,
    so a reload after eviction never recreates the same insertion with other CRDT identities."""
    with r.save_lock:
        now = _store(key).current(key)
        if now is None:
            return False
        if now[0] == r.base and not force:
            return None
        update = _merge_file(key, r, now[0], now[1], force)
        if r.dirty:
            _persist(key, r)
        return update


async def sync_file_rooms(prefix: str = FILE_ROOM, force: bool = False) -> None:
    """Live file rooms follow writes from elsewhere (upload, proposal, MCP, restore); a gone file closes its room.
    force: the file text replaces the live text (a project restore)."""
    with _ROOMS_LOCK:
        live = [(k, r) for k, r in rooms.items() if k.startswith(prefix) and _is_file(k)]
    for key, r in live:
        try:
            update = await asyncio.to_thread(_catch_up, key, r, force)
        except Exception as e:  # the other files still follow and get saved
            if force:
                raise
            log.error("file room %s: could not follow its file: %s", key, e)
            continue
        if update is False:
            r.dirty = False  # deleted, moved or no longer text: nothing to save it into
            await drop(key)
        elif update is not None:
            await bcast(r.conns, None, blob(write_var(MSG_SYNC), write_var(UPDATE), write_var(len(update)), update))


async def flush_files(project_id: str) -> bool:
    """Save the project's open file rooms now (archive); False when one still holds unsaved text."""
    prefix = f"{FILE_ROOM}{project_id}/"
    await sync_file_rooms(prefix)  # a room behind its file merges first, else its save is refused
    with _ROOMS_LOCK:
        live = [(k, r) for k, r in rooms.items() if k.startswith(prefix)]
    for key, r in live:
        await asyncio.to_thread(_persist, key, r)
    return not any(r.dirty for _, r in live)


async def kick_project_files(project_id: str, username: str) -> None:
    """Membership changed: the user's file-room connections reconnect with the new role (or not at all)."""
    with _ROOMS_LOCK:
        keys = [k for k in rooms if k.startswith(f"{FILE_ROOM}{project_id}/")]
    for k in keys:
        await kick_user(k, username)


def ensure_flusher() -> None:
    """Start the write-behind flusher task once per loop."""
    global _flush_task
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError as e:
        log.warning("ensure_flusher no running loop: %s", e)
        return
    if _flush_task is not None and not _flush_task.done():
        # Same loop? A task bound to a closed loop is done(); restart then.
        try:
            if _flush_task.get_loop() is loop:
                return
        except Exception as e:
            log.warning("ensure_flusher loop check failed: %s", e)
    try:
        _flush_task = loop.create_task(_flusher_loop(), name="sync-flusher")
    except Exception as e:
        log.warning("ensure_flusher start failed: %s", e)


_tasks: set = set()

async def stop_flusher() -> None:
    """Shutdown: stop the flusher; its in-flight save stays ordered by save_lock, flush_all follows."""
    if _flush_task is not None:
        _flush_task.cancel()
        try:
            await _flush_task
        except asyncio.CancelledError:
            pass


async def _detach(c: WebSocket) -> None:
    """A socket that cannot keep up or failed a send: forget it everywhere and close it (its handler exits)."""
    _outq.pop(c, None)
    with _ROOMS_LOCK:
        _all = list(rooms.values())
    for r in _all:
        r.forget(c)
    try:
        await c.close(code=1011)
    except Exception as e:
        log.debug("detach close failed: %s", e)


async def _drain(c: WebSocket, q: asyncio.Queue) -> None:
    try:
        while not q.empty():
            await asyncio.wait_for(c.send_bytes(q.get_nowait()), 5.0)
    except Exception as e:
        log.warning("bcast send failed, drop conn: %s", e)
        await _detach(c)
    finally:
        if _outq.get(c) is q:
            _outq.pop(c)


def _spawn(coro: Any) -> None:
    t = asyncio.create_task(coro)
    _tasks.add(t)
    t.add_done_callback(_tasks.discard)


async def bcast(conns: set, mine: WebSocket | None, data: bytes) -> None:
    """One bounded, ordered send queue per socket: a slow reader is closed instead of piling up payloads."""
    for c in list(conns):
        if c is mine or c in _pending:
            continue
        q = _outq.get(c)
        if q is None:
            q = _outq[c] = asyncio.Queue(SEND_QUEUE_MAX)
            _spawn(_drain(c, q))
        try:
            q.put_nowait(data)
        except asyncio.QueueFull:
            log.warning("bcast: socket %d messages behind, drop conn", SEND_QUEUE_MAX)
            conns.discard(c)
            _spawn(_detach(c))


async def drop(doc_id: str) -> None:
    r = rooms.get(doc_id)
    if not r:
        return
    r.role_cache.clear()
    r.trashed = False
    r.trashed_at = 0.0
    if r.dirty:
        await asyncio.to_thread(_persist, doc_id, r)  # trashed: skips; over quota or failed: stays dirty
    # Over-quota dirt stays cached for the flusher: pop only when clean (never drop dirt), and never under a pin.
    if not r.dirty:
        with _ROOMS_LOCK:
            if rooms.get(doc_id) is r and not r.pins:
                rooms.pop(doc_id)
        _drop_locks(doc_id)
    for c in list(r.conns):
        try:
            await c.close(code=4403)
        except Exception as e:
            log.warning("drop %s: close failed: %s", doc_id, e)


async def kick_user(doc_id: str, username: str) -> None:
    r = rooms.get(doc_id)
    if not r:
        return
    for c in list(r.conns):
        if r.users.get(c) == username:
            try:
                await c.close(code=4403)
            except Exception as e:
                log.warning("kick_user %s: close failed: %s", doc_id, e)
            r.forget(c)
    r.role_cache.pop(username, None)
    # Share/unshare invalidation: force trash re-read for remaining
    # conns (role change never implies trash change, but re-read is cheap
    # and keeps drop_role_cache/kick_user/drop coherent; delete path uses
    # drop() which already clears trash).
    r.trashed = False
    r.trashed_at = 0.0
    if not r.conns and r.dirty:
        await asyncio.to_thread(_persist, doc_id, r)
    _pop_idle(doc_id, r)


async def kick_all(username: str) -> None:
    drop_sess_cache(username)
    with _ROOMS_LOCK:
        _ids = list(rooms)
    for doc_id in _ids:
        await kick_user(doc_id, username)


def drop_sess_hash(sid_hash: str) -> None:
    """Drop cached session entries whose token hash matches sid_hash (B5).

    The revoke endpoint only knows the stored token_hash, not the plaintext
    token that keys _sess_cache. Iterating + sha() comparison drops exactly
    the revoked entry; callers that only know the username keep using
    drop_sess_cache().
    """
    wanted = (sid_hash or "").strip().lower()
    for tok in list(_sess_cache):
        if wanted and auth.sha(tok or "") == wanted:
            _sess_cache.pop(tok, None)


async def kick_token_hash(sid_hash: str) -> None:
    """Actively close WS conns of one revoked session (B5).

    Single-revoke must kick idle WS clients immediately, not on their next
    message. Matches conns by sha(token) == sid_hash, closes with 4403 and
    drops their room bindings. Rooms that go idle but stay dirty are kept
    for the flusher retry (never silently dropped); clean idle rooms pop.
    """
    wanted = (sid_hash or "").strip().lower()
    if not wanted:
        return
    drop_sess_hash(wanted)
    with _ROOMS_LOCK:
        _ids = list(rooms)
    for doc_id in _ids:
        r = rooms.get(doc_id)
        if not r:
            continue
        for c, tok in list(r.tokens.items()):
            if auth.sha(tok or "") != wanted:
                continue
            try:
                await c.close(code=4403)
            except Exception as e:
                log.warning("kick_token_hash %s: close failed: %s", doc_id, e)
            r.forget(c)
        _pop_idle(doc_id, r)


def _persist(doc_id: str, r: Room) -> bool:
    """The one save path of a room. save_lock orders snapshot and commit, so an older snapshot never lands
    after a newer one (nor after an accept, which writes the row under the same lock); dirty clears only
    when nothing changed since the snapshot.

    Over-quota dirt is never persisted nor dropped: it stays dirty + quota_blocked (save_status) and the
    result is False so callers retry instead of clearing. A trashed doc clears dirty without saving.
    """
    with r.save_lock:
        if not r.dirty or rooms.get(doc_id) is not r:
            return True  # clean: nothing to save; retired: a newer room of this doc may have saved since, this snapshot must not land
        if not fresh_trashed_ok(doc_id):
            r.dirty = False  # trashed or deleted: skip persist into trashed doc
            _mark_quota_blocked(r, False)
            return False
        if not _quota_ok_sync(doc_id):
            _mark_dirty(doc_id, r)
            _mark_quota_blocked(r, True)
            return False
        with r.doc_lock:
            yjs, text = r.doc.get_update(), str(r.doc.get("typst", type=Text))
            writers = frozenset(u for u in r.take_writers() if u)
        try:
            changed = _save(doc_id, r, yjs, text)
        except Exception as e:
            r.writers.update(writers)
            log.warning("persist %s: save failed, keep dirty: %s", doc_id, e)
            _mark_dirty(doc_id, r)
            _mark_quota_blocked(r, getattr(e, "status_code", 0) == 413)
            return False
        with r.doc_lock:
            r.dirty = r.doc.get_update() != yjs
            if not r.dirty:
                r.dirty_since = 0.0
            r.text_len = len(str(r.doc.get("typst", type=Text)).encode("utf-8"))  # typing during the save counts
        r.saved = time.monotonic()
        _mark_quota_blocked(r, False)
    # A last disconnect or explicit save can persist the edit before the periodic flusher.
    if changed and (writers or _is_file(doc_id)):
        try:
            present = frozenset(filter(None, r.users.copy().values()))
            if _is_file(doc_id):
                _store(doc_id).notify_saved(doc_id, writers, present)
            else:
                from backend.services.project_history import auto_document
                auto_document(doc_id, present, writers=writers)
        except Exception as e:
            log.warning("Project checkpoint %s failed: %s", doc_id, e)
    return True


def persist(doc_id: str) -> bool:
    """Save a cached room now (disconnect, REST/MCP paths); False when there is none or it could not be saved."""
    r = rooms.get(doc_id)
    return _persist(doc_id, r) if r else False


def flush_all() -> None:
    """Sync bulk flush (tests/shutdown); same rules as _persist, failures keep dirty for retry."""
    with _ROOMS_LOCK:
        _snapshot = list(rooms.items())
    for doc_id, r in _snapshot:
        if r.dirty and rooms.get(doc_id) is r:
            if _is_file(doc_id) and _catch_up(doc_id, r, False) is not None:
                continue  # merged a write from elsewhere and saved (or the file is gone); the flusher may be stopped already
            _persist(doc_id, r)


def room_snapshot(doc_id: str) -> tuple[bytes, str] | None:
    r = rooms.get(doc_id)
    if not r:
        return None
    with r.doc_lock:
        return r.doc.get_update(), str(r.doc.get("typst", type=Text))


def trash_row(con: sqlite3.Connection, doc_id: str, snaps: dict[str, tuple[bytes, str]]) -> None:
    """Mark a doc trashed inside the caller's transaction, with its room's latest text (trash_snapshots): unsaved live edits go to the trash with it."""
    snap = snaps.get(doc_id)
    if snap:
        con.execute("UPDATE docs SET yjs=?,content=?,trashed=1,updated_at=? WHERE id=?", (snap[0], snap[1], db.now_iso(), doc_id))
    else:
        con.execute("UPDATE docs SET trashed=1,updated_at=? WHERE id=?", (db.now_iso(), doc_id))


def room_text(doc_id: str) -> str | None:
    r = rooms.get(doc_id)
    if not r:
        return None
    try:
        # Read under the per-room lock (writer may apply_update on the loop).
        with r.doc_lock:
            return str(r.doc.get("typst", type=Text))
    except Exception as e:
        log.warning("room_text %s failed: %s", doc_id, e)
        return None


Place = tuple[int, int, str]  # (start, end, replacement) in the UTF-8 bytes of a text


def _same_start(a: str, b: str) -> int:
    """Length of the common start of two texts."""
    n, end = 0, min(len(a), len(b))
    while n < end and a[n:n + 4096] == b[n:n + 4096]:
        n += 4096
    n = min(n, end)
    while n < end and a[n] == b[n]:
        n += 1
    return n


def _changed_middle(a: str, b: str) -> tuple[int, int]:
    """(length of the common start, length of the common end after it)."""
    start = _same_start(a, b)
    most = min(len(a), len(b)) - start
    return start, _same_start(a[len(a) - most:][::-1], b[len(b) - most:][::-1])


def text_spans(old: str, new: str, work: textdiff.Work | None = None, exact: bool = False) -> list[tuple[int, int, str]]:
    """Small (start, end, replacement) character spans turning old into new: line diff, trimmed to the changed characters.
    exact: the lines difflib finds, else equal lines at both ends are set aside first (faster, small where rows repeat)."""
    if old == new:
        return []
    a, b = old.splitlines(True), new.splitlines(True)
    pos = [0]
    for line in a:
        pos.append(pos[-1] + len(line))
    spans = []
    top, low = (0, 0) if exact else textdiff.ends(a, b)
    a, b = a[top:len(a) - low], b[top:len(b) - low]
    ranges = textdiff.changes(a, b, work)
    if exact and work and work.left <= 0:
        ranges = textdiff.solid(a, b, ranges)
    for changed in ranges:
        i1, i2, j1, j2 = (n + top for n in changed)
        o, n = old[pos[i1]:pos[i2]], "".join(b[j1 - top:j2 - top])
        pre, suf = _changed_middle(o, n)
        spans.append((pos[i1] + pre, pos[i2] - suf, n[pre:len(n) - suf]))
    return spans


def _places(old: str, spans: list[tuple[int, int, str]]) -> list[Place]:
    """Spans in characters of `old` as places in its UTF-8 bytes, which is how pycrdt counts."""
    at = byte = 0
    places = []
    for start, end, new in sorted(spans):
        first = byte + len(old[at:start].encode())
        at, byte = end, first + len(old[start:end].encode())
        places.append((first, byte, new))
    return places


def _shift(places: list[Place], delta: list[dict]) -> list[Place] | None:
    """The places after an edit reported by the room (a Yjs delta); None when the edit touched one of them."""
    at, edits = 0, list[tuple[int, int, int]]()  # (start, end, growth) in the text before the edit
    for op in delta:
        if not isinstance(op.get("insert", ""), str):
            return None  # an embedded object
        size = op.get("retain") or op.get("delete") or 0
        if "retain" not in op:
            edits.append((at, at + size, len(op.get("insert", "").encode()) - size))
        at += size
    out: list[Place] = []
    moved = n = 0
    for b0, b1, new in places:
        while n < len(edits) and edits[n][1] < b0:
            moved += edits[n][2]
            n += 1
        if n < len(edits) and edits[n][0] <= b1:
            return None
        out.append((b0 + moved, b1 + moved, new))
    return out


def _put(text: Text, places: list[Place]) -> None:
    """Edit a Yjs text. The middle place goes first, then those of each half: every edit splits a block and copies its rest,
    so from one end 8000 edits in 1 MB took 9 seconds."""
    todo = [(0, len(places), 0)]
    while todo:
        low, high, moved = todo.pop()  # moved: how far the edits already made before these places shifted them
        if low == high:
            continue
        mid = (low + high) // 2
        b0, b1, new = places[mid]
        if b1 > b0:
            del text[b0 + moved:b1 + moved]
        if new:
            text.insert(b0 + moved, new)
        todo += [(low, mid, moved), (mid + 1, high, moved + len(new.encode()) - (b1 - b0))]


def apply_spans(text: Text, old: str, spans: list[tuple[int, int, str]]) -> None:
    """Apply spans of `old`, the current text, to a Yjs text."""
    _put(text, _places(old, spans))


def _edit(doc_id: str, r: Room, fn: Any) -> tuple[str, str]:
    """Typing elsewhere in the text meanwhile stays; when it touched the edit, fn runs again on the new text."""
    out: list[tuple[str, str]] = []

    def spans(old: str, work: textdiff.Work) -> list[tuple[int, int, str]]:
        ready()
        return text_spans(old, fn(old), work)

    def ready() -> None:
        if r.trashing or r.trashed:
            raise HTTPException(410, "In trash - restore first")

    def done(old: str, new: str) -> None:
        if old != new:
            r.text_len = len(new.encode("utf-8"))
            _mark_dirty(doc_id, r)
        out.append((old, new))

    _over_typing(r, spans, ready, done)
    return out[0]


def edit_text(doc_id: str, fn: Any) -> tuple[str, str]:
    """fn(live text) -> new text, may run again when the text changes meanwhile; only the changed spans enter the CRDT, so concurrent typing and cursors survive."""
    r = room(doc_id, pin=True)
    try:
        return _edit(doc_id, r, fn)
    finally:
        _unpin(r)


async def edit_doc(doc_id: str, fn: Any) -> tuple[str, str]:
    """edit_text + persist + broadcast to open editors. The edit is live either way; when it could not be
    saved the caller learns it (413 over quota, else 503) and the flusher keeps retrying."""
    r = await _pinned_room(doc_id)
    try:
        old, new = await asyncio.to_thread(_edit, doc_id, r, fn)
        if old == new and not r.dirty:  # a repeated write after a failed save retries that save instead of claiming success
            return old, new
        saved = await asyncio.to_thread(_persist, doc_id, r)
        await send_state(doc_id)
    finally:
        _unpin(r)
    saved_or_raise(r, saved)
    return old, new


def saved_or_raise(r: Room, saved: bool) -> None:
    if not saved and r.dirty:
        if r.quota_blocked:
            raise HTTPException(413, "Quota exceeded: the edit is live but not saved")
        raise HTTPException(503, "The edit is live but not saved yet; it is retried")


async def send_state(doc_id: str) -> None:
    """Send the open room's state to its editors after an edit made here."""
    r = rooms.get(doc_id)
    if r and r.conns:
        with r.doc_lock:
            update = r.doc.get_update()
        await bcast(r.conns, None, blob(write_var(MSG_SYNC), write_var(UPDATE), write_var(len(update)), update))


def append_text(doc_id: str, r: Room, user: str, tail: Callable[[str], str]) -> None:
    """Add tail(live text) at the end of an open room. No diff: a long file must not hold the room lock."""
    with r.doc_lock:
        if r.trashing or r.trashed:
            raise HTTPException(410, "In trash - restore first")
        text = r.doc.get("typst", type=Text)
        old = str(text)
        size, new = len(old.encode("utf-8")), tail(old)
        if size + len(new.encode("utf-8")) > r.max_len:
            raise HTTPException(413, f"File too large (text {MAX_TXT_LABEL}, .bib 2 MB, other files 10 MB)")
        text.insert(size, new)
        r.text_len = size + len(new.encode("utf-8"))
        r.writers.add(user)
        _mark_dirty(doc_id, r)


def catch_up(key: str, r: Room) -> bool:
    """Merge a write from elsewhere into an open file room now; False when the file is gone. The caller sends the state."""
    return _catch_up(key, r, False) is not False


def set_text(doc_id: str, r: Room, content: str) -> None:
    """The room text becomes `content` by spans: unchanged text keeps its CRDT identities, equal text changes nothing.
    The diff runs outside doc_lock (long repetitive text takes a while, and sockets take that lock on the event loop);
    it is applied only to the text it was computed for."""
    for attempt in range(3):
        with r.doc_lock:
            old = str(r.doc.get("typst", type=Text))
        spans = text_spans(old, content)
        with r.doc_lock:
            text = r.doc.get("typst", type=Text)
            if str(text) != old:
                if attempt < 2:
                    continue  # typed meanwhile: diff again against the new text
                old = str(text)  # still typing: the last try replaces the changed middle under the lock (linear, never a slow diff there)
                a, b = _changed_middle(old, content)
                spans = [(a, len(old) - b, content[a:len(content) - b])] if old != content else []
            if spans:
                with r.doc.transaction():
                    apply_spans(text, old, spans)
                r.text_len = len(content.encode("utf-8"))
                _mark_dirty(doc_id, r)
            return


async def replace_text(doc_id: str, content: str) -> None:
    """The room text becomes `content` (a REST save or restore already wrote the row); text and CRDT are then saved from one snapshot."""
    with _ROOMS_LOCK:
        r = rooms.get(doc_id)
        if not r:
            return  # the next load brings the stored CRDT state up to the new text by spans
        r.pins = r.pins + 1  # the room must stay the one that gets saved, also if its last editor leaves meanwhile
    try:
        await asyncio.to_thread(set_text, doc_id, r, content)  # the diff can take a while on long repetitive text: never on the event loop
        await publish(doc_id)
    finally:
        _unpin(r)


async def publish(doc_id: str) -> None:
    """Save the open room as it is now and send its state to the editors (its text was set already)."""
    r = rooms.get(doc_id)
    if not r:
        return
    await asyncio.to_thread(_persist, doc_id, r)
    await send_state(doc_id)


async def _close(ws: WebSocket, doc_id: str, code: int, why: str) -> None:
    try:
        await ws.close(code=code)
    except Exception as e:
        log.warning("handle %s: close after %s failed: %s", doc_id, why, e)


async def handle(ws: WebSocket, doc_id: str) -> None:
    # No synchronous DB on the event loop. Every DB touch below goes
    # through asyncio.to_thread (directly or via the _*_async helpers that
    # serve room-cached role/trash/session first).
    token = auth.cookie_token(ws.cookies, ws.headers.get("host", ""))
    try:
        user = await asyncio.to_thread(auth.verify_session, token)
        role = await asyncio.to_thread(_store(doc_id).doc_role, user or "", doc_id) if user else None
        trashed = await asyncio.to_thread(_store(doc_id).is_trashed, doc_id) if role else True
    except sqlite3.OperationalError as e:
        log.warning("handle %s: initial check busy: %s", doc_id, e)
        await ws.accept()
        await _close(ws, doc_id, 1011, "busy")
        return
    except Exception as e:
        log.warning("handle %s: initial check failed: %s", doc_id, e)
        await ws.accept()
        await _close(ws, doc_id, 1011, "init-fail")
        return
    if not role or trashed:
        await ws.accept()
        await _close(ws, doc_id, 4403, "no-access")
        return
    await ws.accept()
    origin = ws.headers.get("origin", "") or ws.headers.get("referer", "")
    host = ws.headers.get("host", "")
    if origin and urlparse(origin).netloc.lower() != host.split(",")[-1].strip().lower():
        await _close(ws, doc_id, 4403, "origin")
        return
    try:
        r = await _pinned_room(doc_id)
    except sqlite3.OperationalError as e:
        log.warning("handle %s: room load busy: %s", doc_id, e)
        await _close(ws, doc_id, 1011, "room-busy")
        return
    except Exception as e:
        log.warning("handle %s: room load failed: %s", doc_id, e)
        await _close(ws, doc_id, 1011, "room-fail")
        return
    doc: Doc = r.doc
    # Hold role, trash status and session in room state: users/tokens/
    # sess_at bind each WS to its user + token + last check (used for precise
    # cleanup on bcast-fail/kick/disconnect; the session verdict itself comes
    # from the shared _sess_cache in sync.py via _session_async, invalidated
    # on logout/kick/rename so revoked tokens die on next message).
    _pending.add(ws)  # kicks find it, broadcasts skip it until the recheck below passed
    r.conns.add(ws)
    r.users[ws] = user
    r.tokens[ws] = token
    r.sess_at[ws] = time.monotonic()
    _unpin(r)
    # Surface a pending over-quota block on the next connect (logs +
    # save_status()). The dirt stays cached; the flusher keeps retrying.
    if r.quota_blocked:
        log.warning("handle %s: over-quota dirt pending (save blocked, retrying)", doc_id)
    ensure_flusher()
    aware_n = 0
    aware_win = time.monotonic()
    try:
        # A revocation between the handshake and the registration above missed this socket: check again.
        role = await asyncio.to_thread(_store(doc_id).doc_role, user or "", doc_id)
        if not role or await asyncio.to_thread(auth.verify_session, token) != user or await _trashed_async(doc_id, r):
            await _close(ws, doc_id, 4403, "revoked")
            return
        r.role_cache[user or ""] = (role, time.monotonic())
        _pending.discard(ws)
        try:
            # State vector under the per-room lock (flusher snapshots in workers).
            with r.doc_lock:
                sv = doc.get_state()
        except Exception as e:
            log.warning("handle %s: get_state failed: %s", doc_id, e)
            await _close(ws, doc_id, 1011, "state")
            return
        try:
            await ws.send_bytes(blob(write_var(MSG_SYNC), write_var(STEP1),
                                     write_var(len(sv)), sv))
        except Exception as e:
            log.warning("handle %s: step1 send failed: %s", doc_id, e)
            return
        while True:
            try:
                data = await ws.receive_bytes()
            except (WebSocketDisconnect, RuntimeError) as e:
                log.debug("handle %s: disconnect during receive: %s", doc_id, e)
                break
            except Exception as e:
                log.warning("handle %s: receive failed: %s", doc_id, e)
                break
            # Parse first (sync, no yield) so UPDATE stays atomic.
            # Fresh trash revalidation happens on STEP1 (no mutate yet, yield
            # safe); UPDATE uses room-cached trash/role/session only (no DB
            # when caches are fresh -> no yield -> no cancellation loss on
            # close races, no loop blocker under load). API mutations
            # (share/unshare/delete/logout) already kick/close + invalidate,
            # so cached verdicts here are safe.
            if len(data) > 2 * 1024 * 1024:
                await _close(ws, doc_id, 4409, "oversize-payload")
                break
            try:
                t, p = read_var(data, 0)
            except (ValueError, IndexError) as e:
                log.debug("handle %s: bad varint, skip: %s", doc_id, e)
                continue
            if t == MSG_SYNC:
                try:
                    st, p = read_var(data, p)
                    ln, p = read_var(data, p)
                except (ValueError, IndexError) as e:
                    log.debug("handle %s: bad sync header, skip: %s", doc_id, e)
                    continue
                if ln < 0 or p + ln > len(data):
                    continue
                payload = data[p:p + ln]
                if st == STEP1:
                    # Fresh trash here (yield safe, no mutate yet). This is
                    # what kicks trashed-doc connections promptly.
                    if await _trashed_async(doc_id, r):
                        await _close(ws, doc_id, 4403, "trash")
                        break
                    sess = await _session_async(token)
                    if sess is None:
                        await _close(ws, doc_id, 4403, "session-expiry")
                        break
                    role_now = await _role_async(r, user or "", doc_id)
                    if not role_now:
                        await _close(ws, doc_id, 4403, "role-loss")
                        break
                    try:
                        # Diff under the per-room lock (no await while holding).
                        with r.doc_lock:
                            diff = doc.get_update(payload)
                    except Exception as e:
                        log.warning("handle %s: step1 diff failed: %s", doc_id, e)
                        continue
                    try:
                        await ws.send_bytes(blob(write_var(MSG_SYNC), write_var(STEP2),
                                                 write_var(len(diff)), diff))
                    except Exception as e:
                        log.warning("handle %s: step2 send failed: %s", doc_id, e)
                        break
                elif st in (STEP2, UPDATE) and payload:
                    # Hot path: cached-only guards (no DB when fresh -> no
                    # yield -> atomic apply, no cancellation loss, no blocker).
                    sess = await _session_async(token)
                    if sess is None:
                        await _close(ws, doc_id, 4403, "session-expiry")
                        break
                    role_now = await _role_async(r, user or "", doc_id)
                    if not role_now or r.trashed:
                        await _close(ws, doc_id, 4403, "role-loss")
                        break
                    if role_now == "reviewer":
                        continue
                    # Cheaper size gate (no full doc copy unless near limit).
                    # Room-locked variant (serializes vs flusher snapshots).
                    if not _size_ok(r, payload):
                        await _close(ws, doc_id, 4409, "MAX_TXT")
                        break
                    try:
                        # Atomic apply under the per-room lock; a room being trashed takes nothing (it would be lost).
                        with r.doc_lock:
                            refused = r.trashing
                            if not refused:
                                doc.apply_update(payload)
                                r.writers.add(user)
                    except Exception as e:
                        log.warning("handle %s: apply_update failed: %s", doc_id, e)
                        continue
                    if refused:
                        await _close(ws, doc_id, 4403, "trash")
                        break
                    try:
                        with r.doc_lock:
                            r.text_len = len(str(doc.get("typst", type=Text)).encode("utf-8"))
                    except Exception as e:
                        log.warning("handle %s: text_len update failed: %s", doc_id, e)
                    # Write-behind: mark dirty only. The flusher persists
                    # every WRITE_BEHIND_FLUSH_SECONDS; the final disconnect
                    # below flushes immediately. No DB here.
                    _mark_dirty(doc_id, r)
                    try:
                        await bcast(r.conns, ws, blob(write_var(MSG_SYNC), write_var(UPDATE),
                                                         write_var(len(payload)), payload))
                    except Exception as e:
                        log.warning("handle %s: bcast failed: %s", doc_id, e)
            elif t == MSG_AWARENESS:
                if len(data) > AWARE_MAX:
                    continue
                _now = time.monotonic()
                if _now - aware_win >= 1.0:
                    aware_win, aware_n = _now, 0
                aware_n += 1
                if aware_n > 60:
                    continue  # awareness flood: drop, keep connection
                sess = await _session_async(token)
                if sess is None:
                    await _close(ws, doc_id, 4403, "session-expiry")
                    break
                role_now = await _role_async(r, user or "", doc_id)
                if not role_now or r.trashed:
                    await _close(ws, doc_id, 4403, "role-loss")
                    break
                try:
                    await bcast(r.conns, ws, data)
                except Exception as e:
                    log.warning("handle %s: awareness bcast failed: %s", doc_id, e)
    except sqlite3.OperationalError as e:
        log.warning("handle %s: loop busy: %s", doc_id, e)
        await _close(ws, doc_id, 1011, "loop-busy")
    except (WebSocketDisconnect, RuntimeError) as e:
        log.debug("handle %s: disconnect: %s", doc_id, e)
    except Exception as e:
        log.warning("handle %s: loop failed: %s", doc_id, e)
    finally:
        r.forget(ws)
        # Write-behind: flush on last disconnect, in a worker (a busy save never stalls other sockets).
        # Loss window = WRITE_BEHIND_FLUSH_SECONDS.
        if r.dirty and not r.conns:
            try:
                await asyncio.to_thread(_persist, doc_id, r)
            except Exception as e:
                log.warning("handle %s: final flush failed, the flusher retries: %s", doc_id, e)
        _outq.pop(ws, None)
        _pending.discard(ws)
        _pop_idle(doc_id, r)
