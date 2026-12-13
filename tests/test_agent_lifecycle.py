import shutil
from dataclasses import replace

import pytest
from test_agent import make_agent
from test_agent_collaboration import team as team

from backend import config
from backend.services import quota


def test_rename_preview_checks_original_title(team):
    c, _, _, live = team
    reviewer = make_agent(c, role="reviewer", name="proof")
    sent = reviewer("move", path="/Report/Main", to="/Report/Final")
    live("move", path="/Report/Main", to="/Report/Human")
    selection = dict(project="/Report", package=sent["proposal"], revision=sent["revision"])
    assert live.fail("merge", **selection, dry_run=True)["code"] == "conflict"
    assert live.fail("merge", **selection)["code"] == "conflict"


def test_edit_converted_document_at_proposed_file_path(team):
    c, _, _, live = team
    reviewer = make_agent(c, role="reviewer", name="proof")
    path = "/Report/Main.typ"
    p = reviewer("move", path="/Report/Main", to=path)["proposal"]
    draft = reviewer("read", path=path, package=p)
    assert draft["kind"] == "file"
    update = reviewer("edit", path=path, package=p, base_version=draft["version"],
                      edits=[{"old": "Original", "new": "Edited"}])
    live("merge", project="/Report", package=p, revision=update["revision"])
    assert live("read", path=path)["content"] == "Edited\n"


@pytest.mark.skipif(not shutil.which("typst"), reason="typst CLI missing")
def test_conversion_across_folders_preserves_imports(team):
    _, _, _, live = team
    live("write", path="/Report/src/part.typ", content="Chapter")
    live("write", path="/Report/src/draft.typ", content='#include "part.typ"')
    sent = live("propose", project="/Report", ops=[
        {"op": "move", "path": "/Report/src/draft.typ", "to": "/Report/Draft", "fix_refs": True},
    ])
    assert live("render", path="/Report/Draft", package=sent["proposal"])["ok"]


@pytest.mark.parametrize("as_proposal", [False, True])
def test_restore_file_does_not_overwrite_document_alias(team, as_proposal):
    _, _, _, live = team
    path = "/Report/part.typ"
    live("write", path=path, content="Saved file")
    sid = live("snapshot", path="/Report")["id"]
    live("delete", path=path)
    live("write", path="/Report/part", content="Unrelated live document")
    assert live.fail("restore", path=path, snapshot=sid, as_proposal=as_proposal)["code"] == "conflict"
    assert live("read", path="/Report/part")["content"] == "Unrelated live document"
    assert not live("ls", path="/Report/.proposals")["entries"]


def test_move_back_to_original_path_keeps_pending_edit(team):
    c, _, _, live = team
    reviewer = make_agent(c, role="reviewer", name="proof")
    p = reviewer("move", path="/Report/Main", to="/Report/Temp")["proposal"]
    reviewer("edit", path="/Report/Temp", package=p, edits=[{"old": "Original", "new": "Edited"}])
    updated = reviewer("move", path="/Report/Temp", to="/Report/Main", package=p)
    live("merge", project="/Report", package=p, revision=updated["revision"])
    assert live("read", path="/Report/Main")["content"] == "Edited\n"


def test_case_variant_write_does_not_make_package_unreadable(team):
    c, _, _, _ = team
    reviewer = make_agent(c, role="reviewer", name="proof")
    p = reviewer("write", path="/Report/Draft", content="First")["proposal"]
    draft = reviewer("read", path="/Report/draft", package=p)
    reviewer("write", path="/Report/draft", package=p, content="Second", base_version=draft["version"])
    assert reviewer("read", path="/Report/Draft", package=p)["content"] == "Second"


def test_restore_renamed_document_preserves_thread_and_content(team):
    c, _, did, live = team
    root = live("comment", path="/Report/Main", text="Keep this")["id"]
    sid = live("snapshot", path="/Report")["id"]
    live("move", path="/Report/Main", to="/Report/src/Renamed")
    live("write", path="/Report/src/Renamed", content="Changed", force=True)
    p = live("restore", path="/Report", snapshot=sid)
    live("merge", project="/Report", package=p["proposal"], revision=p["revision"])
    assert c.get(f"/api/docs/{did}").is_success
    restored = live("read", path="/Report/Main")
    assert restored["content"] == "Original\n"
    assert restored["comments"][0]["id"] == root


