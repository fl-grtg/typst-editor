"""The e2e server with recorded catalogue answers instead of the network: python e2e/cite_server.py PORT [stress]."""
import json
import re
import sys
from pathlib import Path

import httpx
import server
import uvicorn

from backend.services import cite_lookup, source_fetch

ARTICLE = json.loads((Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "cite" / "crossref-article.json").read_text(encoding="utf-8"))

PAPER = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "sources" / "paper.pdf"


def _paper(ident: str, doi: str, title: str, authors: list[str], year: int, cited: int, journal: str, abstract: str, pdf: str = "") -> dict:
    return {"id": f"https://openalex.org/{ident}", "doi": f"https://doi.org/{doi}" if doi else None, "display_name": title, "title": title, "type": "article",
            "publication_year": year, "publication_date": f"{year}-03-01", "cited_by_count": cited, "authorships": [{"author": {"display_name": a}} for a in authors],
            "primary_location": {"source": {"display_name": journal, "type": "journal"}}, "biblio": {}, "best_oa_location": {"is_oa": True, "pdf_url": pdf} if pdf else None,
            "locations": [{"is_oa": True, "pdf_url": pdf}] if pdf else [], "abstract_inverted_index": {word: [i] for i, word in enumerate(dict.fromkeys(abstract.split()))}}


PAPERS = [
    _paper("W100", "", "Rain gardens in dense cities", ["Ada Example", "Bo Sample"], 2021, 1280, "Journal of Urban Water",
           "We measured how small planted basins hold back heavy rain over three summers.", "https://papers.example/rain.pdf"),
    _paper("W200", "10.1038/nature14539", "Deep learning", ["Yann LeCun", "Yoshua Bengio", "Geoffrey Hinton"], 2015, 71204, "Nature", "Representation learning with many layers."),
    _paper("W300", "", "Street trees and summer heat", ["Cy Placeholder"], 2018, 342, "City Climate", "Shade lowers the surface temperature of paved streets."),
]


async def fetch(url: str, accept: str) -> tuple[int, httpx.Headers, bytes]:
    if "api.openalex.org/works?" in url:
        years = re.search(r"publication_year%3A(\d*)-(\d*)", url)
        first, last = (int(years[1] or 0), int(years[2] or 9999)) if years else (0, 9999)
        found = [p for p in PAPERS if first <= p["publication_year"] <= last and ("has_pdf_url" not in url or p["best_oa_location"])]
        return 200, httpx.Headers(), json.dumps({"meta": {"count": len(found)}, "results": found}).encode()
    if "api.openalex.org/works/" in url:
        paper = next((p for p in PAPERS if p["id"].rsplit("/", 1)[1] + "?" in url or p["doi"] and "10.1038%2Fnature14539" in url), None)
        return (200 if paper else 404), httpx.Headers(), json.dumps(paper).encode()
    known = "10.1038%2Fnature14539" in url
    return (200 if known else 404), httpx.Headers(), json.dumps(ARTICLE).encode() if known else b""


async def get_pdf(url: str, dest: Path, limit: int) -> str:
    if url != "https://papers.example/rain.pdf":
        raise source_fetch.Unusable("HTTP 404")
    dest.write_bytes(PAPER.read_bytes())
    return ""


cite_lookup._fetch = fetch
source_fetch._get = get_pdf

if __name__ == "__main__":
    uvicorn.run(server.app, host="127.0.0.1", port=int(sys.argv[1]), timeout_keep_alive=3600)
