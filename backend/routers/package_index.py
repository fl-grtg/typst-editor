"""Finding Typst Universe packages from the editor."""
from __future__ import annotations

import gzip

from fastapi import APIRouter, Depends, Request, Response

from backend import deps
from backend.services import package_index

router = APIRouter()


@router.get("/api/packages")
async def package_list(req: Request, user: str = Depends(deps.me)) -> Response:
    """Every package once, with its versions (see package_index.compact)."""
    deps.limited(req, "packages")
    body = await package_index.package_list()
    if "gzip" not in req.headers.get("accept-encoding", ""):
        return Response(gzip.decompress(body), media_type="application/json")
    return Response(body, media_type="application/json", headers={"Content-Encoding": "gzip", "Vary": "Accept-Encoding"})
