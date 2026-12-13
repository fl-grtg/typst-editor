"""Exercise the shared editor and real MCP protocol together."""
import shutil

import pytest
from conftest import login, register_user
from test_agent import Agent, doc, make_agent, project
from test_agent_review import members

from backend.services import agents


@pytest.fixture
def team(c):
    register_user(c, "alice")
    pid = project(c)
    did = doc(c, pid, "Main", "Original\n")
    members(c, pid, "bob")
    return c, pid, did, make_agent(c, mode="direct")


@pytest.mark.skipif(not shutil.which("typst"), reason="typst CLI missing")
def test_virtual_imports_render_repair_move_and_accept(team):
    c, pid, did, a = team
    sent = a("propose", project="/Report", ops=[
        {"op": "write", "path": "/Report/part.typ", "content": "#undefined"},
        {"op": "write", "path": "/Report/Draft", "content": '#include "part.typ"'},
        {"op": "move", "path": "/Report/part.typ", "to": "/Report/src/part.typ"},
    ])
    p = sent["proposal"]
    assert a.fail("render", path="/Report/Draft", package=p)["diagnostics"][0]["file"] == "/Report/src/part.typ"
    assert a("read", path="/Report/Draft", package=p, outline=True)["outline"]["imports"][0]["resolves_to"] == "/Report/src/part.typ"
    assert a.fail("read", path="/Report/src/part.typ")["code"] == "not_found"
    fixed = a("edit", path="/Report/src/part.typ", package=p, edits=[{"old": "#undefined", "new": "= Repaired"}])
    assert a("search", path="/Report", package=p, query="Repaired")["hits"][0]["path"] == "/Report/src/part.typ"
    assert a("render", path="/Report/Draft", package=p, pages="1")["revision"] == fixed["revision"]
    assert a("export", path="/Report/Draft", package=p)["mime"] == "application/pdf"
    assert a.fail("merge", project="/Report", package=p, revision=sent["revision"])["code"] == "conflict"
    assert a("merge", project="/Report", package=p, revision=fixed["revision"], dry_run=True, render_path="/Report/Draft")["ok"]
    assert a.fail("read", path="/Report/Draft")["code"] == "not_found"
    assert not a("merge", project="/Report", package=p, revision=fixed["revision"])["open"]
    assert a("render", path="/Report/Draft")["ok"]


def test_review_human_and_select_hunk(team):
    c, pid, did, a = team
    reviewer = make_agent(c, role="reviewer", name="proof")
    login(c, "bob")
    r = c.post(f"/api/projects/{pid}/proposals", json={"title": "Human", "files": [
        {"kind": "document", "doc_id": did, "action": "modify", "base": "Original\n", "content": "New\n",
         "changes": [{"old_string": "Original", "new_string": "New"}]},
        {"kind": "file", "path": "unrelated.typ", "action": "add", "content": "Separate"}
    ]})
    assert r.status_code == 200, r.text
    p = r.json()["id"]
    info = reviewer("read", path="/Report/.proposals/" + p)
    assert info["owner"] == "bob" and not info["agent"]
    rev = info["revision"]
    assert reviewer.fail("merge", project="/Report", package=p, revision=rev)["code"] == "forbidden"
    reviewer("review", path="/Report/Main", package=p, revision=rev, verdict="approve", text="Looks good")
    assert "Looks good" in a("read", path="/Report/Main", package=p)["comments"][0]["text"]
    assert a("read", path="/Report/Main")["comments"] == []
    target = next(f for f in info["files"] if f["kind"] == "document")
    result = a("merge", project="/Report", package=p, revision=rev, file_id=target["id"], change_id=target["changes"][0]["id"])
    assert result["open"] and result["remaining"] == 1
    assert a("read", path="/Report/Main")["content"] == "New\n"
    assert a.fail("read", path="/Report/unrelated.typ")["code"] == "not_found"


def test_project_history_and_proposed_recovery(team):
    c, pid, did, a = team
    a("write", path="/Report/old.typ", content="Before")
    sid = a("snapshot", path="/Report", label="Checkpoint")["id"]
    a("delete", path="/Report/old.typ")
    reader = make_agent(c, role="reader", name="reader")
    assert sid in [s["id"] for s in reader("history", path="/Report")["versions"]]
    assert reader("read", path="/Report/old.typ", snapshot=sid)["content"] == "Before"
    assert reader.fail("write", path="/Report/new.typ", content="x")["code"] == "forbidden"
    assert reader("diff", path="/Report/old.typ", before="snapshot:" + sid, after="live")["changes"][0]["status"] == "deleted"
    p = a("restore", path="/Report/old.typ", snapshot=sid)["proposal"]
    assert a("read", path="/Report/old.typ", package=p)["content"] == "Before"
    assert a.fail("read", path="/Report/old.typ")["code"] == "not_found"
    assert a.fail("read", path="/Report/Main", package=p, snapshot=sid)["code"] == "bad_request"


