"""Static frontend delivery."""
from __future__ import annotations

import functools
import gzip
import mimetypes
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, Response

from backend import deps

router = APIRouter()


FRONT_FILES = deps.IMMUTABLE_SHELL  # one asset set: served files = immutable-cache files


@functools.lru_cache(maxsize=256)
def _gz(path: str, mtime_ns: int) -> bytes:
    # Once per file and version (vendor/ is ~70 MB, ~27 MB compressed), not per client; mtime: a rebuilt index.html is new.
    return gzip.compress(Path(path).read_bytes(), 6, mtime=0)


def _serve(p: Path, req: Request) -> Response:
    """Only static files are compressed: API answers can carry secrets next to reflected input (BREACH)."""
    if "gzip" in req.headers.get("accept-encoding", "") and p.suffix not in (".png", ".woff", ".woff2"):
        return Response(_gz(str(p), p.stat().st_mtime_ns), media_type=mimetypes.guess_type(p.name)[0],
                        headers={"Content-Encoding": "gzip", "Vary": "Accept-Encoding"})
    return FileResponse(str(p), headers={"Vary": "Accept-Encoding"})


@router.get("/")
def frontend_root(req: Request) -> Response:
    try:
        return _serve(deps.ROOT / "index.html", req)
    except (FileNotFoundError, RuntimeError, OSError):
        raise HTTPException(404, "Not found") from None


@router.get("/vendor/{name}")
def frontend_vendor(name: str, req: Request) -> Response:
    if name in deps.VENDOR_FILES:
        p = deps.ROOT / "vendor" / name
        if p.is_file():
            try:
                return _serve(p, req)
            except (FileNotFoundError, RuntimeError, OSError):
                pass
    raise HTTPException(404, "Not found")


@router.get("/{name}")
def frontend_file(name: str, req: Request) -> Response:
    if name in FRONT_FILES:
        p = deps.ROOT / name
        if p.is_file():
            try:
                return _serve(p, req)
            except (FileNotFoundError, RuntimeError, OSError):
                pass
    raise HTTPException(404, "Not found")
