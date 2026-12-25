"""The package list the editor searches (fake registry, no network)."""
from __future__ import annotations

import json
import re

import pytest
from conftest import register_user
from test_packages import offline
from test_packages import registry as registry  # the shared fixture

from backend import deps
from backend.services import package_index, packages


def entry(name: str, version: str, **more) -> dict:
    return {"name": name, "version": version, "description": f"{name} {version}", "authors": ["Ann <ann@example.org>"],
            "license": "MIT", "entrypoint": "lib.typ", **more}


INDEX = [
    entry("cetz", "0.9.0"), entry("cetz", "0.10.0"), entry("cetz", "0.10.1", compiler="0.12"),
    entry("cetz", "0.11.0", compiler="99.0.0"),
    entry("alpha", "1.0.0", compiler="99.0.0"),
    entry("Bad Name", "1.0.0"), entry("bad", "1.0"), "junk",
]


@pytest.fixture()
def listed(c, registry):
    registry.files["index.json"] = json.dumps(INDEX).encode()
    register_user(c, "alice")
    return registry


def test_list_has_each_package_once_with_the_newest_version_first(c, listed):
    r = c.get("/api/packages")
    assert r.headers["content-encoding"] == "gzip"
    assert r.json() == [
        {"name": "cetz", "description": "cetz 0.10.1", "versions": ["0.11.0", "0.10.1", "0.10.0", "0.9.0"], "unsupported": ["0.11.0"]},
        {"name": "alpha", "description": "alpha 1.0.0", "versions": ["1.0.0"], "unsupported": ["1.0.0"]},
    ]
    assert c.get("/api/packages", headers={"accept-encoding": "identity"}).json() == r.json()
    assert listed.asked == ["index.json"]


def test_malformed_entries_do_not_break_the_list(c, listed):
    template = {"path": "t", "entrypoint": "main.typ"}
    odd = [entry("a", "1.0.0", template=template) | {"authors": 5, "categories": "cv", "keywords": {"x": 1}, "disciplines": True},
           entry("b", "1.0.0", template=template) | {"authors": ["Ann", 5, None], "categories": [["cv"], "cv"], "keywords": [1], "disciplines": ["law"]},
           entry("d", "1.0.0", compiler="9" * 5000, description="half a character: \ud800"),
           entry("c", "1.0.0") | {"name": 7}, None, 3, ["x"]]
    listed.files["index.json"] = json.dumps(odd + INDEX).encode()
    found = {p["name"]: p.get("template") for p in c.get("/api/packages").json()}
    assert set(found) == {"a", "b", "d", "cetz", "alpha"}
    assert found["a"] == {"version": "1.0.0", "license": "MIT", "authors": [], "categories": [], "keywords": []}
    assert found["b"] == {"version": "1.0.0", "license": "MIT", "authors": ["Ann"], "categories": ["cv"], "keywords": ["law"]}
    r = c.post("/api/packages/project", json={"name": "nope", "version": "1.0.0", "title": "x"})
    assert (r.status_code, r.json()["detail"]) == (404, "Template not found")


def test_list_is_limited_per_user(c, listed, monkeypatch):
    monkeypatch.setenv("RATE_PACKAGES_PER_MIN", "1")
    assert [c.get("/api/packages").status_code for _ in range(2)] == [200, 429]
    c.post("/api/logout")
    register_user(c, "bob")
    assert c.get("/api/packages").status_code == 200


def test_list_follows_a_new_index(c, listed, monkeypatch):
    c.get("/api/packages")
    listed.files["index.json"] = json.dumps([entry("other", "2.0.0")]).encode()
    monkeypatch.setattr(packages, "INDEX_TTL", -1)
    assert [p["name"] for p in c.get("/api/packages").json()] == ["other"]


def test_list_needs_an_account_and_reports_a_dead_registry(c, listed):
    listed.reply = offline
    assert c.get("/api/packages").status_code == 502
    c.post("/api/logout")
    assert c.get("/api/packages").status_code == 401


def test_version_matches_the_compiler_we_ship():
    pinned = re.search(r"^ENV TYPST_VERSION=(\S+)", (deps.ROOT / "Dockerfile").read_text(encoding="utf-8"), re.M)
    assert pinned and pinned[1] == ".".join(map(str, package_index.TYPST_VERSION))
