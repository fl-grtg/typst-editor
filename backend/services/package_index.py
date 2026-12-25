"""What the editor offers from Typst Universe: a compact list of all packages."""
from __future__ import annotations

import asyncio
import gzip
import json
import re
import threading
from pathlib import Path
from typing import Any

from backend.services import packages

TYPST_VERSION = (0, 15, 1)  # the compiler we ship (Dockerfile, vendor/)

_lock = threading.Lock()
_list: tuple[tuple[str, int], bytes] | None = None  # (index path, mtime) -> gzipped compact list


def _version(raw: str) -> tuple[int, ...]:
    nums = [int(n) for n in re.findall(r"\d+", raw)[:3]]
    return tuple(nums + [0] * (3 - len(nums)))


def _supported(entry: dict[str, Any]) -> bool:
    return _version(str(entry.get("compiler") or "0")) <= TYPST_VERSION


def compact(index: list[Any]) -> list[dict[str, Any]]:
    """One entry per package, versions newest first. The index repeats everything for each version and is far
    larger. Packages with many releases come first: the registry has no download numbers."""
    by_name: dict[str, list[dict[str, Any]]] = {}
    for e in index:
        if isinstance(e, dict) and packages.ARCHIVE_RE.fullmatch(f"{e.get('name')}-{e.get('version')}.tar.gz"):
            by_name.setdefault(e["name"], []).append(e)
    out = []
    for name, entries in by_name.items():
        entries.sort(key=lambda e: _version(e["version"]), reverse=True)
        best = next((e for e in entries if _supported(e)), entries[0])
        item: dict[str, Any] = {"name": name, "description": str(best.get("description") or ""),
                                "versions": [e["version"] for e in entries]}
        if newer := [e["version"] for e in entries if not _supported(e)]:
            item["unsupported"] = newer  # these need a newer Typst than ours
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
            _list = key, gzip.compress(body.encode(), 6, mtime=0)
        return _list[1]
