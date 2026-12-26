"""Paper search by topic in OpenAlex: works without a key, has abstracts and links to free PDFs, and its data is in the public domain."""
from __future__ import annotations

import asyncio
import re
import time
from collections import OrderedDict
from typing import Any
from urllib.parse import urlencode

from fastapi import HTTPException

from backend.services import cite_entry, cite_lookup

PAGE_SIZE, MAX_PAGE = 20, 10
MAX_AUTHORS = 8
MAX_ABSTRACT = 5000
CACHE_SECONDS, CACHE_MAX = 3600, 128  # each search counts against a daily allowance
_FIELDS = "id,doi,display_name,publication_year,cited_by_count,authorships,primary_location,best_oa_location,abstract_inverted_index"

_cache: OrderedDict[tuple[str, int, bool, int], tuple[float, dict[str, Any]]] = OrderedDict()


def _dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _abstract(index: Any) -> str:
    """OpenAlex stores abstracts as word -> positions."""
    words = [(at, word) for word, places in _dict(index).items() if isinstance(places, list) for at in places if isinstance(at, int)]
    text = cite_entry.clean(" ".join(word for _, word in sorted(words))[:MAX_ABSTRACT])
    return re.sub(r"^abstract[:.\s]+", "", text, flags=re.IGNORECASE)


def _paper(work: dict[str, Any]) -> dict[str, Any] | None:
    ident = re.fullmatch(r"https://openalex\.org/(W\d+)", str(work.get("id")))
    title = cite_entry.clean(work.get("display_name"))
    if not ident or not title:
        return None
    people = work.get("authorships") if isinstance(work.get("authorships"), list) else []
    names = [name for row in (people or [])[:MAX_AUTHORS + 1] if (name := cite_entry.clean(_dict(_dict(row).get("author")).get("display_name")))]
    doi = re.sub(r"^https?://doi\.org/", "", str(work.get("doi") or ""), flags=re.IGNORECASE)
    year, cited = work.get("publication_year"), work.get("cited_by_count")
    return {"id": doi or ident[1], "doi": doi, "title": title, "authors": names[:MAX_AUTHORS], "more_authors": len(names) > MAX_AUTHORS,
            "year": str(year) if isinstance(year, int) else "", "container": cite_entry.clean(_dict(_dict(work.get("primary_location")).get("source")).get("display_name")),
            "cited": cited if isinstance(cited, int) else 0, "abstract": _abstract(work.get("abstract_inverted_index")),
            "free_pdf": bool(_dict(work.get("best_oa_location")).get("pdf_url"))}


async def _known(q: str) -> dict[str, Any] | None:
    """The one paper or book of a DOI, arXiv ID or ISBN, from the registry; None when the text is a topic."""
    try:
        cite_lookup.identify(q)
    except HTTPException:
        return None
    found = await cite_lookup.lookup(q)
    names = [c["name"] for c in found["creators"]]
    return {"id": found["doi"] or q.strip(), "doi": found["doi"], "title": found["title"], "authors": names[:MAX_AUTHORS], "more_authors": len(names) > MAX_AUTHORS,
            "year": found["year"], "container": found["container"], "cited": 0, "abstract": "", "free_pdf": False}


async def search(q: str, since: int = 0, free_pdf: bool = False, page: int = 1) -> dict[str, Any]:
    if known := await _known(q):
        return {"papers": [known], "more": False}
    words = " ".join(re.sub(r"[^\w\s\"'-]", " ", q).split())  # commas and colons would be read as filter syntax
    if not re.search(r"\w", words):
        raise cite_lookup._error(400, "invalid", "Enter at least one search word")
    key = (words.lower(), since, free_pdf, page)
    hit = _cache.get(key)
    if hit and hit[0] > time.monotonic():
        return hit[1]
    filters = ([f"from_publication_date:{since}-01-01"] if since else []) + (["is_oa:true", "has_pdf_url:true"] if free_pdf else [])
    query = {"search": words, "per-page": PAGE_SIZE, "page": page, "select": _FIELDS} | ({"filter": ",".join(filters)} if filters else {})
    try:
        async with asyncio.timeout(cite_lookup.DEADLINE):
            data = await cite_lookup._get_json(f"https://{cite_lookup.OPENALEX}/works?{urlencode(query)}")
    except TimeoutError as exc:
        raise cite_lookup._unavailable() from exc
    rows = _dict(data).get("results")
    if not isinstance(rows, list):
        raise cite_lookup._unavailable()
    total = _dict(_dict(data).get("meta")).get("count")
    papers = await asyncio.to_thread(lambda: [p for row in rows[:PAGE_SIZE] if (p := _paper(_dict(row)))])
    result = {"papers": papers, "more": isinstance(total, int) and total > page * PAGE_SIZE and page < MAX_PAGE}
    _cache[key] = (time.monotonic() + CACHE_SECONDS, result)
    while len(_cache) > CACHE_MAX:
        _cache.popitem(last=False)
    return result
