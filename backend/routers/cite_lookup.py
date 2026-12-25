"""Citation lookup by DOI, arXiv ID or ISBN. It writes nothing: the editor adds the entry like any other edit."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request

from backend import deps
from backend.services import cite_lookup

router = APIRouter()


@router.get("/api/cite/lookup")
async def lookup(req: Request, q: str = Query(min_length=1, max_length=500), user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "cite", user)
    return await cite_lookup.lookup(q)
