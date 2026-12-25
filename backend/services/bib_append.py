"""Add one entry to a project's .bib under the project's file lock (Zotero cite, citation lookup)."""
from __future__ import annotations

import asyncio
import re
import sqlite3
from collections.abc import Callable

from fastapi import HTTPException

from backend import db, sync
from backend.services import project_files, projects, quota, zotero_bib
from backend.services.docfiles import check_depth

BIB_SUFFIX = (".bib", ".yaml", ".yml")
# pick(files): path -> bytes of every project bibliography file, live text included. Returns (key, path, entry):
# an entry text to append, or None to cite the entry that is already in `path`.
Pick = Callable[[dict[str, bytes]], tuple[str, str, str | None]]


class _Moved(Exception):
    """The file or its live room changed between the two locks: look again."""


def bib_path(path: str) -> str:
    cleaned = project_files.clean(path, new=False)
    if not cleaned.lower().endswith(".bib"):
        raise HTTPException(400, "Citations can only be added to a .bib file")
    return cleaned


def valid_text(path: str, raw: bytes) -> str:
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(409, f"{path} is not valid UTF-8 - save it as UTF-8 before adding citations") from exc
    try:
        zotero_bib.parse(text.removeprefix("\ufeff"), strict=True, allow_macros=True)
    except ValueError as exc:
        raise HTTPException(409, f"{path} has a BibLaTeX syntax error near: {exc} - fix it before adding citations") from exc
    return text


def _tail(text: str, entry: str) -> str:
    """What to append: one empty line before the entry, nothing of the text removed (a co-author's cursor may be there)."""
    if not text.removeprefix("\ufeff").strip() or re.search(r"\n[ \t\r]*\n\Z", text):
        return entry + "\n"
    return ("\n" if text.endswith("\n") else "\n\n") + entry + "\n"


def _state(con: sqlite3.Connection, project_id: str) -> dict[str, tuple]:
    """What an answer of pick() depends on: version, live room and live text of every bibliography file."""
    out = {}
    for path, version in con.execute("SELECT path, version FROM project_files WHERE project_id=? ORDER BY path", (project_id,)):
        if path.lower().endswith(BIB_SUFFIX):
            key = f"{sync.FILE_ROOM}{project_id}/{path}"
            room = sync.rooms.get(key)
            out[path] = (version, room, room and room.base, sync.room_text(key) if room else None)
    return out


def _refuse_linked(con: sqlite3.Connection, project_id: str, target: str) -> None:
    if con.execute("SELECT 1 FROM zotero_links WHERE project_id=? AND path=?", (project_id, target)).fetchone():
        raise HTTPException(409, "This .bib mirrors a Zotero library: add the item there, or cite into another .bib")


def _unchanged(before: dict[str, tuple], now: dict[str, tuple], key: str, typing: bool) -> bool:
    if before == now:
        return True
    # Somebody keeps typing in a file that takes long to read: go on, unless the new key turned up in the meantime.
    return typing and before.keys() == now.keys() and all(
        a[:3] == b[:3] and (a[3] == b[3] or not re.search(rf"\{{\s*{re.escape(key)}\s*,", b[3], re.IGNORECASE)) for a, b in zip(before.values(), now.values(), strict=True))


def _try(project_id: str, user: str, target: str, pick: Pick, room: sync.Room | None, typing: bool) -> tuple[dict, str | None]:
    """One attempt; the caller holds the save lock of the open room. Returns the answer and the owner when a file was written.
    A big .bib takes seconds to read: that happens before the write transaction, which every other writer waits for."""
    backups: project_files.Backups = {}
    with project_files.lock(project_id):
        con = db.connect()
        try:
            projects.require(con, project_id, user, edit=True, note=False)
            seen = _state(con, project_id)
        finally:
            con.close()
        files = {p: project_files.read(project_id, p) for p in seen}
        key, path, entry = pick(files)
        if entry is None:
            return {"key": key, "bib_path": path, "added": False, "version": seen[path][0]}, None
        text = valid_text(target, files[target]) if target in files else ""
        try:
            with db.tx() as con:
                projects.require(con, project_id, user, edit=True)
                _refuse_linked(con, project_id, target)
                if not _unchanged(seen, _state(con, project_id), key, typing):
                    raise _Moved
                owner = project_files.owner_of(con, project_id)
                done = {"key": key, "bib_path": target, "added": True}
                if room is None:
                    if target not in seen:
                        check_depth(target)
                    elif seen[target][1] is not None:
                        raise _Moved  # opened since the caller looked
                    data = (text + _tail(text, entry)).encode("utf-8")
                    done["version"] = project_files.put(con, project_id, target, data, backups)
                    quota.check_quota(owner, 0, con)
                    return done, owner
                if target not in seen or seen[target][1] is not room or room.base != seen[target][0]:
                    raise _Moved
                quota.check_quota(owner, len(entry.encode("utf-8")) + 3, con)
                sync.append_text(f"{sync.FILE_ROOM}{project_id}/{target}", room, user, lambda live: _tail(live, entry))
                return done, None
        except Exception:
            project_files.undo(backups)
            raise


def _add(project_id: str, user: str, target: str, pick: Pick) -> dict:
    key = f"{sync.FILE_ROOM}{project_id}/{target}"
    for attempt in range(6):
        with sync.held(key) as room:
            if room and not sync.catch_up(key, room):
                room = None  # the file is gone or not text: the flusher closes this room
            try:
                done, owner = _try(project_id, user, target, pick, room, attempt > 1)
            except _Moved:
                continue
        if done["added"] and room:
            sync.saved_or_raise(room, sync.persist(key))  # also notifies, like any live edit
            done["version"] = room.base
        if owner is not None:
            quota.invalidate_quota_cache(owner)
            projects.notify(project_id)
        return done
    raise HTTPException(409, "File changed meanwhile; try again")


async def add_entry(project_id: str, user: str, target: str, pick: Pick) -> dict:
    """An open file gets the entry as a live edit, at the end of what its editors see right now. Written to the disk
    instead, it would have to be merged with their typing, and one side could lose."""
    key = f"{sync.FILE_ROOM}{project_id}/{target}"
    try:
        return await asyncio.to_thread(_add, project_id, user, target, pick)
    finally:
        await sync.send_state(key)  # also when only the save failed: the edit is live
