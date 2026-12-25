"""Room lifecycle: one ordered save path, pins against eviction, text authoritative on load, trash keeps live edits."""
import asyncio
import random
import threading

import pytest
from conftest import make_doc, put_file, register_user
from fastapi import HTTPException
from pycrdt import Doc, Text

from backend import db, sync
from backend.services import file_rooms


def _type(r, s):
    with r.doc_lock, r.doc.transaction():
        r.doc.get("typst", type=Text).__iadd__(s)
    sync._mark_dirty("", r)


def test_an_older_snapshot_never_lands_after_a_newer_save(c, monkeypatch):
    register_user(c, "alice")
    did = make_doc(c, "D", "a")
    r = sync.room(did)
    _type(r, "b")
    save, started, release = db.save_room, threading.Event(), threading.Event()

    def slow(doc_id, yjs, text):
        if text == "ab":  # the first flush stalls after its snapshot
            started.set()
            release.wait(5)
        save(doc_id, yjs, text)

    monkeypatch.setattr(db, "save_room", slow)
    first = threading.Thread(target=sync.persist, args=(did,))
    first.start()
    started.wait(5)
    _type(r, "c")
    second = threading.Thread(target=sync.persist, args=(did,))
    second.start()  # waits for the first: snapshot and commit are one step per room
    release.set()
    first.join(5)
    second.join(5)
    assert db.connect().execute("SELECT content FROM docs WHERE id=?", (did,)).fetchone()[0] == "abc"


def test_a_pinned_room_is_never_evicted(c, monkeypatch):
    register_user(c, "alice")
    did, other = make_doc(c, "D", "a"), make_doc(c, "E", "b")
    r = sync.room(did, pin=True)
    monkeypatch.setattr(sync, "ROOMS_MAX", 1)
    sync.room(other)
    assert sync.rooms.get(did) is r
    sync._unpin(r)
    assert sync._pop_idle(did, r)


def test_stored_text_wins_over_an_older_crdt_state_without_doubling(c):
    register_user(c, "alice")
    did = make_doc(c, "D", "x")
    old = Doc()
    old.get("typst", type=Text).insert(0, "old")
    db.save_room(did, old.get_update(), "old")
    with db.tx() as con:  # a REST save that died before its CRDT write
        con.execute("UPDATE docs SET content='old new' WHERE id=?", (did,))
    sync.rooms.pop(did, None)
    r = sync.room(did)
    assert sync.room_text(did) == "old new" and not r.dirty
    client = Doc()
    client.apply_update(old.get_update())
    client.apply_update(r.doc.get_update())
    assert str(client.get("typst", type=Text)) == "old new"  # a client holding the old state gets the change once


def test_trashing_keeps_unsaved_live_edits(c):
    register_user(c, "alice")
    did = make_doc(c, "D", "a")
    r = sync.room(did)
    _type(r, " live")
    assert c.post(f"/api/docs/{did}/trash").status_code == 200
    row = db.connect().execute("SELECT content, trashed FROM docs WHERE id=?", (did,)).fetchone()
    assert row["trashed"] and row["content"] == "a live"


def test_an_edit_that_cannot_be_saved_is_reported(c, monkeypatch):
    register_user(c, "alice")
    did = make_doc(c, "D", "a")
    monkeypatch.setattr(sync, "_quota_ok_sync", lambda _d: False)
    with pytest.raises(HTTPException) as e:
        asyncio.run(sync.edit_doc(did, lambda t: t + "b"))
    assert e.value.status_code == 413
    assert sync.room_text(did) == "ab" and sync.rooms[did].dirty


def test_a_retired_room_never_saves_over_its_successor(c):
    register_user(c, "alice")
    did = make_doc(c, "D", "a")
    old = sync.room(did)
    _type(old, " old")
    sync.rooms.pop(did)  # evicted while a flush of it was still queued
    new = sync.room(did)
    _type(new, " new")
    assert sync.persist(did)
    assert sync._persist(did, old)  # the queued flush of the retired room lands nowhere
    assert db.connect().execute("SELECT content FROM docs WHERE id=?", (did,)).fetchone()[0] == "a new"


