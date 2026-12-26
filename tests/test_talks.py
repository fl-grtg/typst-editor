"""Phone remote of a presentation (/api/talk): only the same account, only while it may read the document."""
import asyncio

import pytest
from conftest import login, make_doc, register_user

import backend.main as main
from backend.services import talks

ID, OTHER = "talk0001", "talk0002"


@pytest.fixture(autouse=True)
def _no_talks():
    talks._talks.clear()
    yield
    talks._talks.clear()


def _state(doc, **more):
    return {"id": ID, "doc_id": doc, "slide": 2, "slides": 9, "notes": "Say hello", "clock_ms": 5000, "running": True, **more}


def _share(c, doc, user, role="editor"):
    r = c.post(f"/api/docs/{doc}/share", json={"username": user, "role": role})
    assert r.status_code == 200, r.text


def test_state_round_trip_and_end(c):
    register_user(c, "speaker")
    doc = make_doc(c, title="Talk")
    assert c.get("/api/talk").status_code == 404
    assert c.put("/api/talk", json=_state(doc, start=True)).status_code == 200
    got = c.get("/api/talk").json()
    assert (got["id"], got["slide"], got["notes"], got["clock_ms"]) == (ID, 2, "Say hello", 5000)
    assert got["age_ms"] >= 0 and "doc_id" not in got
    assert c.delete(f"/api/talk/{OTHER}").status_code == 200  # another tab's late goodbye ends nothing
    assert c.get("/api/talk").status_code == 200
    c.delete(f"/api/talk/{ID}")
    assert c.get("/api/talk").status_code == 404


def test_needs_sign_in():
    from fastapi.testclient import TestClient
    with TestClient(main.app) as anon:
        assert anon.get("/api/talk").status_code == 401
        assert anon.put("/api/talk", json=_state("d_x")).status_code == 401
        assert anon.post("/api/talk/command", json={"id": ID, "command": "next"}).status_code == 401
        assert anon.delete(f"/api/talk/{ID}").status_code == 401


def test_other_accounts_see_and_steer_nothing(c):
    register_user(c, "member")
    register_user(c, "speaker")
    doc = make_doc(c, title="Talk")
    _share(c, doc, "member")
    c.put("/api/talk", json=_state(doc, start=True))
    login(c, "member")  # may even edit the document, but it is not their talk
    assert c.get("/api/talk").status_code == 404
    assert c.post("/api/talk/command", json={"id": ID, "command": "next"}).status_code == 404
    c.delete(f"/api/talk/{ID}")
    login(c, "speaker")
    assert c.get("/api/talk").status_code == 200


def test_document_access_is_checked_every_time(c):
    register_user(c, "guest")
    register_user(c, "owner")
    doc = make_doc(c, title="Talk")
    login(c, "guest")
    assert c.put("/api/talk", json=_state(doc, start=True)).status_code == 404
    login(c, "owner")
    _share(c, doc, "guest", "reviewer")
    login(c, "guest")
    assert c.put("/api/talk", json=_state(doc, start=True)).status_code == 200
    login(c, "owner")
    assert c.delete(f"/api/docs/{doc}/share/guest").status_code == 200
    login(c, "guest")
    assert c.get("/api/talk").status_code == 404
    assert c.post("/api/talk/command", json={"id": ID, "command": "next"}).status_code == 404


@pytest.mark.anyio
async def test_command_reaches_only_the_own_streams(c):
    register_user(c, "nosy")
    register_user(c, "speaker")
    doc = make_doc(c, title="Talk")
    entries = {u: (asyncio.get_running_loop(), asyncio.Queue()) for u in ("speaker", "nosy")}
    for u, entry in entries.items():
        main._SIDEBAR_Q.setdefault(u, set()).add(entry)
    try:
        c.put("/api/talk", json=_state(doc, start=True))
        assert c.post("/api/talk/command", json={"id": ID, "command": "next"}).status_code == 200
        q = entries["speaker"][1]
        assert [await asyncio.wait_for(q.get(), 5) for _ in range(2)] == ["talk", f"remote:{ID}.next"]
        assert entries["nosy"][1].empty()
        assert c.post("/api/talk/command", json={"id": ID, "command": "reboot"}).status_code == 400
        assert c.post("/api/talk/command", json={"id": OTHER, "command": "next"}).status_code == 409
    finally:
        for u, entry in entries.items():
            main._SIDEBAR_Q.get(u, set()).discard(entry)


def test_newest_presentation_wins(c, monkeypatch):
    register_user(c, "speaker")
    doc = make_doc(c, title="Talk")
    c.put("/api/talk", json=_state(doc, start=True))
    assert c.put("/api/talk", json=_state(doc, id=OTHER)).status_code == 409
    assert c.put("/api/talk", json=_state(doc, id=OTHER, start=True)).status_code == 200
    assert c.put("/api/talk", json=_state(doc)).status_code == 409  # the older tab stays out
    # after a server restart the running one comes back by itself
    talks._talks.clear()
    assert c.put("/api/talk", json=_state(doc, id=OTHER)).status_code == 200
    # a browser that vanished does not stay on the phone forever
    now = talks.time.monotonic()
    monkeypatch.setattr(talks.time, "monotonic", lambda: now + talks.TTL + 1)
    assert c.get("/api/talk").status_code == 404
    assert c.put("/api/talk", json=_state(doc)).status_code == 200


@pytest.mark.parametrize("bad", [{"next": "https://example.org/x.jpg"}, {"next": "data:image/svg+xml;base64,AAAA"}, {"id": "x"},
                                 {"slide": 0}, {"screen": "red"}, {"notes": "x" * 20_001}])
def test_bad_state_is_refused(c, bad):
    register_user(c, "speaker")
    assert c.put("/api/talk", json=_state(make_doc(c), start=True, **bad)).status_code == 400
