"""Paper search by topic in OpenAlex: works without a key, has abstracts and links to free PDFs, and its data is in the public domain."""
from __future__ import annotations

import asyncio
import re
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

from fastapi import HTTPException

from backend.services import cite_entry, cite_lookup

PAGE_SIZE, MAX_PAGE = 20, 10
MAX_AUTHORS = 8
MAX_ABSTRACT = 5000
CACHE_SECONDS, CACHE_MAX = 3600, 128  # each search counts against a daily allowance
_FIELDS = "id,doi,display_name,publication_year,type,cited_by_count,authorships,primary_location,best_oa_location,abstract_inverted_index"

TYPES = frozenset({"article", "review", "preprint", "book", "book-chapter", "dissertation", "report"})
SORTS = {"": "", "cited": "cited_by_count:desc", "new": "publication_date:desc"}

_cache: OrderedDict[str, tuple[float, dict[str, Any]]] = OrderedDict()


@dataclass(frozen=True)
class Filters:
    year_from: int = 0
    year_to: int = 0
    types: tuple[str, ...] = ()
    author: str = ""
    cited: int = 0  # at least
    language: str = ""  # two letters
    title_only: bool = False
    free_pdf: bool = False
    sort: str = ""


def _words(text: str) -> str:  # commas, colons and bars would be read as filter syntax
    return " ".join(re.sub(r"[^\w\s\"'-]", " ", text).split())


def _query(q: str, f: Filters, page: int) -> dict[str, str | int]:
    words, author = _words(q), _words(f.author)
    if not re.search(r"\w", words + author):
        raise cite_lookup._error(400, "invalid", "Enter at least one search word")
    parts = [
        f"publication_year:{f.year_from or ''}-{f.year_to or ''}" if f.year_from or f.year_to else "",
        "type:" + "|".join(sorted(f.types)) if f.types else "",
        "raw_author_name.search:" + author if author else "",
        f"cited_by_count:>{f.cited - 1}" if f.cited else "",
        "language:" + f.language if f.language else "",
        "title.search:" + words if f.title_only and words else "",
        "is_oa:true,has_pdf_url:true" if f.free_pdf else "",
    ]
    query: dict[str, str | int] = {"per-page": PAGE_SIZE, "page": page, "select": _FIELDS}
    if words and not f.title_only:
        query["search"] = words
    if any(parts):
        query["filter"] = ",".join(p for p in parts if p)
    if order := SORTS[f.sort] or ("" if words else SORTS["cited"]):  # without words there is no relevance
        query["sort"] = order
    return query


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
            "type": str(work.get("type") or ""), "cited": cited if isinstance(cited, int) else 0, "abstract": _abstract(work.get("abstract_inverted_index")),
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
            "year": found["year"], "container": found["container"], "type": "", "cited": 0, "abstract": "", "free_pdf": False}


async def search(q: str, filters: Filters | None = None, page: int = 1) -> dict[str, Any]:
    if known := await _known(q):
        return {"papers": [known], "more": False, "total": 1}
    key = urlencode(_query(q, filters or Filters(), page))
    hit = _cache.get(key)
    if hit and hit[0] > time.monotonic():
        return hit[1]
    try:
        async with asyncio.timeout(cite_lookup.DEADLINE):
            data = await cite_lookup._get_json(f"https://{cite_lookup.OPENALEX}/works?{key}")
    except TimeoutError as exc:
        raise cite_lookup._unavailable() from exc
    rows = _dict(data).get("results")
    if not isinstance(rows, list):
        raise cite_lookup._unavailable()
    total = _dict(_dict(data).get("meta")).get("count")
    papers = await asyncio.to_thread(lambda: [p for row in rows[:PAGE_SIZE] if (p := _paper(_dict(row)))])
    result = {"papers": papers, "more": isinstance(total, int) and total > page * PAGE_SIZE and page < MAX_PAGE, "total": total if isinstance(total, int) else len(papers)}
    _cache[key] = (time.monotonic() + CACHE_SECONDS, result)
    while len(_cache) > CACHE_MAX:
        _cache.popitem(last=False)
    return result
