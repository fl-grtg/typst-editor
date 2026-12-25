"""Typst Universe packages: downloaded from the registry once, then served from DATA_DIR."""
from __future__ import annotations

import asyncio
import gzip
import json
import logging
import os
import re
import tempfile
import threading
import time
import zlib
from contextlib import suppress
from pathlib import Path
from typing import IO

import httpx
from fastapi import HTTPException

from backend import deps

log = logging.getLogger("typst.packages")

REGISTRY = "https://packages.typst.org/preview/"
INDEX = "index.json"
# <name>-<version>.tar.gz as the registry publishes them: kebab-case name, plain three-part version.
ARCHIVE_RE = re.compile(r"(?=.{1,100}\Z)[a-z0-9]+(?:-[a-z0-9]+)*-[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}\.tar\.gz")
THUMB_RE = re.compile(ARCHIVE_RE.pattern.replace(r"\.tar\.gz", r"-small\.webp"))  # preview picture of a template
ARCHIVE_MAX = 64 * 1024 * 1024
ARCHIVE_UNPACKED_MAX = 512 * 1024 * 1024
INDEX_MAX = 32 * 1024 * 1024
THUMB_MAX = 2 * 1024 * 1024
CACHE_MAX = 1024 * 1024 * 1024  # all archives together, the least recently used ones go first
INDEX_TTL = 600  # the registry's own max-age
DEADLINE = 60  # seconds for one whole download (httpx only limits each read); the preview gives up after 90
THUMB_DEADLINE = 15
RETRY_AFTER = 15  # no new attempt this soon after a failure, whoever asks; browsers wait as long (PKG_PAUSE in 50-preview.js)
MISSING_FOR = 60
TMP_PREFIX = ".tmp-"

_running: dict[Path, asyncio.Task[None]] = {}
_failed: dict[Path, tuple[float, int, str]] = {}  # file (or its folder: whole registry) -> (until, status, detail)
_slots = asyncio.Semaphore(8)
_thumb_slots = asyncio.Semaphore(3)  # pictures never keep a package waiting
_prune_lock = threading.Lock()


def _folder() -> Path:
    return deps.get_files_dir().parent / "package-cache" / "preview"


def _client() -> httpx.AsyncClient:
    # identity: the size cap counts the bytes we store, a compressed reply could expand past it
    return httpx.AsyncClient(headers={"User-Agent": "typst-editor", "Accept-Encoding": "identity"},
                             timeout=httpx.Timeout(20.0, connect=8.0), follow_redirects=False)


def cached(name: str) -> Path | None:
    """The stored file, or None if it is missing or an outdated index. 404 for a name the registry cannot have."""
    if name != INDEX and not ARCHIVE_RE.fullmatch(name) and not THUMB_RE.fullmatch(name):
        raise HTTPException(404, "Package not found")
    path = _folder() / name
    try:
        if name == INDEX:
            return path if time.time() - path.stat().st_mtime < INDEX_TTL else None
        os.utime(path)  # last use, for _prune
    except OSError:
        return None
    return path


async def get(name: str) -> Path:
    """Path of the stored file, downloading it first if needed."""
    if path := cached(name):
        return path
    path = _folder() / name
    task = _running.get(path)
    if task is None:  # everyone who wants this file waits for the same download
        task = _running[path] = asyncio.create_task(_download(name, path))
        task.add_done_callback(lambda t: _finished(path, t))
    try:
        await asyncio.shield(task)  # a client that gives up does not stop it: the next attempt finds the file
    except HTTPException:
        if name == INDEX and path.is_file():
            return path  # an old index beats none
        raise
    return path


def _finished(path: Path, task: asyncio.Task[None]) -> None:
    _running.pop(path, None)
    if not task.cancelled():
        task.exception()  # mark as seen, even if every waiter has left


def _fail(key: Path, seconds: int, status: int, detail: str) -> HTTPException:
    if len(_failed) > 1000:
        _failed.clear()
    _failed[key] = (time.monotonic() + seconds, status, detail)
    return HTTPException(status, detail)


