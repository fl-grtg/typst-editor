"""What the editor offers from Typst Universe: a compact list of all packages, and projects from templates."""
from __future__ import annotations

import asyncio
import gzip
import json
import posixpath
import re
import tarfile
import tempfile
import threading
import zipfile
from pathlib import Path
from typing import IO, Any, BinaryIO, cast

from fastapi import HTTPException

from backend import config
from backend.constants import EXPORT_MAX, UPLOAD_MAX
from backend.services import packages, projectzip

TYPST_VERSION = (0, 15, 1)  # the compiler we ship (Dockerfile, vendor/)
UNPACKED_MAX = 256 * 1024 * 1024  # a whole archive while reading it, its template may have EXPORT_MAX of that
MEMBERS_MAX = 20_000
HEADERS_MAX = 256 * 1024  # what one entry may have besides its content (long names, attributes): tarfile keeps it in memory

_lock = threading.Lock()
_list: tuple[tuple[str, int], bytes] | None = None  # (index path, mtime) -> gzipped compact list


def _version(raw: str) -> tuple[int, ...]:
    nums = [int(n) for n in re.findall(r"\d{1,9}", raw)[:3]]
    return tuple(nums + [0] * (3 - len(nums)))


def _supported(entry: dict[str, Any]) -> bool:
    return _version(str(entry.get("compiler") or "0")) <= TYPST_VERSION


def _person(raw: str) -> str:
    return re.sub(r"\s*<[^>]*>", "", raw).strip()  # without e-mail or web address


def _texts(value: Any) -> list[str]:
    return [v for v in value if isinstance(v, str)] if isinstance(value, list) else []


def compact(index: list[Any]) -> list[dict[str, Any]]:
    """One entry per package, versions newest first. The index repeats everything for each version and is far
    larger. Packages with many releases come first: the registry has no download numbers."""
    by_name: dict[str, list[dict[str, Any]]] = {}
    for e in index:
        if isinstance(e, dict) and isinstance(e.get("name"), str) and packages.ARCHIVE_RE.fullmatch(f"{e.get('name')}-{e.get('version')}.tar.gz"):
            by_name.setdefault(e["name"], []).append(e)
    out = []
    for name, entries in by_name.items():
        entries.sort(key=lambda e: _version(e["version"]), reverse=True)
        best = next((e for e in entries if _supported(e)), entries[0])
        item: dict[str, Any] = {"name": name, "description": str(best.get("description") or ""),
                                "versions": [e["version"] for e in entries]}
        if newer := [e["version"] for e in entries if not _supported(e)]:
            item["unsupported"] = newer  # these need a newer Typst than ours
        if isinstance(best.get("template"), dict) and _supported(best):
            item["template"] = {
                "version": best["version"], "license": str(best.get("license") or ""),
                "authors": [_person(a) for a in _texts(best.get("authors"))],
                "categories": _texts(best.get("categories")),
                "keywords": _texts(best.get("keywords")) + _texts(best.get("disciplines"))}
        out.append(item)
    out.sort(key=lambda p: (-len(p["versions"]), p["name"]))
    return out


async def package_list() -> bytes:
    """The compact list as gzipped JSON, built once per stored index."""
    return await asyncio.to_thread(_build, await packages.get(packages.INDEX))


def _build(path: Path) -> bytes:
    global _list
    with _lock:
        key = (str(path), path.stat().st_mtime_ns)
        if _list is None or _list[0] != key:
            body = json.dumps(compact(json.loads(path.read_bytes())), ensure_ascii=False, separators=(",", ":"))
            _list = key, gzip.compress(body.encode(errors="replace"), 6, mtime=0)
        return _list[1]


class _Capped:
    """Reads a decompressed archive up to a limit, so a small download cannot unpack without end."""

    def __init__(self, stream: gzip.GzipFile) -> None:
        self.stream, self.pos, self.end = stream, 0, HEADERS_MAX

    def allow(self, content_end: int) -> None:
        """Up to the end of this entry's content and the next header."""
        self.end = min(content_end + HEADERS_MAX, UNPACKED_MAX)

    def read(self, size: int = -1) -> bytes:
        left = self.end - self.pos
        data = self.stream.read(size if 0 <= size <= left else left + 1)
        self.pos += len(data)
        if self.pos > self.end:
            raise HTTPException(413, "Template too large")
        return data


def _hidden(path: str) -> bool:
    return any(part.startswith(".") and part not in (".", "..") for part in path.split("/"))


def _template_zip(archive: Path, folder: str, out: IO[bytes]) -> None:
    """Copy the archive's template folder into a ZIP. Nothing is unpacked to disk, and the ZIP import checks
    every path. Hidden files (.git, .gitignore) stay out: a project has no use for them."""
    prefix = "" if folder == "." else folder + "/"
    count = total = 0
    try:
        with gzip.GzipFile(archive) as raw, tarfile.open(fileobj=cast(IO[bytes], capped := _Capped(raw)), mode="r|") as tar, \
                zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as z:
            for seen, member in enumerate(tar):
                capped.allow(tar.offset)  # where the next header starts
                tar.members.clear()  # type: ignore[attr-defined]  # it would keep every header until the end
                if seen >= MEMBERS_MAX:
                    raise HTTPException(413, "Too many files in the package")
                name = member.name.removeprefix("./")
                if not name.startswith(prefix) or member.isdir() or _hidden(name):
                    continue
                if "\\" in name:  # a ZIP entry written on Windows would turn it into a folder
                    raise HTTPException(400, "Unsafe path in the template")
                if not member.isreg():
                    raise HTTPException(400, "The template contains links or special files")
                count, total = count + 1, total + member.size
                if count > config.load().MAX_FILES_PER_DOC + 1:
                    raise HTTPException(400, "Too many files in the template")
                if member.size > UPLOAD_MAX or total > EXPORT_MAX:
                    raise HTTPException(413, "Template too large")
                source = tar.extractfile(member)
                assert source is not None  # a regular file always has content
                z.writestr(name[len(prefix):], source.read())
    except (tarfile.TarError, EOFError, OSError, ValueError, RecursionError) as e:  # recursion: endless chain of long names
        raise HTTPException(502, "Could not read the package") from e


async def create_project(user: str, name: str, version: str, title: str) -> dict[str, Any]:
    """A new project from the package's template folder, its entrypoint opened as the document."""
    index = await packages.get(packages.INDEX)
    entry = await asyncio.to_thread(_find, index, name, version)
    template = entry.get("template") if entry else None
    if not isinstance(template, dict):
        raise HTTPException(404, "Template not found")
    archive = await packages.get(f"{name}-{version}.tar.gz")
    return await asyncio.to_thread(_create, user, archive, template, title)


def _find(index: Path, name: str, version: str) -> dict[str, Any] | None:
    return next((e for e in json.loads(index.read_bytes())
                 if isinstance(e, dict) and e.get("name") == name and e.get("version") == version), None)


def _create(user: str, archive: Path, template: dict[str, Any], title: str) -> dict[str, Any]:
    main = posixpath.normpath(str(template.get("entrypoint") or "main.typ"))
    with tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024) as z:
        _template_zip(archive, posixpath.normpath(str(template.get("path") or "template")), z)
        return projectzip.import_project_zip(user, cast(BinaryIO, z), [main], name=title, titles={main: title})
