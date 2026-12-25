"""Typst Universe packages for the compiler in the browser, from this server's cache."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse

from backend import auth, deps
from backend.routers.readmode import check_read_token
from backend.services import packages

router = APIRouter()


def _read_token(req: Request, read: str = "") -> str:
    """Who may load packages: signed-in users (returns "") and holders of a valid read link (returns its token)."""
    deps.limited(req, "packages")
    if not read or auth.verify_session(deps.session_token(req)):
        deps.me(req)
        return ""
    check_read_token(read)
    return read


@router.get("/api/packages/preview/index.json")
async def package_index(req: Request, user: str = Depends(deps.me)) -> FileResponse:
    deps.limited(req, "packages")
    return FileResponse(await packages.get(packages.INDEX), media_type="application/json")


@router.get("/api/packages/preview/{archive}")
async def package_archive(archive: str, req: Request, token: str = Depends(_read_token)) -> FileResponse:
    if token and not packages.cached(archive):
        deps.limited(req, "read", key=token[:16])  # without an account, new downloads get the tighter limit
    return FileResponse(await packages.get(archive), media_type="application/gzip")
