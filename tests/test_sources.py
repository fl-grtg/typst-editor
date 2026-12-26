"""PDFs of a project's sources and the highlights in them: storage, rights, privacy, clean-up, and the guarded free download."""
from __future__ import annotations

import asyncio
import json
import os
import socket
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
from conftest import login, make_doc, project_of, register_user
from fastapi import HTTPException

from backend import db, deps
from backend.services import cite_lookup, quota, source_fetch, sources

PDF = b"%PDF-1.4\n" + b"x" * 3000
SPOT = {"page": 2, "start": 5, "end": 12, "text": "a quote"}


def setup_project(c, owner: str, *members: tuple[str, str]) -> str:
    for name, _ in members:
        register_user(c, name)
    register_user(c, owner)
    pid = project_of(c, make_doc(c))
    for name, role in members:
        assert c.post(f"/api/projects/{pid}/members", json={"username": name, "role": role}).status_code == 200
    return pid


def put(c, pid: str, key: str = "a2020", data: bytes = PDF, **params: str) -> httpx.Response:
    return c.put(f"/api/projects/{pid}/source-pdfs", params={"key": key, **params}, content=data)


def files(pid: str) -> list[str]:
    return sorted(p.name for p in (deps.get_files_dir() / pid / sources.FOLDER).glob("*"))


def test_upload_read_replace_and_remove(c):
    pid = setup_project(c, "own1")
    before = quota.user_bytes("own1")
    r = put(c, pid, doi="10.1000/a", title="A <b>paper</b>")
    assert r.status_code == 200, r.text
    source = r.json()
    assert quota.user_bytes("own1") - before == len(PDF)
    got = c.get(f"/api/projects/{pid}/source-pdfs/{source['id']}/pdf")
    assert got.content == PDF
    assert got.headers["content-type"] == "application/pdf" and got.headers["x-content-type-options"] == "nosniff"
    assert got.headers["content-disposition"].startswith("attachment")
    part = c.get(f"/api/projects/{pid}/source-pdfs/{source['id']}/pdf", headers={"Range": "bytes=0-4"})
    assert (part.status_code, part.content) == (206, b"%PDF-")
    # Never a project file: not in the list, the ZIP, or reachable by path.
    assert c.get(f"/api/projects/{pid}/files").json()["files"] == []
    assert c.get(f"/api/projects/{pid}/files/.sources/{files(pid)[0]}").status_code in (400, 404)

    assert put(c, pid, doi="10.1000/other").json()["detail"]["code"] == "key_taken"  # another work under the same key
    again = put(c, pid, doi="10.1000/A", data=PDF + b"more").json()
    assert again["id"] == source["id"] and again["version"] != source["version"]
    listed = c.get(f"/api/projects/{pid}/source-pdfs").json()
    assert [(s["key"], s["size"], s["marks"]) for s in listed["sources"]] == [("a2020", len(PDF) + 4, 0)]
    assert len(files(pid)) == 1
    assert c.delete(f"/api/projects/{pid}/source-pdfs/{source['id']}").status_code == 200
    assert files(pid) == [] and quota.user_bytes("own1") == before


def test_replace_names_the_pdf_whatever_its_key(c):
    pid = setup_project(c, "own1b")
    url = f"/api/projects/{pid}/source-pdfs"
    old, loose, other = (put(c, pid, key=key).json()["id"] for key in ("old1", "", "other"))
    assert c.post(f"{url}/{old}/marks", json={"quote": "a quote", "spots": [SPOT]}).status_code == 200
    new = put(c, pid, key="new1", source_id=old, data=PDF + b"2").json()
    assert (new["id"], new["key"], new["size"]) == (old, "new1", len(PDF) + 1)
    assert put(c, pid, key="", source_id=loose).json()["id"] == loose
    assert put(c, pid, key="other", source_id=old).status_code == 409
    assert put(c, pid, key="z", source_id="s_none").status_code == 404
    listed = c.get(url).json()["sources"]
    assert {s["id"]: s["marks"] for s in listed} == {old: 1, loose: 0, other: 0} and len(files(pid)) == 3


