"""The e2e server with recorded catalogue answers instead of the network: python e2e/cite_server.py PORT [stress]."""
import json
import sys
from pathlib import Path

import httpx
import server
import uvicorn

from backend.services import cite_lookup

ARTICLE = json.loads((Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "cite" / "crossref-article.json").read_text(encoding="utf-8"))


async def fetch(url: str, accept: str) -> tuple[int, httpx.Headers, bytes]:
    known = "10.1038%2Fnature14539" in url
    return (200 if known else 404), httpx.Headers(), json.dumps(ARTICLE).encode() if known else b""


cite_lookup._fetch = fetch

if __name__ == "__main__":
    uvicorn.run(server.app, host="127.0.0.1", port=int(sys.argv[1]), timeout_keep_alive=3600)