async def _download(name: str, path: Path) -> None:
    # A dialog asks for dozens of pictures at once. They wait among themselves, and one that finds no connection
    # stops only the other pictures: the next package still gets its own attempt.
    thumb = name.endswith(".webp")
    registry = path.parent
    down = registry / "thumbnails" if thumb else registry
    async with _thumb_slots if thumb else _slots:
        for key in (path, down, registry):
            until, status, detail = _failed.get(key, (0.0, 0, ""))
            if time.monotonic() < until:
                raise HTTPException(status, detail)
        try:
            async with asyncio.timeout(THUMB_DEADLINE if thumb else DEADLINE):
                await _fetch(name, path)
        except (httpx.ConnectError, httpx.ConnectTimeout) as e:
            log.warning("package registry unreachable: %r", e)
            raise _fail(down, RETRY_AFTER, 502, "Could not reach the package registry") from e
        except (httpx.HTTPError, TimeoutError, ValueError) as e:
            log.warning("package download failed (%s): %r", name, e)
            raise _fail(path, RETRY_AFTER, 502, "Package download failed") from e
        except OSError as e:
            log.error("cannot store package %s: %s", name, e)
            raise _fail(path, RETRY_AFTER, 503, "Could not store the package") from e


async def _fetch(name: str, path: Path) -> None:
    thumb = name.endswith(".webp")
    cap = INDEX_MAX if name == INDEX else THUMB_MAX if thumb else ARCHIVE_MAX
    async with _client() as client, client.stream("GET", REGISTRY + ("thumbnails/" if thumb else "") + name) as res:
        if res.status_code == 404:
            raise _fail(path, MISSING_FOR, 404, "Package not found")
        if res.status_code != 200 or res.headers.get("content-encoding", "identity") != "identity":
            raise ValueError(f"unexpected reply: status {res.status_code}")
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=TMP_PREFIX, dir=path.parent)
        try:
            with os.fdopen(fd, "wb") as f:
                size = 0
                async for chunk in res.aiter_raw():
                    size += len(chunk)
                    if size > cap:
                        raise ValueError(f"larger than {cap} bytes")
                    f.write(chunk)
            await asyncio.to_thread(_publish, Path(tmp), path)
        finally:
            with suppress(OSError):
                os.unlink(tmp)


def _check_gzip(f: IO[bytes]) -> None:
    """Read to the end, which compares length and checksum: a reply cut short looks complete otherwise."""
    size = 0
    try:
        with gzip.GzipFile(fileobj=f) as unpacked:
            while chunk := unpacked.read(1024 * 1024):
                size += len(chunk)
                if size > ARCHIVE_UNPACKED_MAX:
                    raise ValueError(f"unpacks to more than {ARCHIVE_UNPACKED_MAX} bytes")
    except (EOFError, gzip.BadGzipFile, zlib.error) as e:
        raise ValueError(f"broken gzip archive: {e}") from e
    if not size:
        raise ValueError("empty archive")


def _publish(tmp: Path, path: Path) -> None:
    """Check and store a finished download. An archive stays for good, so a broken one or an error page must not get in."""
    with open(tmp, "rb+") as f:
        if path.name == INDEX:
            if not isinstance(json.load(f), list):
                raise ValueError("not a package index")
        elif path.suffix == ".webp":
            if (head := f.read(12))[:4] != b"RIFF" or head[8:] != b"WEBP":
                raise ValueError("not a WebP picture")
        else:
            _check_gzip(f)
        os.fsync(f.fileno())
    os.replace(tmp, path)
    with _prune_lock:  # parallel runs would count each other's files
        _prune(path.parent)


def _prune(folder: Path) -> None:
    """Drop the archives not used for longest until the rest fits, and leftovers of a killed process."""
    files = []
    for p in folder.iterdir():
        with suppress(OSError):  # another download may finish or prune meanwhile
            st = p.stat()
            if p.name.startswith(TMP_PREFIX):
                if time.time() - st.st_mtime > 3600:
                    p.unlink()
            elif p.name != INDEX:
                files.append((st.st_mtime, st.st_size, p))
    total = sum(size for _, size, _ in files)
    for _, size, p in sorted(files):
        if total <= CACHE_MAX:
            break
        with suppress(OSError):
            p.unlink(missing_ok=True)
            total -= size