def test_highlights_are_limited_and_count_as_storage(c, monkeypatch):
    pid = setup_project(c, "own1c")
    sid = put(c, pid).json()["id"]
    url = f"/api/projects/{pid}/source-pdfs/{sid}/marks"
    before = quota.user_bytes("own1c")
    mark = c.post(url, json={"quote": "a quote", "spots": [SPOT], "note": "n" * 100}).json()
    assert quota.user_bytes("own1c") - before > 107
    long = {"quote": "q" * 9000, "spots": [{**SPOT, "text": "q" * 9000}] * 2}
    assert c.post(url, json=long).status_code == 413
    many = [{**SPOT, "page": n + 1} for n in range(100)]  # short pages, such as slides
    assert c.delete(f"{url}/{c.post(url, json={'quote': 'slides', 'spots': many}).json()['id']}").status_code == 200
    monkeypatch.setattr(sources, "MAX_MARKS", 1)
    assert c.post(url, json={"quote": "q", "spots": [SPOT]}).status_code == 409
    monkeypatch.setattr(quota, "quota_cap", lambda: quota.user_bytes("own1c") + 50)
    assert c.patch(f"{url}/{mark['id']}", json={"note": "n" * 200}).status_code == 413
    assert c.patch(f"{url}/{mark['id']}", json={"note": ""}).status_code == 200


def test_only_pdfs_up_to_the_limit_and_quota(c, monkeypatch):
    pid = setup_project(c, "own2")
    r = put(c, pid, data=b"<html>%PDF" + b" " * 2000)
    assert (r.status_code, r.json()["detail"]["code"]) == (400, "not_pdf")
    monkeypatch.setattr(sources, "max_bytes", lambda: 2000)
    assert put(c, pid).json()["detail"]["code"] == "too_large"
    monkeypatch.setattr(sources, "max_bytes", lambda: 10_000)
    monkeypatch.setattr(quota, "quota_cap", lambda: 1000)
    assert put(c, pid).status_code == 413
    assert files(pid) == [] and c.get(f"/api/projects/{pid}/source-pdfs").json()["sources"] == []


def test_large_upload_passes_the_request_guard_only_here(c):
    pid = setup_project(c, "own3")
    headers = {"content-length": str(40 * 1024 * 1024)}
    assert c.put(f"/api/projects/{pid}/files/a.png", content=b"x", headers=headers).status_code == 413
    assert c.put(f"/api/projects/{pid}/source-pdfs", params={"key": "k"}, content=PDF, headers=headers).status_code != 413
    assert c.put(f"/api/projects/{pid}/source-pdfs", content=PDF, headers={"content-length": str(60 * 1024 * 1024)}).status_code == 413


def test_rights_follow_the_project(c):
    pid = setup_project(c, "own4", ("ed4", "editor"), ("rev4", "reviewer"), ("out4", "reviewer"))
    assert c.delete(f"/api/projects/{pid}/members/out4").status_code == 200
    sid = put(c, pid).json()["id"]
    url = f"/api/projects/{pid}/source-pdfs"
    login(c, "ed4")
    assert put(c, pid, key="b").status_code == 200
    login(c, "rev4")
    assert c.get(f"{url}/{sid}/pdf").status_code == 200
    assert put(c, pid, key="c").status_code == 403
    assert c.delete(f"{url}/{sid}").status_code == 403
    assert c.patch(f"{url}/{sid}", json={"key": "z"}).status_code == 403
    assert c.post(f"{url}/fetch", json={"q": "10.1000/a", "key": "z"}).status_code == 403
    assert c.post(f"{url}/{sid}/marks", json={"quote": "a quote", "spots": [SPOT]}).status_code == 200
    login(c, "out4")
    for r in (c.get(url), c.get(f"{url}/{sid}/pdf"), c.get(f"{url}/{sid}/marks"), c.post(f"{url}/{sid}/marks", json={"quote": "q", "spots": [SPOT]}), put(c, pid)):
        assert r.status_code == 404


def test_marks_are_private_until_shared(c):
    pid = setup_project(c, "own5", ("rev5", "reviewer"))
    sid = put(c, pid).json()["id"]
    url = f"/api/projects/{pid}/source-pdfs/{sid}/marks"
    login(c, "rev5")
    mark = c.post(url, json={"quote": "a quote", "spots": [SPOT], "color": "green", "note": " look "}).json()
    assert (mark["shared"], mark["mine"], mark["note"], mark["spots"]) == (False, True, "look", [SPOT])
    login(c, "own5")
    assert c.get(url).json()["marks"] == []
    assert c.get(f"/api/projects/{pid}/source-pdfs").json()["sources"][0]["marks"] == 0
    assert c.patch(f"{url}/{mark['id']}", json={"note": "x"}).status_code == 404
    assert c.delete(f"{url}/{mark['id']}").status_code == 404
    login(c, "rev5")
    assert c.patch(f"{url}/{mark['id']}", json={"shared": True}).json()["shared"] is True
    login(c, "own5")
    [seen] = c.get(url).json()["marks"]
    assert (seen["username"], seen["mine"], seen["color"]) == ("rev5", False, "green")
    assert c.patch(f"{url}/{mark['id']}", json={"note": "x"}).status_code == 403
    assert c.delete(f"{url}/{mark['id']}").status_code == 200  # the project owner may tidy up shared ones
    assert c.post(url, json={"quote": "q", "spots": [{**SPOT, "end": 5}]}).status_code == 422
    assert c.post(url, json={"quote": "q", "spots": [SPOT], "color": "url(x)"}).status_code == 400


