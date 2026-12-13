import shutil

import pytest
from test_agent import make_agent
from test_agent_collaboration import team as team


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
