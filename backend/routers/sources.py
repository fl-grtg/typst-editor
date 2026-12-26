"""PDFs of a project's sources: upload, free download and reading."""
from __future__ import annotations

import asyncio
from urllib.parse import quote

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from backend import deps
from backend.services import cite_lookup, source_fetch, sources

router = APIRouter(prefix="/api/projects/{project_id}/source-pdfs")


class Entry(BaseModel):
    key: str = Field("", max_length=200)
    doi: str = Field("", max_length=300)
    title: str = Field("", max_length=500)


class FetchReq(Entry):
    q: str = Field(min_length=1, max_length=500)  # DOI, arXiv ID or OpenAlex ID, never a URL to download
    source_id: str = Field("", max_length=64)  # the PDF to replace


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