def test_public_agent_names_and_separate_delivery(team, monkeypatch):
    c, pid, did, other = team
    called = []
    monkeypatch.setattr(agents, "endpoint", lambda url: "example")
    monkeypatch.setattr(agents._pool, "submit", lambda fn, kid, hook: called.append(kid))
    data = {"name": "internal", "agent_name": "Math helper", "role": "reviewer", "webhook": "https://example.org/event"}
    alice = c.post("/api/keys", json=data).json()
    a = Agent(c, alice["key"])
    login(c, "bob")
    b = Agent(c, c.post("/api/keys", json=data).json()["key"])
    listed = c.get(f"/api/docs/{did}/members").json()
    assert listed["agents"] == [{"name": "Math helper", "owner": u} for u in ["alice", "bob"]]
    assert "internal" not in str(listed)
    c.post(f"/api/docs/{did}/comments", json={"text": "@[Math helper](alice) Please review"})
    assert called == [alice["id"]]
    item = a("inbox")["items"][0]
    assert item["by"] == "bob" and not b("inbox")["items"]
    other("inbox", ack=[item["id"]])
    assert a("inbox")["items"] == [item]
    a("comment", path=item["path"], reply_to=item["ref"], text="Done")
    reply = c.get(f"/api/docs/{did}/comments").json()["comments"][0]["replies"][0]
    assert reply["author"] == "Math helper" and reply["username"] == "alice"
    assert not a("inbox", ack=[item["id"]])["items"]


def test_agent_review_then_merge_identifies_both_actors(team):
    c, _, _, editor = team
    author = make_agent(c, role="reviewer", name="writer")
    sent = author("edit", path="/Report/Main", edits=[{"old": "Original", "new": "Draft"}])
    target = {"package": sent["proposal"], "revision": sent["revision"]}
    editor("review", path="/Report/Main", **target, verdict="approve", text="Good")
    editor("merge", project="/Report", **target)
    items = author("inbox")["items"]
    assert [i["type"] for i in items] == ["review", "reviewed"]
    assert all(i["by"] == "claude (Agent @alice)" for i in items)
    assert not editor("inbox")["items"]


def test_module_copy_preview_and_project_archive(team):
    _, _, _, editor = team
    editor("write", path="/Report/sub/part.typ", content="part")
    editor("write", path="/Report/sub/module.typ", content='#include "part.typ"')
    copy = {"source": "/Report/sub/module.typ", "to": "/Report/other/module.typ"}
    plan = editor("library", **copy)
    assert editor.fail("read", path="/Report/other/part.typ")["code"] == "not_found"
    editor("library", **copy, preview=plan["preview"])
    assert editor("read", path="/Report/other/part.typ")["content"] == "part"
    assert editor("export", path="/Report", format="zip")["mime"] == "application/zip"


def test_compatible_packages_and_independent_alternative(team):
    _, _, _, editor = team
    def proposal(old, new, **options):
        op = {"op": "edit", "path": "/Report/Main", "edits": [{"old": old, "new": new}]}
        return editor("propose", project="/Report", ops=[op], **options)["proposal"]

    editor("write", path="/Report/Main", content="First\nSecond\n", force=True)
    first = proposal("First", "One")
    second = proposal("Second", "Two")
    fork = proposal("One", "Alternative", from_package=first)
    assert editor("read", path="/Report/Main", package=first)["content"] == "One\nSecond\n"
    assert editor("read", path="/Report/Main", package=fork)["content"] == "Alternative\nSecond\n"
    if shutil.which("typst"):
        assert editor("render", path="/Report/Main", package=[first, second])["ok"]
        assert editor.raw("render", path="/Report/Main", package=[first, fork])["isError"]


def test_manager_and_project_role_both_required(team):
    c, pid, did, a = team
    assert a.fail("share", project="/Report")["code"] == "forbidden"
    manager = make_agent(c, role="manager", mode="direct", name="manager")
    assert manager("share", project="/Report")["members"] == [{"username": "bob", "role": "editor"}]
    assert not manager("git", project="/Report")["git"]
    login(c, "bob")
    member = make_agent(c, role="manager", mode="direct", name="manager")
    assert member.fail("share", project="/Report@alice")["code"] == "forbidden"
    assert member.fail("git", project="/Report@alice")["code"] == "forbidden"