def test_a_pdf_moves_to_another_entry(c):
    pid = setup_project(c, "own6")
    sid, other = put(c, pid).json()["id"], put(c, pid, key="b").json()["id"]
    url = f"/api/projects/{pid}/source-pdfs"
    assert c.patch(f"{url}/{sid}", json={"key": "b"}).status_code == 409
    assert c.patch(f"{url}/{sid}", json={"key": "new", "doi": "10.1/n"}).json()["key"] == "new"
    assert put(c, pid, key="").status_code == put(c, pid, key="").status_code == 200  # several without an entry
    assert c.patch(f"{url}/{other}x", json={"key": "b"}).status_code == 404


def test_account_rename_and_deletion(c):
    pid = setup_project(c, "own7", ("rev7", "reviewer"))
    sid = put(c, pid).json()["id"]
    url = f"/api/projects/{pid}/source-pdfs/{sid}/marks"
    login(c, "rev7")
    c.post(url, json={"quote": "mine", "spots": [SPOT]})
    c.post(url, json={"quote": "ours", "spots": [SPOT], "shared": True})
    r = c.post("/api/me/name", json={"name": "rev7b", "password": "pass1234"})
    assert r.status_code == 200, r.text
    assert [m["mine"] for m in c.get(url).json()["marks"]] == [True, True]
    assert c.post("/api/me/delete", json={"password": "pass1234", "confirm": "rev7b"}).status_code == 200
    login(c, "own7")
    assert [(m["quote"], m["username"]) for m in c.get(url).json()["marks"]] == [("ours", "[deleted]")]
    con = db.connect()
    try:
        assert con.execute("SELECT COUNT(*) FROM source_marks").fetchone()[0] == 1
    finally:
        con.close()


def test_trash_keeps_pdfs_and_deletion_removes_them(c):
    register_user(c, "own8")
    did = make_doc(c)
    pid = project_of(c, did)
    put(c, pid)
    assert c.delete(f"/api/docs/{did}").status_code == 200
    assert len(files(pid)) == 1
    stray = deps.get_files_dir() / pid / sources.FOLDER / "new.pdf.tmp.1"
    stray.write_bytes(b"x")
    unknown = stray.with_name("s_x.abc.pdf")  # uploaded after the backup this database came from
    unknown.write_bytes(PDF)
    known = next(p for p in unknown.parent.glob("s_*.pdf") if p != unknown)
    old = (time.time() - 90 * 86400,) * 2  # uploaded long ago: the wait starts when the sweep first finds it
    os.utime(unknown, old)
    assert sources.reap_files() == 1 and sources.reap_files() == 0
    assert files(pid) == sorted([known.name, "s_x.abc.pdf.orphan"])
    known.rename(known.with_name(known.name + ".orphan"))  # the newer database is back
    assert sources.reap_files() == 0 and known.exists()
    os.utime(unknown.with_name(unknown.name + ".orphan"), (time.time() - 31 * 86400,) * 2)
    assert sources.reap_files() == 1 and files(pid) == [known.name]
    c.post("/api/me/delete", json={"password": "pass1234", "confirm": "own8"})
    assert not (deps.get_files_dir() / pid).exists()


# --- free download ---

@pytest.mark.parametrize("address", ["127.0.0.1", "10.0.0.5", "169.254.169.254", "192.168.1.1", "0.0.0.0", "100.64.0.1", "224.0.0.1", "::1", "fd00::1", "fe80::1%eth0", "fec0::1",
                                     "::ffff:127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::"])
def test_private_addresses_are_refused(monkeypatch, address):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("93.184.216.34", 443)), (2, 1, 6, "", (address, 443))])
    with pytest.raises(source_fetch.Unusable):
        source_fetch._resolve("https://papers.example/a.pdf")


@pytest.mark.parametrize("url", ["file:///etc/passwd", "ftp://a.example/x", "https://a.example:8443/x", "http://user:pw@a.example/x", "http://a.example:22/"])
def test_only_plain_web_addresses(monkeypatch, url):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("93.184.216.34", 443))])
    with pytest.raises(source_fetch.Unusable):
        source_fetch._resolve(url)


