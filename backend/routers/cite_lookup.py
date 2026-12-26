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
async def search(req: Request, q: str = Query("", max_length=300), year_from: int = Query(0, ge=0, le=2200), year_to: int = Query(0, ge=0, le=2200),
                 type: str = Query("", max_length=100), author: str = Query("", max_length=100), cited: int = Query(0, ge=0, le=10**7),
                 language: str = Query("", pattern="^([a-z]{2})?$"), title: bool = False, free: bool = False, sort: str = Query("", pattern="^(cited|new)?$"),
                 page: int = Query(1, ge=1, le=paper_search.MAX_PAGE), user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "papers", user)  # it searches while one types
    kinds = tuple(t for t in type.split(",") if t in paper_search.TYPES)
    return await paper_search.search(q, paper_search.Filters(year_from, year_to, kinds, author, cited, language, title, free, sort), page)


@router.post("/api/projects/{project_id}/cite")
async def cite(project_id: str, b: CiteReq, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "cite", user)
    await asyncio.to_thread(zotero_svc._require_project_edit, project_id, user)
    return await cite_project.cite(project_id, user, b.q, b.bib_path)