def test_stopping_the_flusher_during_a_flush_ends_it(c, monkeypatch):
    register_user(c, "alice")
    did = make_doc(c, "D", "a")
    _type(sync.room(did), "b")

    async def stuck(doc_id, r):
        await asyncio.sleep(3600)

    monkeypatch.setattr(sync, "_flush_one", stuck)
    monkeypatch.setattr(sync, "WRITE_BEHIND_FLUSH_SECONDS", 0)

    async def run():
        sync._flush_task = None
        sync.ensure_flusher()
        await asyncio.sleep(0.05)  # the flusher is inside _flush_one now
        await asyncio.wait_for(sync.stop_flusher(), 2)

    asyncio.run(run())


def test_a_socket_still_being_checked_gets_no_broadcast():
    sent = []

    class Sock:
        async def send_bytes(self, data):
            sent.append(data)

    async def run():
        ok, pending = Sock(), Sock()
        sync._pending.add(pending)
        try:
            await sync.bcast({ok, pending}, None, b"x")
            await asyncio.sleep(0)
        finally:
            sync._pending.discard(pending)
            sync._outq.clear()

    asyncio.run(run())
    assert sent == [b"x"]


def test_trashing_a_project_keeps_unsaved_live_edits(c):
    register_user(c, "alice")
    did = make_doc(c, "D", "a")
    pid = c.get(f"/api/docs/{did}").json()["project_id"]
    _type(sync.room(did), " live")
    assert c.delete(f"/api/projects/{pid}").status_code == 200
    row = db.connect().execute("SELECT content, trashed FROM docs WHERE id=?", (did,)).fetchone()
    assert row["trashed"] and row["content"] == "a live"


def test_a_deleted_doc_leaves_no_dirty_room_behind(c):
    register_user(c, "alice")
    did = make_doc(c, "D", "a")
    r = sync.room(did)
    _type(r, "b")
    with db.tx() as con:
        con.execute("DELETE FROM docs WHERE id=?", (did,))
    assert not sync.persist(did) and not r.dirty


def test_a_save_over_quota_is_reported_as_quota(c, monkeypatch):
    register_user(c, "alice")
    did = make_doc(c, "D", "a")
    r = sync.room(did)
    _type(r, "b")

    def full(*a):
        raise HTTPException(413, "Quota exceeded")

    monkeypatch.setattr(db, "save_room", full)
    assert not sync.persist(did) and r.dirty and r.quota_blocked


def test_a_restore_without_a_room_keeps_the_identities_a_client_holds(c):
    register_user(c, "alice")
    did = make_doc(c, "D", "draft")
    sid = c.post(f"/api/docs/{did}/snapshots", json={}).json()["id"]
    r = sync.room(did)
    _type(r, " more")
    assert sync.persist(did)
    client = Doc()
    client.apply_update(r.doc.get_update())  # an offline browser keeps this state
    sync.rooms.pop(did)
    assert c.post(f"/api/docs/{did}/snapshots/{sid}/restore", json={"force": True}).status_code == 200
    client.apply_update(sync.room(did).doc.get_update())  # it reconnects
    assert str(client.get("typst", type=Text)) == "draft"


def test_the_size_cache_follows_typing_during_a_save(c, monkeypatch):
    register_user(c, "alice")
    did = make_doc(c, "D", "a")
    r = sync.room(did)
    _type(r, "b")
    save = db.save_room

    def typing(doc_id, yjs, text):
        save(doc_id, yjs, text)
        _type(r, "x" * 100)

    monkeypatch.setattr(db, "save_room", typing)
    sync.persist(did)
    assert r.text_len == len(sync.room_text(did).encode())


