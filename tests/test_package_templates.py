"""Projects from Typst Universe templates (fake registry, no network)."""
from __future__ import annotations

import gzip
import io
import json
import tarfile

import pytest
from conftest import register_user
from test_packages import registry as registry  # the shared fixture

from backend.constants import MAX_TXT
from backend.services import package_index, packages, quota

WEBP = b"RIFF\x04\x00\x00\x00WEBPxx"
TEMPLATE = {"path": "template", "entrypoint": "main.typ", "thumbnail": "thumbnail.png"}


def tar(files: dict[str, bytes], *extra: tarfile.TarInfo) -> bytes:
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as t:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            t.addfile(info, io.BytesIO(data))
        for info in extra:
            t.addfile(info)
    return out.getvalue()


@pytest.fixture()
def universe(c, registry):
    def publish(archive: bytes, **template):
        registry.files["index.json"] = json.dumps([
            {"name": "nice-cv", "version": "1.0.0", "description": "A CV", "license": "MIT", "authors": ["Ann B. <https://a.example>"],
             "categories": ["cv"], "keywords": ["resume"], "disciplines": ["law"], "template": TEMPLATE | template},
            {"name": "cetz", "version": "0.5.2", "description": "Drawing"},
        ]).encode()
        registry.files["nice-cv-1.0.0.tar.gz"] = archive

    publish(tar({"typst.toml": b"[package]", "lib.typ": b"#let cv = 1", "template/main.typ": b'#include "parts/a.typ"',
                 "./template/parts/a.typ": b"A", "template/a/b/c/deep.txt": b"deep", "template/.gitignore": b"*", "template/.git/config": b"x"}))
    register_user(c, "alice")
    registry.publish = publish
    return registry


def create(c, title="My CV", name="nice-cv", version="1.0.0"):
    return c.post("/api/packages/project", json={"name": name, "version": version, "title": title})


def test_list_tells_what_the_dialog_shows(c, universe):
    cv, cetz = c.get("/api/packages").json()[::-1]
    assert cv["template"] == {"version": "1.0.0", "license": "MIT", "authors": ["Ann B."], "categories": ["cv"], "keywords": ["resume", "law"]}
    assert "template" not in cetz


def test_template_becomes_a_project_with_its_entrypoint_as_the_document(c, universe):
    r = create(c)
    assert r.status_code == 200, r.text
    project = next(p for p in c.get("/api/projects").json()["projects"] if p["id"] == r.json()["project_id"])
    assert project["title"] == "My CV"
    assert [(d["id"], d["folder"], d["title"]) for d in project["documents"]] == [(r.json()["id"], "", "My CV")]
    assert sorted(f["path"] for f in project["files"]) == ["a/b/c/deep.txt", "parts/a.typ"]  # no hidden files, nothing from outside the folder
    assert c.get(f"/api/docs/{r.json()['id']}").json()["content"] == '#include "parts/a.typ"'
    assert create(c).json()["project_id"] != r.json()["project_id"]


def test_document_keeps_its_name_if_the_title_is_taken_by_a_file(c, universe):
    universe.publish(tar({"template/thesis.typ": b"T", "template/setup.typ": b"S"}), entrypoint="./thesis.typ", path="template/")
    pid = create(c, title="Setup").json()["project_id"]
    project = next(p for p in c.get("/api/projects").json()["projects"] if p["id"] == pid)
    assert [d["title"] for d in project["documents"]] == ["thesis"]


def link(name: str, kind: bytes) -> tarfile.TarInfo:
    info = tarfile.TarInfo(name)
    info.type, info.linkname = kind, "/etc/passwd"
    return info


@pytest.mark.parametrize(("archive", "status"), [
    (tar({"template/main.typ": b"", "template/../../evil.typ": b"x"}), 400),
    (tar({"template/main.typ": b"", "template//etc/evil.typ": b"x"}), 400),
    (tar({"template/main.typ": b"", "template/a\\b.typ": b"x"}), 400),
    (tar({"template/main.typ": b""}, link("template/x.typ", tarfile.SYMTYPE)), 400),
    (tar({"template/main.typ": b""}, link("template/x.typ", tarfile.LNKTYPE)), 400),
    (tar({"template/main.typ": b""}, link("template/dev", tarfile.CHRTYPE)), 400),
    (tar({"template/main.typ": b"", "template/MAIN.typ": b""}), 400),
    (tar({"template/other.typ": b""}), 400),  # no entrypoint
    (tar({"template/main.typ": b"x" * (MAX_TXT + 1)}), 413),
    (tar({"template/main.typ": b"", "template/big.bin": b"x" * (10 * 1024 * 1024 + 1)}), 413),
    (b"\x1f\x8bnot really", 502),
    (tar({"template/main.typ": b"x" * 5000})[:-40], 502),
], ids=["traversal", "absolute", "backslash", "symlink", "hardlink", "device", "same-name", "no-entrypoint", "long-text", "big-file",
        "not-gzip", "cut-off"])