@pytest.mark.parametrize("keep_original", [False, True])
def test_restore_reused_document_path(team, keep_original):
    c, _, did, live = team
    path = "/Report/Main"
    sid = live("snapshot", path="/Report")["id"]
    if keep_original:
        live("move", path=path, to="/Report/Elsewhere")
    else:
        live("delete", path=path)
    replacement = live("write", path=path, content="Replacement")["id"]
    sent = live("restore", path="/Report", snapshot=sid)
    alias = dict(path=path + ".typ", package=sent["proposal"])
    draft = live("read", **alias)
    assert draft["content"] == "Original\n"
    revised = live("write", **alias, base_version=draft["version"], content="Revised")
    args = dict(project="/Report", package=sent["proposal"], revision=revised["revision"])
    live("merge", **args, dry_run=True)
    assert live("read", path=path)["content"] == "Replacement"
    live("merge", **args)
    assert live("read", path=path)["content"] == "Revised"
    assert c.get(f"/api/docs/{replacement}").status_code == 410
    if keep_original:
        assert c.get(f"/api/docs/{did}").is_success


def test_edited_document_moves_into_vacated_path(team):
    c, _, did, live = team
    live("write", path="/Report/Target", content="Occupied")
    sent = live("propose", project="/Report", ops=[
        {"op": "edit", "path": "/Report/Main", "edits": [{"old": "Original", "new": "Edited"}]},
        {"op": "delete", "path": "/Report/Target"},
        {"op": "move", "path": "/Report/Main", "to": "/Report/Target"},
    ])
    args = dict(project="/Report", package=sent["proposal"], revision=sent["revision"])
    assert live("read", path="/Report/Target", package=sent["proposal"])["content"] == "Edited\n"
    assert live("merge", **args, dry_run=True)["selected"] == 2
    assert live("read", path="/Report/Target")["content"] == "Occupied"
    live("merge", **args)
    assert live("read", path="/Report/Target")["content"] == "Edited\n"
    assert c.get(f"/api/docs/{did}").is_success


def test_retarget_preserves_order_of_dependent_renames(team):
    c, pid, main, live = team
    other = live("write", path="/Report/Other", content="Second")["id"]
    response = c.post(f"/api/projects/{pid}/proposals", json={"title": "Rename", "files": [
        {"kind": "document", "doc_id": other, "action": "rename", "original_title": "Other",
         "target": "Draft", "base": "Second", "content": "Second"},
        {"kind": "document", "doc_id": main, "action": "rename", "original_title": "Main",
         "target": "Other", "base": "Original\n", "content": "Original\n"},
    ]})
    assert response.is_success, response.text
    p = response.json()["id"]
    updated = live("move", path="/Report/Draft", to="/Report/Final", package=p)
    assert live("read", path="/Report/Other", package=p)["content"] == "Original\n"
    args = dict(project="/Report", package=p, revision=updated["revision"])
    live("merge", **args, dry_run=True)
    live("merge", **args)
    assert live("read", path="/Report/Final")["content"] == "Second"
    assert live("read", path="/Report/Other")["content"] == "Original\n"


def test_restore_removing_shadow_file_exposes_document_alias(team):
    c, pid, _, live = team
    sid = live("snapshot", path="/Report")["id"]
    assert c.put(f"/api/projects/{pid}/files/Main.typ", content=b"Shadow").is_success
    p = live("restore", path="/Report", snapshot=sid)["proposal"]
    alias = dict(path="/Report/Main.typ", package=p)
    draft = live("read", **alias)
    assert draft["kind"] == "doc"
    updated = live("write", **alias, base_version=draft["version"], content="Updated")
    assert live("read", path="/Report/Main.typ")["content"] == "Shadow"
    live("merge", project="/Report", package=p, revision=updated["revision"])
    assert live("read", path="/Report/Main")["content"] == "Updated"


