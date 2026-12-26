"""Word and LaTeX over REST and MCP. Pandoc is not needed: the conversion is faked."""
import json
import threading

import pytest
from conftest import login, make_doc, project_of, put_file, register_user
from fastapi import HTTPException
from test_agent import doc, make_agent, project

from backend import convert_export, pandoc, render
from backend.services import doc_import


@pytest.fixture()
def fake(monkeypatch, c):
    register_user(c, "alice")
    asked: list = []
    answer = {"data": b"PK word", "suffix": "docx", "issues": {}}

    def run(*args):
        asked.append(args)
        return answer
    monkeypatch.setattr(convert_export, "convert", run)
    monkeypatch.setattr(render, "TYPST_SOCKET", None)
    return answer, asked


def export(c, did, **params):
    return c.post(f"/api/docs/{did}/export", params=params)


def test_word_with_the_project_files(c, fake):
    answer, asked = fake
    answer["issues"] = {"picture": 2, "formula": 1}
    did = make_doc(c, "Mein Bericht", content="= Hi")
    assert put_file(c, project_of(c, did), "part.typ", b"x").status_code == 200
    r = export(c, did, format="docx")
    assert r.status_code == 200, r.text
    assert r.content == b"PK word" and "wordprocessingml" in r.headers["content-type"] and 'filename="Mein_Bericht.docx"' in r.headers["content-disposition"]
    assert json.loads(r.headers["x-export-issues"]) == [{"code": "formula", "count": 1}, {"code": "picture", "count": 2}]
    assert asked == [("docx", "= Hi", [("__doc__.typ", b"= Hi"), ("part.typ", b"x")])]


def test_latex_is_one_file_or_a_zip(c, fake):
    answer, _ = fake
    did = make_doc(c, "Paper", content="x")
    answer |= {"data": b"\\x", "suffix": "tex"}
    r = export(c, did, format="tex")
    assert 'filename="Paper.tex"' in r.headers["content-disposition"] and r.headers["x-export-issues"] == "[]"
    answer |= {"data": b"PK", "suffix": "zip", "issues": {"text": 1}, "missing": ["lost words"]}
    r = export(c, did, format="tex")
    assert 'filename="Paper-tex.zip"' in r.headers["content-disposition"] and r.headers["content-type"] == "application/zip"
    assert json.loads(r.headers["x-export-issues"]) == [{"code": "text", "count": 1, "samples": ["lost words"]}]


def test_page_options_do_not_apply(c, fake):
    did = make_doc(c, "Paper", content="x")
    for option in ({"pages": "1"}, {"ppi": "144"}, {"pdf_standard": "a-2b"}):
        assert export(c, did, format="tex", **option).status_code == 400
    assert fake[1] == []


def test_the_same_rights_as_every_export(c, fake):
    did = make_doc(c, "Paper", content="x")
    register_user(c, "bob")
    login(c, "bob")
    assert export(c, did, format="docx").status_code == export(c, did, format="pdf").status_code == 404
    login(c, "alice")
    assert c.post(f"/api/docs/{did}/share", json={"username": "bob", "role": "reviewer"}).status_code == 200
    login(c, "bob")
    assert export(c, did, format="docx").status_code == 200
    c.post("/api/logout")
    assert export(c, did, format="docx").status_code == 401


def test_a_server_without_pandoc_says_so(c, monkeypatch):
    register_user(c, "alice")
    did = make_doc(c, "Paper", content="x")
    monkeypatch.setattr(render, "TYPST_SOCKET", None)
    monkeypatch.setattr(pandoc.shutil, "which", lambda name: None)
    r = export(c, did, format="docx")
    assert (r.status_code, r.json()["detail"]["code"]) == (501, "pandoc_missing")


def test_the_worker_converts_with_a_longer_time_limit(c, fake, monkeypatch):
    seen = []
    monkeypatch.setattr(render, "TYPST_SOCKET", "/run/x.sock")
    monkeypatch.setattr(render, "_remote_compile", lambda op, *args: seen.append((op, *args)) or fake[0])
    did = make_doc(c, "Paper", content="x")
    assert export(c, did, format="docx").status_code == 200
    assert seen == [("convert", "docx", "x", [("__doc__.typ", b"x")])] and fake[1] == []
    assert render.CONVERT_TIMEOUT > convert_export.BUDGET_S < doc_import.QUEUE_TIMEOUT_S
    from backend import compiler
    assert "convert" in compiler.OPERATIONS


def test_imports_and_exports_share_one_place_per_user(c, fake, monkeypatch):
    monkeypatch.setattr(doc_import, "_running", threading.Semaphore(1))
    monkeypatch.setattr(doc_import, "QUEUE_TIMEOUT_S", 0.05)
    did = make_doc(c, "Paper", content="x")
    for user in ("alice", "someone"):
        with doc_import._turn(user):
            r = export(c, did, format="docx")
            assert (r.status_code, r.json()["detail"]["code"], r.headers["retry-after"]) == (503, "busy", "5")
    assert export(c, did, format="docx").status_code == 200  # nothing stays locked


def test_agents_export_too(c, fake, monkeypatch):
    answer, _ = fake
    answer["issues"] = {"picture": 1}
    doc(c, project(c), "Paper", "x")
    agent = make_agent(c, role="reader")
    out = agent("export", path="/Report/Paper", format="docx")
    assert out["filename"] == "Paper.docx" and out["issues"] == [{"code": "picture", "count": 1}]
    assert c.get(out["url"].replace("http://testserver", "")).content == b"PK word"

    def failing(*args):
        raise HTTPException(422, {"code": "conversion_timeout", "message": "The document takes too long to convert"})
    monkeypatch.setattr(convert_export, "convert", failing)
    assert agent.fail("export", path="/Report/Paper", format="tex")["code"] == "conversion_timeout"