def test_unsafe_or_broken_archives_leave_no_project(c, universe, archive, status):
    universe.publish(archive)
    before = c.get("/api/projects").json()
    r = create(c)
    assert r.status_code == status, r.text
    assert c.get("/api/projects").json() == before


@pytest.mark.parametrize(("limit", "value", "status"), [("UNPACKED_MAX", 20_000, 413), ("EXPORT_MAX", 5, 413), ("MEMBERS_MAX", 2, 413)])
def test_limits_while_reading(c, universe, monkeypatch, limit, value, status):
    universe.publish(tar({"template/main.typ": b"123456", "outside.bin": b"0" * 100_000, "template/z.typ": b""}))
    monkeypatch.setattr(package_index, limit, value)
    assert create(c).status_code == status


def header(kind: bytes, size: int = 0) -> bytes:
    info = tarfile.TarInfo("template/x")
    info.type, info.size = kind, size
    return info.tobuf(tarfile.GNU_FORMAT)


@pytest.mark.parametrize("kind", [tarfile.GNUTYPE_LONGNAME, tarfile.XHDTYPE], ids=["long name", "pax"])
def test_large_headers_are_not_read_into_memory(c, universe, monkeypatch, kind):
    read, normal = [], package_index._Capped.read
    monkeypatch.setattr(package_index._Capped, "read", lambda self, size=-1: read.append(len(data := normal(self, size))) or data)
    size = 20 * 1024 * 1024
    first = tar({"template/main.typ": b"x", "template/big.bin": b"x" * 1024 * 1024})  # content does not count as header
    universe.publish(gzip.compress(gzip.decompress(first).rstrip(b"\0") + header(kind, size) + b"a" * size))
    r = create(c)
    assert (r.status_code, r.json()["detail"]) == (413, "Template too large")
    assert 1024 * 1024 < sum(read) < 2 * 1024 * 1024


def test_endless_chain_of_long_names_is_refused(c, universe):
    universe.publish(gzip.compress(header(tarfile.GNUTYPE_LONGNAME) * 500))
    r = create(c)
    assert (r.status_code, r.json()["detail"]) == (502, "Could not read the package")
    assert "My CV" not in [p["title"] for p in c.get("/api/projects").json()["projects"]]


def test_file_count_is_limited(c, universe, monkeypatch):
    monkeypatch.setenv("MAX_FILES_PER_DOC", "1")
    assert create(c).status_code == 400


def test_quota_applies(c, universe, monkeypatch):
    monkeypatch.setattr(quota, "quota_cap", lambda: 1_000_000)
    universe.publish(tar({"template/main.typ": b"", "template/a.bin": b"x" * 1_100_000}))
    assert create(c).status_code == 413


def test_only_known_templates_and_accounts(c, universe):
    assert create(c, name="cetz", version="0.5.2").status_code == 404
    assert create(c, version="9.9.9").status_code == 404
    assert create(c, name="../x").status_code == 404
    c.post("/api/logout")
    assert create(c).status_code == 401
    assert c.get("/api/packages/thumbnails/nice-cv-1.0.0-small.webp").status_code == 401


def test_thumbnails_come_from_our_server(c, universe):
    universe.files["thumbnails/nice-cv-1.0.0-small.webp"] = WEBP
    url = "/api/packages/thumbnails/"
    for _ in range(2):
        r = c.get(url + "nice-cv-1.0.0-small.webp")
        assert r.content == WEBP and r.headers["content-type"] == "image/webp" and "immutable" in r.headers["cache-control"]
    assert universe.asked == ["thumbnails/nice-cv-1.0.0-small.webp"]
    universe.files["thumbnails/cetz-0.5.2-small.webp"] = b"<svg onload=alert(1)>"
    assert c.get(url + "cetz-0.5.2-small.webp").status_code == 502
    assert c.get(url + "cetz-0.5.2.tar.gz").status_code == 404
    packages._failed.clear()
