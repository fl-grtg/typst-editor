"""Finding Typst Universe packages and starting projects from their templates."""
from __future__ import annotations

import gzip
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from backend import deps
from backend.constants import TITLE_MAX
from backend.services import package_index, packages

router = APIRouter()


class TemplateProject(BaseModel):
    name: str = Field(max_length=100)
    version: str = Field(max_length=20)
    title: str = Field(max_length=TITLE_MAX)


@router.get("/api/packages")
async def package_list(req: Request, user: str = Depends(deps.me)) -> Response:
    """Every package once, with its versions (see package_index.compact)."""
    deps.limited(req, "packages", key=user, per_ip=False)
    body = await package_index.package_list()
    if "gzip" not in req.headers.get("accept-encoding", ""):
        return Response(gzip.decompress(body), media_type="application/json")
    return Response(body, media_type="application/json", headers={"Content-Encoding": "gzip", "Vary": "Accept-Encoding"})


@router.get("/api/packages/thumbnails/{name}")
async def thumbnail(name: str, req: Request, user: str = Depends(deps.me)) -> FileResponse:
    deps.limited(req, "file_read")  # one page of results asks for many, which must not use up the compiler's limit
    if not packages.THUMB_RE.fullmatch(name):
        raise HTTPException(404, "Package not found")
    return FileResponse(await packages.get(name), media_type="image/webp")


@router.post("/api/packages/project")
async def template_project(b: TemplateProject, req: Request, user: str = Depends(deps.me)) -> dict[str, Any]:
    deps.limited(req, "create")
    return await package_index.create_project(user, b.name, b.version, b.title.strip() or b.name)
