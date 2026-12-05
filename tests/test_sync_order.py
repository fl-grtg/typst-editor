"""Room lifecycle: one ordered save path, pins against eviction, text authoritative on load, trash keeps live edits."""
import asyncio
import threading

import pytest
from conftest import make_doc, register_user
from fastapi import HTTPException
from pycrdt import Doc, Text

from backend import db, sync


def _type(r, s):
    with sync._doc_lock(r), r["doc"].transaction():
        r["doc"].get("typst", type=Text).__iadd__(s)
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
    assert sync.room_text(did) == "old new" and not r["dirty"]
    client = Doc()
    client.apply_update(old.get_update())
    client.apply_update(r["doc"].get_update())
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
    assert sync.room_text(did) == "ab" and sync.rooms[did]["dirty"]