def test_restore_file_after_conversion(team):
    c, _, _, live = team
    live("write", path="/Report/part.typ", content="Original file")
    sid = live("snapshot", path="/Report")["id"]
    writer = make_agent(c, role="reviewer", name="writer")
    moved = writer("move", path="/Report/part.typ", to="/Report/part")
    live("merge", project="/Report", package=moved["proposal"], revision=moved["revision"])
    p = live("restore", path="/Report", snapshot=sid)
    live("merge", project="/Report", package=p["proposal"], revision=p["revision"])
    assert live("read", path="/Report/part.typ")["kind"] == "file"
    assert live.fail("read", path="/Report/part")["code"] == "not_found"


@pytest.mark.parametrize("rename", [False, True])
def test_continue_after_structural_accept(team, rename):
    c, _, _, live = team
    author = make_agent(c, role="reviewer", name="writer")
    path = "/Report/src/Draft"
    sent = author("move", path="/Report/Main", to=path) if rename else author("write", path=path, content="First")
    p = sent["proposal"]
    revised = author("write", path=path, package=p, content="Revised")
    file = author("read", path="/Report/.proposals/" + p)["files"][0]
    live("merge", project="/Report", package=p, revision=revised["revision"], file_id=file["id"], change_id="@action")
    update = author("write", path="/Report/Other", content="Also pending", package=p)
    live("merge", project="/Report", package=p, revision=update["revision"])
    assert live("read", path=path)["content"] == "Revised"


def test_binary_version_and_conversion_upload(team):
    c, _, _, _ = team
    author = make_agent(c, role="reviewer", name="writer")
    path = "/Report/Main.typ"
    p = author("move", path="/Report/Main", to=path)["proposal"]
    link = author("upload", path=path, package=p)
    assert c.put(link["url"].replace("http://testserver", ""), content=b"Uploaded").is_success
    assert author("read", path=path, package=p)["content"] == "Uploaded"
    image = dict(path="/Report/pic.png", package=p)
    author("write", **image, content_base64="YWJj")
    v = author("read", **image)["version"]
    author("write", **image, content_base64="ZGVm", base_version=v)
    assert author.fail("write", **image, content_base64="Z2hp", base_version=v)["code"] == "stale_version"
    assert author("export", **image)["content_base64"] == "ZGVm"
    current = author("read", **image)["version"]
    author("delete", **image)
    assert author.fail("write", **image, content_base64="Z2hp", base_version=current)["code"] == "stale_version"
    assert author.fail("read", **image)["code"] == "not_found"


@pytest.mark.parametrize("limit", ["folder", "documents", "quota"])
def test_preview_enforces_writer_constraints_without_side_effects(team, monkeypatch, limit):
    c, _, _, live = team
    writer = make_agent(c, role="reviewer", name="writer")
    path = "/Report/Draft" if limit == "documents" else "/Report/module.typ"
    sent = writer("write", path=path, content="Pending")
    args = dict(project="/Report", package=sent["proposal"], revision=sent["revision"])
    if limit == "folder":
        live("write", path=path + "/part.typ", content="Occupied")
    elif limit == "documents":
        limited = replace(config.load(), MAX_DOCS_PER_USER=1)
        monkeypatch.setattr(config, "load", lambda: limited)
    else:
        monkeypatch.setattr(quota, "user_cap", lambda *args: 0)
    preview = live.fail("merge", **args, dry_run=True)
    assert preview["code"] in ("conflict", "bad_request", "too_large")
    assert live.fail("merge", **args)["message"] == preview["message"]
    assert writer("read", path=path, package=sent["proposal"])["content"] == "Pending"


def test_review_inbox_follows_rename_and_diff_accepts_alias(team):
    c, _, _, live = team
    writer = make_agent(c, role="reviewer", name="writer")
    path = "/Report/src/Final"
    sent = writer("move", path="/Report/Main", to=path)
    p = sent["proposal"]
    assert live("diff", path="/Report/main.typ", before="live", after="package:" + p)["changes"][0]["status"] == "deleted"
    live("review", path=path, package=p, revision=sent["revision"], verdict="comment", text="Ready?")
    item, = writer("inbox")["items"]
    assert item["path"] == path
    writer("comment", path=item["path"], package=p, reply_to=item["ref"], text="Yes")