def test_a_room_being_trashed_takes_no_more_edits_and_a_failed_trash_reopens_it(c):
    register_user(c, "alice")
    did = make_doc(c, "D", "a")
    r = sync.room(did)
    with pytest.raises(RuntimeError), sync.trash_snapshots([did]) as snaps:
        assert snaps[did][1] == "a"
        with pytest.raises(HTTPException) as e:
            sync.edit_text(did, lambda t: t + " late")  # would land after the snapshot and be lost
        assert e.value.status_code == 410
        raise RuntimeError("trash transaction failed")
    assert not r.trashing and sync.edit_text(did, lambda t: t + "b")[1] == "ab"


def test_drop_leaves_a_pinned_room_to_its_holder(c):
    register_user(c, "alice")
    did = make_doc(c, "D", "a")
    r = sync.room(did, pin=True)
    asyncio.run(sync.drop(did))
    assert sync.rooms.get(did) is r
    sync._unpin(r)
    assert sync._pop_idle(did, r)


def test_a_forced_save_keeps_the_identities_of_unchanged_text(c):
    register_user(c, "alice")
    did = make_doc(c, "D", "one two")
    r = sync.room(did)
    client = Doc()
    client.apply_update(r.doc.get_update())
    assert c.post(f"/api/docs/{did}/save", json={"content": "one three", "force": True}).status_code == 200
    client.apply_update(r.doc.get_update())
    assert str(client.get("typst", type=Text)) == "one three"
    assert db.connect().execute("SELECT content FROM docs WHERE id=?", (did,)).fetchone()[0] == "one three"


def test_a_committed_trash_keeps_refusing_edits_until_the_restore(c):
    register_user(c, "alice")
    did = make_doc(c, "D", "a")
    r = sync.room(did, pin=True)  # a pin keeps the room past drop()
    try:
        assert c.post(f"/api/docs/{did}/trash").status_code == 200
        with pytest.raises(HTTPException) as e:
            sync.edit_text(did, lambda t: t + " lost")
        assert e.value.status_code == 410
        assert c.post(f"/api/docs/{did}/restore").status_code == 200
        assert sync.edit_text(did, lambda t: t + "b")[1] == "ab"
    finally:
        sync._unpin(r)


def test_repeating_an_unsaved_write_retries_the_save(c, monkeypatch):
    register_user(c, "alice")
    did = make_doc(c, "D", "a")
    with monkeypatch.context() as m:
        m.setattr(sync, "_quota_ok_sync", lambda _d: False)
        with pytest.raises(HTTPException):
            asyncio.run(sync.edit_doc(did, lambda t: "ab"))
        with pytest.raises(HTTPException):  # same write again: still unsaved, never reported as done
            asyncio.run(sync.edit_doc(did, lambda t: "ab"))
    assert asyncio.run(sync.edit_doc(did, lambda t: "ab")) == ("ab", "ab")
    assert db.connect().execute("SELECT content FROM docs WHERE id=?", (did,)).fetchone()[0] == "ab"


def test_the_locked_fallback_of_set_text_replaces_only_the_changed_middle(c, monkeypatch):
    register_user(c, "alice")
    did = make_doc(c, "D", "one two three")
    r = sync.room(did)
    calls = []
    spans = sync.text_spans

    def busy(old, new):
        calls.append(old)
        _type(r, "!")  # someone types during every unlocked diff
        return spans(old, new)

    monkeypatch.setattr(sync, "text_spans", busy)
    sync.set_text(did, r, "one 2 three")
    assert len(calls) == 3  # three unlocked tries, then the linear fallback under the lock
    assert sync.room_text(did) == "one 2 three"


def _applied(old: str, spans: list[tuple[int, int, str]]) -> str:
    for start, end, new in sorted(spans, reverse=True):
        old = old[:start] + new + old[end:]
    return old