@pytest.fixture
def net(monkeypatch):
    """Hosts resolve to a public address unless listed as private; answers come from a table, OpenAlex from `work`."""
    state: dict[str, Any] = {"answers": {}, "private": set(), "asked": [], "work": {}}

    def resolve(host: str, *a: Any, **k: Any) -> list[Any]:
        return [(2, 1, 6, "", ("10.0.0.1" if host in state["private"] else "93.184.216.34", 443))]

    def answer(req: httpx.Request) -> httpx.Response:
        url = f"{req.url.scheme}://{req.headers['host']}{req.url.path}"
        assert req.url.host == "93.184.216.34"  # the checked address, not a second DNS answer
        state["asked"].append(url)
        status, headers, body = state["answers"].get(url, (404, {}, b""))
        return httpx.Response(status, headers=headers, stream=httpx.ByteStream(body))

    class Client(httpx.AsyncClient):
        def __init__(self, **_: Any) -> None:
            super().__init__(transport=httpx.MockTransport(answer))

    async def fetch(url: str, accept: str) -> tuple[int, httpx.Headers, bytes]:
        return 200, httpx.Headers(), json.dumps(state["work"]).encode()

    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    monkeypatch.setattr(source_fetch.httpx, "AsyncClient", Client)
    monkeypatch.setattr(cite_lookup, "_fetch", fetch)
    monkeypatch.setattr(source_fetch, "_slots", asyncio.Semaphore(2))
    return state


def works(*urls: str) -> dict[str, Any]:
    return {"best_oa_location": {"is_oa": True, "pdf_url": urls[0]}, "locations": [{"is_oa": True, "pdf_url": u} for u in urls] + [{"is_oa": False, "pdf_url": "https://closed.example/x"}]}


def test_download_tries_the_next_copy_and_checks_each_redirect(net, tmp_path: Path):
    net["work"] = works("https://one.example/a.pdf", "https://two.example/a.pdf", "https://three.example/a.pdf")
    net["private"] = {"inside.example"}
    net["answers"] = {
        "https://one.example/a.pdf": (302, {"location": "http://inside.example/admin"}, b""),
        "https://two.example/a.pdf": (200, {"content-type": "application/pdf"}, b"<html>Please sign in</html>"),
        "https://three.example/a.pdf": (301, {"location": "/b.pdf"}, b""),
        "https://three.example/b.pdf": (200, {}, PDF),
    }
    dest = tmp_path / "x.pdf"
    asyncio.run(source_fetch.download("10.1000/a", dest, 100_000))
    assert dest.read_bytes() == PDF
    assert net["asked"] == ["https://one.example/a.pdf", "https://two.example/a.pdf", "https://three.example/a.pdf", "https://three.example/b.pdf"]


def test_download_limits(net, tmp_path: Path):
    net["work"] = works("https://one.example/a.pdf")
    net["answers"] = {"https://one.example/a.pdf": (200, {}, PDF)}
    with pytest.raises(HTTPException) as exc:
        asyncio.run(source_fetch.download("10.1000/a", tmp_path / "x.pdf", 1000))
    assert exc.value.detail["code"] == "too_large"  # type: ignore[index]
    net["answers"] = {"https://one.example/a.pdf": (302, {"location": "https://one.example/a.pdf"}, b"")}
    net["asked"].clear()
    with pytest.raises(HTTPException) as exc:
        asyncio.run(source_fetch.download("10.1000/a", tmp_path / "x.pdf", 100_000))
    assert exc.value.detail["code"] == "no_pdf" and len(net["asked"]) == source_fetch.MAX_REDIRECTS + 1  # type: ignore[index]


def test_fetch_stores_the_free_pdf_of_an_arxiv_paper(c, net):
    pid = setup_project(c, "own9")
    net["answers"] = {"https://arxiv.org/pdf/1706.03762": (200, {}, PDF)}
    r = c.post(f"/api/projects/{pid}/source-pdfs/fetch", json={"q": "10.48550/arXiv.1706.03762", "key": "v2017", "title": "Attention"})
    assert r.status_code == 200, r.text
    assert (r.json()["key"], r.json()["size"]) == ("v2017", len(PDF))
    net["answers"].clear()
    r = c.post(f"/api/projects/{pid}/source-pdfs/fetch", json={"q": "10.48550/arXiv.1706.03762", "key": "v2017"})
    assert (r.status_code, r.json()["detail"]["code"]) == (404, "no_pdf")
    assert len(files(pid)) == 1  # the one it had stays
