"""PDFs of a project's sources: upload, free download, reading, and the highlights in them."""
from __future__ import annotations

import asyncio
from typing import Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from backend import deps
from backend.services import cite_lookup, source_fetch, sources

router = APIRouter(prefix="/api/projects/{project_id}/source-pdfs")
Color = Literal["yellow", "green", "blue", "pink"]


class Entry(BaseModel):
    key: str = Field("", max_length=200)
    doi: str = Field("", max_length=300)
    title: str = Field("", max_length=500)


class FetchReq(Entry):
    q: str = Field(min_length=1, max_length=500)  # DOI, arXiv ID or OpenAlex ID, never a URL to download
    source_id: str = Field("", max_length=64)  # the PDF to replace


class Spot(BaseModel):
    page: int = Field(ge=1, le=100_000)
    start: int = Field(ge=0, le=10_000_000)
    end: int = Field(ge=0, le=10_000_000)
    text: str = Field(min_length=1, max_length=10_000)


class NewMark(BaseModel):
    quote: str = Field(min_length=1, max_length=10_000)
    spots: list[Spot] = Field(min_length=1, max_length=100)
    color: Color = "yellow"
    note: str = Field("", max_length=5000)
    shared: bool = False


class MarkChange(BaseModel):
    color: Color | None = None
    note: str | None = Field(None, max_length=5000)
    shared: bool | None = None


@router.get("")
def list_sources(project_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "files_list")
    return sources.list_all(project_id, user)


@router.put("")
async def upload(project_id: str, req: Request, key: str = Query("", max_length=200), doi: str = Query("", max_length=300),
                 title: str = Query("", max_length=500), source_id: str = Query("", max_length=64), user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "files")
    await asyncio.to_thread(sources.require_edit, project_id, user)
    limit, size, head = sources.max_bytes(), 0, b""
    tmp = await asyncio.to_thread(sources.new_tmp, project_id)
    try:
        with open(tmp, "wb") as out:  # to disk piece by piece: 50 MB per upload would not fit a small server's memory
            async for chunk in req.stream():
                size += len(chunk)
                if size > limit:
                    raise cite_lookup._error(413, "too_large", "The PDF is too large")
                head += chunk[:source_fetch.PDF_MAGIC_IN] if len(head) < source_fetch.PDF_MAGIC_IN else b""
                await asyncio.to_thread(out.write, chunk)
        if not source_fetch.is_pdf(head):
            raise cite_lookup._error(400, "not_pdf", "This file is not a PDF")
        return await asyncio.to_thread(sources.adopt, project_id, user, tmp, key, doi, title, source_id)
    finally:
        tmp.unlink(missing_ok=True)


@router.post("/fetch")
async def fetch(project_id: str, b: FetchReq, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "cite", user)
    await asyncio.to_thread(sources.require_edit, project_id, user)
    tmp = await asyncio.to_thread(sources.new_tmp, project_id)
    try:
        await source_fetch.download(b.q, tmp, sources.max_bytes())
        return await asyncio.to_thread(sources.adopt, project_id, user, tmp, b.key, b.doi, b.title, b.source_id)
    finally:
        tmp.unlink(missing_ok=True)


@router.patch("/{source_id}")
def assign(project_id: str, source_id: str, b: Entry, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "files")
    return sources.assign(project_id, user, source_id, b.key, b.doi, b.title)


@router.delete("/{source_id}")
def remove(project_id: str, source_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "files")
    sources.remove(project_id, user, source_id)
    return {"ok": True}


@router.get("/{source_id}/pdf")
def pdf(project_id: str, source_id: str, req: Request, user: str = Depends(deps.me)) -> FileResponse:
    deps.limited(req, "file_read")
    path, name = sources.pdf_path(project_id, user, source_id)
    return FileResponse(path, media_type="application/pdf", headers={  # an attachment even when opened directly: never a page of this site
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})


@router.get("/{source_id}/marks")
def marks(project_id: str, source_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "files_list")
    return {"marks": sources.marks(project_id, user, source_id)}


@router.post("/{source_id}/marks")
def add_mark(project_id: str, source_id: str, b: NewMark, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "comments")
    if any(s.end <= s.start for s in b.spots):
        raise HTTPException(422, "Empty highlight")
    if len(b.quote) + sum(len(s.text) for s in b.spots) > sources.MAX_MARK_TEXT:
        raise HTTPException(413, "This highlight is too long")
    return sources.add_mark(project_id, user, source_id, b.quote, [s.model_dump() for s in b.spots], b.color, b.note.strip(), b.shared)


@router.patch("/{source_id}/marks/{mark_id}")
def update_mark(project_id: str, source_id: str, mark_id: str, b: MarkChange, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "comments")
    changes = b.model_dump(exclude_none=True)
    if "note" in changes:
        changes["note"] = changes["note"].strip()
    return sources.update_mark(project_id, user, source_id, mark_id, changes)


@router.delete("/{source_id}/marks/{mark_id}")
def delete_mark(project_id: str, source_id: str, mark_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "comments")
    sources.delete_mark(project_id, user, source_id, mark_id)
    return {"ok": True}