def test_line_diff_of_a_long_text_stays_small_and_bounded():
    paragraphs = [f"Paragraph {i} of a long thesis, größer als sonst." for i in range(20_000)]
    old = "\n\n".join(paragraphs)
    edited = [p.replace("long", "short") if i % 50 == 0 else p for i, p in enumerate(paragraphs)]
    new = "\n\n".join(edited)
    spans = sync.text_spans(old, new)
    assert len(spans) == 400 and all(end - start <= 5 for start, end, _ in spans)
    assert _applied(old, spans) == new
    doc = Doc()
    text = doc.get("typst", type=Text)
    text.insert(0, old)
    sync.apply_spans(text, old, spans)
    assert str(text) == new
    # Equal lines everywhere compare with each other: difflib alone would run for hours.
    same = "a\n" * 200_000
    assert _applied("x\n" + same, sync.text_spans("x\n" + same, same + "y\n")) == same + "y\n"
    assert _applied(old, sync.text_spans(old, new, sync.textdiff.Work(0))) == new


def test_merge_of_many_edits_on_both_sides_keeps_all_of_them():
    base = [f"line {i}\n" for i in range(20_000)]  # comparing every edit with every other one would take minutes
    ours = [("our " + x if i % 4 == 0 else x) for i, x in enumerate(base)]
    theirs = [("their " + x if i % 4 == 2 else x) for i, x in enumerate(base)]
    both = [("our " + x if i % 4 == 0 else "their " + x if i % 4 == 2 else x) for i, x in enumerate(base)]
    assert sync.merge3("".join(base), "".join(ours), "".join(theirs)) == "".join(both)


def test_an_edit_lets_others_type_meanwhile_and_keeps_what_they_typed(c):
    register_user(c, "alice")
    did = make_doc(c, "Edit", "one\n\ntwo\n\nthree\n")
    r = sync.room(did)
    seen = []

    def typed(at: str, new: str) -> None:
        with r.doc_lock:
            text = r.doc.get("typst", type=Text)
            text.insert(len(str(text)[:str(text).index(at)].encode()), new)

    def fn(old: str) -> str:
        seen.append(old)
        if len(seen) == 1:  # from another thread: the room must not be locked while an edit is computed
            t = threading.Thread(target=typed, args=("one", "größer "), daemon=True)
            t.start()
            t.join(5)
            assert not t.is_alive()
        return old.replace("three", "3")

    assert sync.edit_text(did, fn) == ("größer one\n\ntwo\n\nthree\n", "größer one\n\ntwo\n\n3\n")
    assert len(seen) == 1 and sync.room_text(did) == "größer one\n\ntwo\n\n3\n"

    def busy(old: str) -> str:  # typed into the edited line each time: the edit runs again on the new text, at last under the lock
        seen.append(old)
        if len(seen) < 4:
            typed("two", "x")
        return old.replace("two", "2")

    seen.clear()
    assert sync.edit_text(did, busy)[1] == sync.room_text(did) == "größer one\n\nxxx2\n\n3\n"
    assert len(seen) == 4


def test_many_spans_apply_exactly():
    old = "".join(f"Zeile {i} mit größerem Text 😀 und so weiter.\n" for i in range(20_000))
    new = old.replace("größerem", "längerem ß").replace("Zeile 5", "")
    doc = Doc()
    text = doc.get("typst", type=Text)
    text.insert(0, old)
    with doc.transaction():
        sync.apply_spans(text, old, sync.text_spans(old, new))
    assert str(text) == new


