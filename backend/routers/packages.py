"""Typst Universe packages for the compiler in the browser, from this server's cache."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse

from backend import auth, deps
from backend.routers.readmode import check_read_token
from backend.services import packages

router = APIRouter()


def _reader(req: Request, read: str = "") -> tuple[str, str]:
    """Who may load packages: a signed-in user, or without an account the holder of a read link -> (user, token)."""
    if not read or auth.verify_session(deps.session_token(req)):
        return deps.me(req), ""
    deps.limited(req, "packages")
    check_read_token(read)
    return "", read


@router.get("/api/packages/preview/index.json")
async def package_index(req: Request, user: str = Depends(deps.me)) -> FileResponse:
    deps.limited(req, "packages", key=user, per_ip=False)
    return FileResponse(await packages.get(packages.INDEX), media_type="application/json")


@router.get("/api/packages/preview/{archive}")
async def package_archive(archive: str, req: Request, reader: tuple[str, str] = Depends(_reader)) -> FileResponse:
    user, token = reader
    if not packages.cached(archive):  # stored ones cost a signed-in user nothing: a refused import would break the document
        if user:
            deps.limited(req, "packages", key=user, per_ip=False)
        else:
            deps.limited(req, "read", key=token[:16])  # without an account, new downloads get the tighter limit
    return FileResponse(await packages.get(archive), media_type="application/gzip")
