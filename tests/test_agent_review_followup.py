import shutil

import pytest
from conftest import login
from test_agent import Agent, make_agent
from test_agent_collaboration import team as team


def test_edit_uses_version_of_rebased_proposal(team):
    c, _, _, live = team
    reviewer = make_agent(c, role="reviewer", name="proof")
    path = "/Report/Main"
    live("write", path=path, content="Original\nMiddle\nEnd\n", force=True)
    package = reviewer("edit", path=path, edits=[{"old": "Original", "new": "Draft"}])["proposal"]
    live("edit", path=path, edits=[{"old": "End", "new": "Human"}])
    draft = reviewer("read", path=path, package=package)
    assert draft["content"] == "Draft\nMiddle\nHuman\n"
    updated = reviewer("edit", path=path, package=package, base_version=draft["version"],
                       edits=[{"old": "Draft", "new": "Final"}])
    live("merge", project="/Report", package=package, revision=updated["revision"])
    assert live("read", path=path)["content"] == "Final\nMiddle\nHuman\n"


@pytest.mark.parametrize("dry_run", [True, False])
@pytest.mark.skipif(not shutil.which("typst"), reason="typst CLI missing")
def test_selected_document_includes_relative_dependency(team, dry_run):
    _, _, _, a = team
    sent = a("propose", project="/Report", ops=[
        {"op": "write", "path": "/Report/src/part.typ", "content": "Chapter"},
        {"op": "write", "path": "/Report/src/Draft", "content": '#include "part.typ"'},
    ])
    package = sent["proposal"]
    files = a("read", path="/Report/.proposals/" + package)["files"]
    selection = dict(project="/Report", package=package, revision=sent["revision"],
                     file_id=next(f["id"] for f in files if f["kind"] == "document"), include_dependencies=True)
    if dry_run:
        assert a("merge", **selection, dry_run=True, render_path="/Report/src/Draft")["ok"]
    else:
        assert not a("merge", **selection)["open"]
        assert a("render", path="/Report/src/Draft")["ok"]


def test_dry_run_reports_occupied_rename_target(team):
    c, _, _, live = team
    reviewer = make_agent(c, role="reviewer", name="proof")
    sent = reviewer("move", path="/Report/Main", to="/Report/Final")
    live("write", path="/Report/Final", content="Another document")
    selection = dict(project="/Report", package=sent["proposal"], revision=sent["revision"])
    preview = live.raw("merge", **selection, dry_run=True)
    assert live.fail("merge", **selection)["code"] == "conflict"
    assert preview.get("isError"), preview


def test_reply_and_mention_reach_different_agents_of_same_owner(team):
    c, _, did, first = team
    second = make_agent(c, name="proof")
    root = first("comment", path="/Report/Main", text="Any thoughts?")["id"]
    login(c, "bob")
    r = c.post(f"/api/docs/{did}/comments", json={"parent_id": root, "text": "Yes. @proof please check."})
    assert r.status_code == 200, r.text
    assert [i["type"] for i in second("inbox")["items"]] == ["mention"]
    assert [i["type"] for i in first("inbox")["items"]] == ["reply"]


def test_folder_manager_capabilities_match_project_actions(team):
    c, _, _, live = team
    live("write", path="/Report/src/Draft", content="Draft")
    key = c.post("/api/keys", json={"name": "local", "role": "manager", "mode": "direct", "scope": "/Report/src"})
    assert key.status_code == 200, key.text
    local = Agent(c, key.json()["key"])
    rights = local("capabilities", project="/Report/src/Draft")
    assert rights["direct"] and not rights["merge"]
    assert local.fail("share", project="/Report")["code"] == "forbidden"
    assert not rights["manage"]