def test_places_follow_what_several_people_type(c):
    """Against the slow way: each character knows where it came from, so equal text at the wrong place is noticed."""
    r = random.Random(8)
    typed: list = []
    moved = refused = 0

    def some(most: int) -> str:
        return "".join(r.choice("ab\nc 😀ßé") for _ in range(r.randint(0, most)))

    for _ in range(1500):
        old = some(200) + "Ende"
        cuts = sorted(r.sample(range(len(old) + 1), 4))
        spans = [(s, e, some(4)) for s, e in zip(cuts[::2], cuts[1::2], strict=True)]
        doc = Doc()
        text = doc.get("typst", type=Text)
        text.insert(0, old)
        typed.clear()
        watch = text.observe(lambda event: typed.append(event.delta))
        now = [(x, i) for i, x in enumerate(old)]

        def size(part: list) -> int:
            return len("".join(x for x, _ in part).encode())

        for _ in range(r.randint(1, 3)):
            with doc.transaction():  # one update can hold edits at several places
                for _ in range(r.randint(1, 2)):
                    i, gone, new = r.randint(0, len(now)), r.choice([0, 0, 1, 4]), some(3)
                    at, cut = size(now[:i]), size(now[i:i + gone])
                    if cut:
                        del text[at:at + cut]
                    if new:
                        text.insert(at, new)
                    now[i:i + gone] = [(x, -1) for x in new]
        text.unobserve(watch)
        places = sync._places(old, spans)
        for delta in typed:
            places = sync._shift(places, delta) if places is not None else None
        if places is None:
            refused += 1
            continue
        moved += 1
        for s, e, new in reversed(spans):
            at = next(k for k, (_, i) in enumerate(now) if i == s)
            assert [i for _, i in now[at:at + e - s]] == list(range(s, e)), "typing touched the edit, which had to refuse"
            now[at:at + e - s] = [(x, -2) for x in new]
        with doc.transaction():
            sync._put(text, places)
        assert str(text) == "".join(x for x, _ in now)
    assert moved > 200 and refused > 200


def test_a_merge_too_long_for_both_sides_keeps_a_copy_in_the_trash(c, monkeypatch):
    register_user(c, "alice")
    pid = c.post("/api/projects", json={"title": "P"}).json()["id"]
    base = "eins\n\nzwei\n"
    assert put_file(c, pid, "a.typ", base.encode()).status_code == 200
    key = file_rooms.key(pid, "a.typ")
    r = sync.room(key, pin=True)
    try:
        sync.edit_text(key, lambda t: t.replace("eins", "live " * 10))
        live = sync.room_text(key)
        write = base.replace("eins", "geschrieben " * 5)
        monkeypatch.setattr(sync.textdiff, "BUDGET", 0)  # the diff is cut short: both texts would stay
        with monkeypatch.context() as m:
            m.setattr(file_rooms.project_files, "MAX_TXT", 1000)
            assert put_file(c, pid, "a.typ", write.encode(), force=True).status_code == 200
        r.max_len = len(write) + 5
        asyncio.run(sync.sync_file_rooms(key))
        assert sync.room_text(key) == write
        rows = db.connect().execute("SELECT name,content FROM trash_entries WHERE project_id=?", (pid,)).fetchall()
        assert [(x["name"], bytes(x["content"]).decode()) for x in rows] == [("a.typ", live)]
        r.max_len = 1000  # with room for both, both stay and nothing goes to the trash
        sync.edit_text(key, lambda t: t.replace("geschrieben", "LIVE", 1))
        assert put_file(c, pid, "a.typ", write.replace("geschrieben", "WRITE", 1).encode(), force=True).status_code == 200
        asyncio.run(sync.sync_file_rooms(key))
        assert "LIVE" in sync.room_text(key) and "WRITE" in sync.room_text(key)
        assert db.connect().execute("SELECT COUNT(*) FROM trash_entries").fetchone()[0] == 1
    finally:
        sync._unpin(r)


def test_an_embedded_object_counts_as_typed_into_the_edit():
    assert sync._shift([(50, 51, "x")], [{"retain": 3}, {"insert": {"image": "a.png"}}]) is None


def test_a_refused_edit_does_not_carry_its_subscription_away(c):
    """Its exception goes to another thread, and pycrdt wants a subscription freed where it was made."""
    register_user(c, "alice")
    did = make_doc(c, "D", "a")

    def refuse(_old: str) -> str:
        raise HTTPException(409, "no")

    with pytest.raises(HTTPException) as e:
        asyncio.run(sync.edit_doc(did, refuse))
    frames = [entry.frame.f_locals for entry in e.traceback]
    assert any("watch" in names for names in frames)
    assert not any(type(value).__name__ == "Subscription" for names in frames for value in names.values())
