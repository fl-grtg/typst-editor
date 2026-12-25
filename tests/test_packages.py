"""@preview packages through our server: cache, limits and access (fake registry, no network)."""
from __future__ import annotations

import asyncio
import gzip
import os
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import pytest
from conftest import make_doc, register_user
from fastapi import HTTPException

from backend import deps
from backend.services import packages

URL = "/api/packages/preview/"
CETZ = "cetz-0.5.2.tar.gz"
BIG = gzip.compress(os.urandom(500))


class Registry:
    def __init__(self):
        self.files = {CETZ: gzip.compress(b"cetz"), "index.json": b'[{"name":"cetz","version":"0.5.2"}]'}
        self.asked: list[str] = []
        self.reply = None  # callable(request) replacing the normal answer

    async def __call__(self, req: httpx.Request) -> httpx.Response:
        assert (req.url.scheme, req.url.host) == ("https", "packages.typst.org")
        name = req.url.path.removeprefix("/preview/")
        self.asked.append(name)
        await asyncio.sleep(0)
        if self.reply:
            res = self.reply(req)
        elif name in self.files:
            res = httpx.Response(200, content=self.files[name])
        else:
            res = httpx.Response(404)
        return httpx.Response(res.status_code, headers=res.headers, stream=httpx.ByteStream(res.content))  # unread, like from a socket


def offline(req):
    raise httpx.ConnectError("no route")


@pytest.fixture()
def registry(monkeypatch):
    reg, make = Registry(), packages._client

    def client():
        real = make()
        assert real.follow_redirects is False
        return httpx.AsyncClient(headers=real.headers, transport=httpx.MockTransport(reg))

    monkeypatch.setattr(packages, "_client", client)
    packages._failed.clear()
    yield reg
    packages._failed.clear()


def folder():
    return deps.get_files_dir().parent / "package-cache" / "preview"


def test_archive_is_downloaded_once_and_survives_a_dead_registry(c, registry):
    register_user(c, "alice")
    r = c.get(URL + CETZ)
    assert r.status_code == 200 and r.content == registry.files[CETZ]
    assert r.headers["content-type"] == "application/gzip" and "content-encoding" not in r.headers
    assert r.headers["cache-control"] == "private, max-age=31536000, immutable"
    registry.reply = offline
    assert c.get(URL + CETZ).content == registry.files[CETZ]
    assert registry.asked == [CETZ]
    assert [p.name for p in folder().iterdir()] == [CETZ]


def test_parallel_requests_share_one_download(c, registry):
    async def run():
        first = asyncio.create_task(packages.get(CETZ))
        await asyncio.sleep(0)
        first.cancel()  # a client that leaves does not stop it for the others
        return await asyncio.gather(*(packages.get(CETZ) for _ in range(5)))

    assert set(asyncio.run(run())) == {folder() / CETZ}
    assert registry.asked == [CETZ]


@pytest.mark.parametrize("name", [
    "cetz.tar.gz", "cetz-0.5.tar.gz", "cetz-0.5.2.zip", "Cetz-0.5.2.tar.gz", "cetz-0.5.2.tar.gz%0A", "-0.5.2.tar.gz",
    "..%5C..%5Capp.db", "..%2F..%2Fapp.db", "@evil.example-0.5.2.tar.gz", "cetz-0.5.2.tar.gz%3Fx", "a" * 200 + "-0.5.2.tar.gz",
])
def test_other_names_never_reach_the_registry(c, registry, name):
    register_user(c, "alice")
    assert c.get(URL + name).status_code == 404
    assert registry.asked == []


