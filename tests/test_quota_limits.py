"""Quota/limits: exact boundary ok, over -> 400/413."""
import json
import re
from pathlib import Path
from types import SimpleNamespace

import pytest
from conftest import make_doc, project_of, put_file, register_user
from fastapi import HTTPException

from backend import config as backend_config
from backend import main as backend_main
from backend.constants import MAX_BIB_TXT, MAX_TXT, MAX_TXT_LABEL


def _patch(monkeypatch, **kw):
    real = backend_config.load()
    monkeypatch.setattr(backend_config, "load", lambda: SimpleNamespace(**{**vars(real), **kw}))


def test_limit_defaults():
    cfg = backend_config.load()
    assert cfg.MAX_DOCS_PER_USER == 100
    assert cfg.MAX_FILES_PER_DOC == 1000
    assert cfg.MAX_BYTES_PER_USER == 2 * 1024 * 1024 * 1024
    assert backend_main.EXPORT_MAX == 100 * 1024 * 1024


def test_check_quota_exact_ok_over_413(c, monkeypatch):
    register_user(c, "alice")
    used = backend_main.user_bytes("alice")
    _patch(monkeypatch, MAX_BYTES_PER_USER=used + 10)
    backend_main.check_quota("alice", 10)  # exactly at limit ok
    with pytest.raises(HTTPException) as e:
        backend_main.check_quota("alice", 11)
    assert e.value.status_code == 413


def test_quota_create_boundary(c, monkeypatch):
    register_user(c, "alice")
    used = backend_main.user_bytes("alice")
    _patch(monkeypatch, MAX_BYTES_PER_USER=used + 5)
    assert c.post("/api/docs/create", json={"title": "Passt", "content": "x" * 5}).status_code == 200
    assert c.post("/api/docs/create", json={"title": "Drueber", "content": "y"}).status_code == 413


def test_max_docs_boundary(c, monkeypatch):
    _patch(monkeypatch, MAX_DOCS_PER_USER=2)
    register_user(c, "alice")  # tutorial = doc 1
    assert c.post("/api/docs/create", json={"title": "Zweites"}).status_code == 200  # at limit ok
    assert c.post("/api/docs/create", json={"title": "Drittes"}).status_code == 400  # over -> 400


def test_max_files_boundary(c, monkeypatch):
    _patch(monkeypatch, MAX_FILES_PER_DOC=2)
    register_user(c, "alice")
    pid = project_of(c, make_doc(c, "Dateien"))
    assert put_file(c, pid, "a.png", b"1").status_code == 200
    assert put_file(c, pid, "b.png", b"2").status_code == 200
    assert put_file(c, pid, "c.png", b"3").status_code == 400


def test_upload_overwrite_charges_delta_only(c, monkeypatch):
    register_user(c, "alice")
    pid = project_of(c, make_doc(c, "Delta"))
    assert put_file(c, pid, "a.png", b"x" * 100).status_code == 200
    used = backend_main.user_bytes("alice")
    _patch(monkeypatch, MAX_BYTES_PER_USER=used + 50)  # only 50 bytes free
    # Same-size overwrite: delta 0, must not 413 (regression: full size charged).
    assert put_file(c, pid, "a.png", b"y" * 100, force=1).status_code == 200
    # Grow by 40: delta 40 <= 50 free, ok.
    assert put_file(c, pid, "a.png", b"z" * 140, force=1).status_code == 200
    # Grow by 60 with only ~10 free: delta exceeds quota -> 413.
    used2 = backend_main.user_bytes("alice")
    _patch(monkeypatch, MAX_BYTES_PER_USER=used2 + 10)
    assert put_file(c, pid, "a.png", b"w" * 200, force=1).status_code == 413


def test_text_limit_is_the_same_in_browser_messages_and_docs():
    root = Path(__file__).resolve().parents[1]
    js = (root / "web/js/features/drafts.js").read_text(encoding="utf-8")
    found = re.search(r"const TEXT_MAX = (\d+), BIB_MAX = (\d+)", js)
    assert found and [int(n) for n in found.groups()] == [MAX_TXT, MAX_BIB_TXT]
    for lang in (root / "web/i18n").iterdir():
        label = MAX_TXT_LABEL.replace("MB", "Mo") if lang.name == "fr" else MAX_TXT_LABEL
        for name, keys in (("docs", ["maxKb"]), ("files", ["maxText"]), ("gallery", ["formats", "maxTyp"])):
            texts = json.loads((lang / f"{name}.json").read_text(encoding="utf-8"))
            for key in keys:
                assert label in texts[key], (lang.name, name, key)
    for page in ("docs/self-hosting/configuration.md", "docs/usage/agents-and-mcp.md", "docs/usage/using-the-editor.md",
                 "skills/typst-editor/SKILL.md"):
        assert MAX_TXT_LABEL in (root / page).read_text(encoding="utf-8"), page
