"""Paper search, citation lookup by DOI, arXiv ID or ISBN, and adding the result to a project .bib that is not the open tab."""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field

from backend import deps
from backend.services import cite_lookup, cite_project, paper_search
from backend.services import zotero as zotero_svc

router = APIRouter()


class CiteReq(BaseModel):
    q: str = Field(min_length=1, max_length=500)
    bib_path: str = Field(min_length=1, max_length=240)


@router.get("/api/cite/lookup")
async def lookup(req: Request, q: str = Query(min_length=1, max_length=500), user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "cite", user)
    return await cite_lookup.lookup(q)


@router.get("/api/papers/search")
async def search(req: Request, q: str = Query(min_length=1, max_length=300), since: int = Query(0, ge=0, le=2200), free: bool = False,
                 page: int = Query(1, ge=1, le=paper_search.MAX_PAGE), user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "cite", user)
    return await paper_search.search(q, since, free, page)


@router.post("/api/projects/{project_id}/cite")
async def cite(project_id: str, b: CiteReq, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "cite", user)
    await asyncio.to_thread(zotero_svc._require_project_edit, project_id, user)
    return await cite_project.cite(project_id, user, b.q, b.bib_path)