@pytest.mark.parametrize("reply", [
    lambda req: httpx.Response(302, headers={"location": "http://169.254.169.254/"}),
    lambda req: httpx.Response(200, content=b"<html>please log in</html>"),
    lambda req: httpx.Response(200, content=b"\x1f\x8b" + b"x" * 2000),  # over the lowered cap below
    lambda req: httpx.Response(200, content=b"\x1f\x8b"),
    lambda req: httpx.Response(200, content=BIG[:len(BIG) // 2]),  # connection closed halfway, no Content-Length
    lambda req: httpx.Response(200, content=BIG[:-8] + bytes(4) + BIG[-4:]),  # wrong checksum
    lambda req: httpx.Response(200, content=gzip.compress(bytes(100_000))),  # unpacks past the lowered cap
    lambda req: httpx.Response(200, headers={"content-encoding": "gzip"}, content=gzip.compress(b"\x1f\x8b")),
    lambda req: httpx.Response(500),
    offline,
])
def test_bad_replies_are_not_stored_and_not_retried_at_once(c, registry, monkeypatch, reply):
    register_user(c, "alice")
    monkeypatch.setattr(packages, "ARCHIVE_MAX", 1000)
    monkeypatch.setattr(packages, "ARCHIVE_UNPACKED_MAX", 10_000)
    registry.reply = reply
    assert [c.get(URL + CETZ).status_code for _ in range(2)] == [502, 502]
    assert registry.asked == [CETZ]
    assert not folder().exists() or not list(folder().iterdir())
    registry.reply = None
    packages._failed.clear()  # the pause is over
    assert c.get(URL + CETZ).status_code == 200


def test_missing_package_is_remembered_and_does_not_block_others(c, registry):
    register_user(c, "alice")
    assert [c.get(URL + "nope-1.0.0.tar.gz").status_code for _ in range(2)] == [404, 404]
    assert c.get(URL + CETZ).status_code == 200
    assert registry.asked == ["nope-1.0.0.tar.gz", CETZ]


def test_index_is_refreshed_and_stale_when_the_registry_is_down(c, registry):
    register_user(c, "alice")
    old = c.get(URL + "index.json")
    assert old.json()[0]["name"] == "cetz" and old.headers["cache-control"] == "no-store"
    c.get(URL + "index.json")
    assert registry.asked == ["index.json"]
    outdated = time.time() - packages.INDEX_TTL - 1
    os.utime(folder() / "index.json", (outdated, outdated))
    registry.reply = offline
    assert c.get(URL + "index.json").content == old.content
    packages._failed.clear()
    registry.reply = lambda req: httpx.Response(200, content=b"[]")
    assert c.get(URL + "index.json").json() == []


def test_cache_drops_what_was_not_used_for_longest(c, registry, monkeypatch):
    names = [f"p-0.0.{i}.tar.gz" for i in range(3)]
    registry.files = {n: gzip.compress(os.urandom(70)) for n in names}
    monkeypatch.setattr(packages, "CACHE_MAX", 200)  # room for two
    asyncio.run(packages.get(names[0]))
    asyncio.run(packages.get(names[1]))
    leftover = folder() / ".tmp-killed"
    leftover.write_bytes(b"x")
    for i, p in enumerate((leftover, folder() / names[0], folder() / names[1])):
        os.utime(p, (i + 1, i + 1))
    assert packages.cached(names[0])  # used again: names[1] is now the oldest
    asyncio.run(packages.get(names[2]))
    assert sorted(p.name for p in folder().iterdir()) == [names[0], names[2]]


def test_parallel_cleanups_delete_no_more_than_needed(c, monkeypatch):
    folder().mkdir(parents=True)
    for i in range(20):
        p = folder() / f"p-0.0.{i}.tar.gz"
        p.write_bytes(bytes(10))
        os.utime(p, (i + 1, i + 1))
    monkeypatch.setattr(packages, "CACHE_MAX", 100)
    unlink = Path.unlink

    def slow(self, missing_ok=False):
        time.sleep(0.005)  # lets the other threads list the same files
        unlink(self, missing_ok)

    monkeypatch.setattr(Path, "unlink", slow)
    new = []
    for i in range(20, 24):  # four downloads finish together
        tmp = folder() / f"{packages.TMP_PREFIX}{i}"
        tmp.write_bytes(gzip.compress(b"x"))
        new.append((tmp, folder() / f"p-0.0.{i}.tar.gz"))
    size = new[0][0].stat().st_size
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(lambda a: packages._publish(*a), new))
    left = sorted(p.name for p in folder().iterdir())
    kept_old = (100 - 4 * size) // 10
    assert left == sorted([f"p-0.0.{i}.tar.gz" for i in range(20 - kept_old, 24)])


def test_access_needs_a_session_or_a_read_link(c, registry, monkeypatch):
    monkeypatch.setenv("RATE_READ_PER_MIN", "2")
    register_user(c, "alice")
    did = make_doc(c)
    tok = c.post(f"/api/docs/{did}/read-token", json={}).json()["token"]
    c.post("/api/logout")
    assert c.get(URL + CETZ).status_code == 401
    assert c.get(URL + CETZ, params={"read": "wrong"}).status_code == 404
    assert c.get(URL + "index.json", params={"read": tok}).status_code == 401
    assert registry.asked == []
    # New downloads through a read link spend its small budget, stored packages do not.
    assert [c.get(URL + CETZ, params={"read": tok}).status_code for _ in range(5)] == [200] * 5
    assert [c.get(f"{URL}nope-1.0.{i}.tar.gz", params={"read": tok}).status_code for i in range(3)] == [404, 429, 429]


def test_only_new_packages_count_for_a_user(c, registry, monkeypatch):
    monkeypatch.setenv("RATE_PACKAGES_PER_MIN", "2")
    register_user(c, "alice")
    assert [c.get(URL + CETZ).status_code for _ in range(5)] == [200] * 5
    assert [c.get(f"{URL}nope-1.0.{i}.tar.gz").status_code for i in range(3)] == [404, 429, 429]
    assert c.get(URL + CETZ).status_code == 200
    c.post("/api/logout")
    register_user(c, "bob")  # same address, own budget
    assert [c.get(f"{URL}nope-1.0.{i}.tar.gz").status_code for i in range(3)] == [404, 404, 429]


def test_stored_packages_stay_limited_for_read_links(c, registry, monkeypatch):
    monkeypatch.setenv("RATE_PACKAGES_PER_MIN", "3")
    register_user(c, "alice")
    did = make_doc(c)
    tok = c.post(f"/api/docs/{did}/read-token", json={}).json()["token"]
    c.post("/api/logout")
    assert [c.get(URL + CETZ, params={"read": tok}).status_code for _ in range(4)] == [200, 200, 200, 429]


def test_browser_may_only_connect_to_us(c):
    assert "connect-src 'self';" in c.get("/healthz").headers["content-security-policy"]


THUMB = "cetz-0.5.2-small.webp"


def test_waiting_thumbnails_leave_room_for_packages(c, registry, monkeypatch):
    async def run():
        gate, normal = asyncio.Event(), packages._fetch

        async def fetch(name, path):
            if name.endswith(".webp"):
                registry.asked.append(name)
                await gate.wait()
            else:
                await normal(name, path)

        monkeypatch.setattr(packages, "_fetch", fetch)
        monkeypatch.setattr(packages, "_slots", asyncio.Semaphore(8))
        monkeypatch.setattr(packages, "_thumb_slots", asyncio.Semaphore(3))
        thumbs = [asyncio.create_task(packages.get(f"cetz-0.0.{n}-small.webp")) for n in range(20)]
        while len(registry.asked) < 3:
            await asyncio.sleep(0)
        await asyncio.wait_for(packages.get(CETZ), 10)
        assert len(registry.asked) == 4  # three pictures and the package, the other pictures wait
        gate.set()
        await asyncio.gather(*thumbs)

    asyncio.run(run())


def test_unreachable_thumbnails_stop_only_thumbnails(c, registry):
    def timeout(req):
        raise httpx.ConnectTimeout("too slow")

    register_user(c, "alice")
    url = "/api/packages/thumbnails/"
    registry.reply = timeout
    assert c.get(url + THUMB).status_code == c.get(url + "other-1.0.0-small.webp").status_code == 502
    assert registry.asked == ["thumbnails/" + THUMB]  # the second one was not tried
    registry.reply = None
    assert c.get(URL + CETZ).status_code == 200


def test_full_disk_is_reported(c, registry, monkeypatch):
    def full(*a, **k):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(packages.tempfile, "mkstemp", full)
    with pytest.raises(HTTPException) as e:
        asyncio.run(packages.get(CETZ))
    assert e.value.status_code == 503
