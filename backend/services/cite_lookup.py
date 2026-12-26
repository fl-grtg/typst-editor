"""Look up one DOI, arXiv ID or ISBN in public catalogues: identifier parsing and the requests.

Only fixed hosts are contacted, and they receive nothing but the identifier (or the search words, see paper_search.py). cite_entry.py turns their answers into BibLaTeX.
"""
from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import re
import time
from collections import OrderedDict
from collections.abc import Coroutine
from functools import partial
from typing import Any
from urllib.parse import quote, unquote, urljoin

import httpx
from fastapi import HTTPException

from backend import config
from backend.services import cite_entry, project_git

log = logging.getLogger("typst.cite")

HOSTS = frozenset({"api.openalex.org", "api.crossref.org", "api.datacite.org", "openlibrary.org", "doi.org",
                   "data.medra.org", "japanlinkcenter.org", "ra.publications.europa.eu"})  # the last three answer doi.org for their own DOIs
OPENALEX = "api.openalex.org"  # paper search, and papers it found that have no DOI
CSL_JSON = "application/vnd.citationstyles.csl+json"
MAX_BYTES = 6_000_000  # papers of large collaborations list thousands of authors
TIMEOUT = 10.0  # per network operation
DEADLINE = 25.0  # one lookup, all requests together
BOOK_SEARCH = 7.0  # Crossref's ISBN search is sometimes slow, and Open Library usually has the book too; waiting for its turn does not count
BOOK_WAIT = 22.0  # both book catalogues together, that wait included: leaves an answer of Open Library time to be used
MAX_REDIRECTS = 3
BUSY_WAIT = 1.0  # before the one retry after HTTP 429
CACHE_SECONDS, MISS_SECONDS, CACHE_MAX = 3600, 300, 256
PARTIAL_SECONDS = 60  # a catalogue failed: the entry stays the same until it is added, then the better one gets another chance
_BOOK_TYPES = ("book", "monograph", "edited-book", "reference-book", "proceedings")

_DOI = re.compile(r"10\.\d{4,9}/[^\s\"<>{}\\^`|]+")
_DOI_SICI = re.compile(r"10\.\d{4,9}/[^\s\"{}\\^`|]+")  # old Wiley DOIs contain < and >
# The stamp on arXiv PDFs may follow: arXiv:1706.03762v7 [cs.CL] 2 Aug 2023
_ARXIV_STAMP = r"(?:\s*\[[a-z][\w.-]{1,20}\])?(?:\s+\d{1,2}\s+[a-z]{3,9}\.?\s+\d{4})?"
_ARXIV_ID = r"(?:\d{4}\.\d{4,5}|[a-z][a-z-]+(?:\.[A-Z]{2})?/\d{7})(?:v\d{1,3})?"
_ARXIV = re.compile(rf"(?:arxiv\s*:\s*|(?:https?://)?(?:[a-z]+\.)?arxiv\.org/(?:abs|pdf|html|format)/|10\.48550/arxiv\.)?({_ARXIV_ID})(?:{_ARXIV_STAMP}|(?:\.pdf)?(?:[?#].*)?/?)", re.IGNORECASE)
_DOI_URL = re.compile(r"^(?:https?://)?(?:dx\.|www\.)?doi\.org/|^doi\s*:\s*", re.IGNORECASE)
_OPENALEX_ID = re.compile(r"(?:https?://(?:api\.)?openalex\.org/(?:works/)?)?(W\d{2,12})", re.IGNORECASE)
_BIORXIV_VERSION = re.compile(r"(10\.(?:1101|64898)/[\d.]*\d)v\d+(?:\..*)?$")
_PAGE_SUFFIX = re.compile(r"/(?:full|pdf|epdf|abstract|html|meta|summary)(?:/.*)?$", re.IGNORECASE)

_cache: OrderedDict[tuple[str, str], tuple[float, dict[str, Any] | None]] = OrderedDict()
_running: dict[tuple[str, str], asyncio.Task[dict[str, Any] | None]] = {}  # one request per identifier, however many wait for it
_crossref_turn = asyncio.Semaphore(1)  # Crossref allows anonymous clients one request at a time


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status, {"code": code, "message": message})


def _not_found() -> HTTPException:
    return _error(404, "not_found", "No entry found for this identifier")


def _unavailable() -> HTTPException:
    return _error(502, "unavailable", "The catalogue cannot be reached - try again shortly")


def _isbn(text: str) -> str | None:
    """Normalized ISBN-13 when the text is a valid ISBN-10 or ISBN-13."""
    s = re.sub(r"^(?:urn:)?isbn(?:-1[03])?\s*:?\s*", "", text.strip(), flags=re.IGNORECASE)
    s = re.sub(r"[\s\u2010-\u2015-]", "", s).upper()
    if re.fullmatch(r"[0-9]{9}[0-9X]", s) and sum((10 - i) * (10 if c == "X" else int(c)) for i, c in enumerate(s)) % 11 == 0:
        s = "978" + s[:9]
        return s + str(-sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(s)) % 10)
    if re.fullmatch(r"97[89][0-9]{10}", s) and sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(s)) % 10 == 0:
        return s
    return None


def identify(raw: str) -> tuple[str, str]:
    """('doi' | 'arxiv' | 'isbn' | 'openalex', normalized identifier) of pasted text, or 400."""
    text = raw.strip().strip("<>").strip()
    if m := _OPENALEX_ID.fullmatch(text):
        return "openalex", m.group(1).upper()
    if m := _ARXIV.fullmatch(unquote(_DOI_URL.sub("", text))):
        return "arxiv", re.sub(r"\.[a-z]{2}(?=/)", "", m.group(1).lower())  # math.GT/0309136 is registered as math/0309136
    if isbn := _isbn(text):
        return "isbn", isbn
    by_resolver = bool(_DOI_URL.match(text))
    is_url = bool(re.match(r"https?://", text, re.IGNORECASE)) or by_resolver
    if is_url:
        text = unquote(re.split(r"[?#]", text, maxsplit=1)[0])
    if m := (_DOI_SICI if by_resolver or text.startswith("10.") else _DOI).search(text):
        doi = m.group(0)
        if is_url and not by_resolver:
            doi = _BIORXIV_VERSION.sub(r"\1", _PAGE_SUFFIX.sub("", doi))
        doi = doi.rstrip(".,;:'")
        while doi.endswith((")", "]")) and doi.count(doi[-1]) > doi.count("(" if doi[-1] == ")" else "["):
            doi = doi[:-1].rstrip(".,;:'")
        if len(doi) <= 300 and not doi.endswith("/"):
            return "doi", doi
    raise _error(400, "invalid", "Enter a DOI, an arXiv ID or an ISBN")


async def _fetch(url: str, accept: str) -> tuple[int, httpx.Headers, bytes]:
    """One GET to an allowed host. The connection goes to the address checked here, so DNS cannot point it into the private network later."""
    parsed = httpx.URL(url)
    if parsed.scheme != "https" or parsed.host not in HOSTS or parsed.port not in (None, 443) or parsed.userinfo:
        raise _error(502, "unsupported", "The registry of this identifier is not supported")
    try:
        address = await asyncio.to_thread(project_git._address, url)
    except HTTPException as exc:
        raise _unavailable() from exc
    if not ipaddress.ip_address(address).is_global:
        raise _unavailable()
    request_headers = {"Host": parsed.host, "User-Agent": "typst-editor", "Accept": accept}
    if parsed.host == OPENALEX and config.load().OPENALEX_API_KEY:
        request_headers["Authorization"] = f"Bearer {config.load().OPENALEX_API_KEY}"  # as a header, so it never ends up in a logged URL
    async with (
        httpx.AsyncClient(timeout=TIMEOUT, follow_redirects=False, trust_env=False) as client,
        client.stream("GET", parsed.copy_with(host=address), headers=request_headers,
                      extensions={"sni_hostname": parsed.host}) as resp,
    ):
        body = bytearray()
        async for chunk in resp.aiter_bytes():
            body += chunk
            if len(body) > MAX_BYTES:
                raise _error(502, "unavailable", "The catalogue sent too much data")
        return resp.status_code, resp.headers, bytes(body)


async def _get_json(url: str, accept: str = "application/json") -> Any:
    """Parsed JSON answer, None for 404. Redirects are followed by hand, each hop inside HOSTS."""
    retried = False
    hops = 0
    while True:
        try:
            status, headers, body = await _fetch(url, accept)
        except (httpx.HTTPError, httpx.InvalidURL) as exc:
            log.warning("citation lookup failed at %s: %s", "".join(url.split("/")[2:3]), type(exc).__name__)
            raise _unavailable() from exc
        if status in (301, 302, 303, 307, 308) and headers.get("location"):
            hops += 1
            if hops > MAX_REDIRECTS:
                raise _unavailable()
            try:
                url = urljoin(url, headers["location"])
            except ValueError as exc:
                raise _unavailable() from exc
            continue
        if status in (404, 410):
            return None
        if status == 429 and not retried:
            retried = True
            await asyncio.sleep(BUSY_WAIT)
            continue
        if status != 200:
            log.warning("citation lookup: HTTP %s from %s", status, httpx.URL(url).host)
            if status == 429 and httpx.URL(url).host == OPENALEX:
                raise _error(503, "budget", "The search service allows no more searches from this server today")
            raise _unavailable()
        try:
            return await asyncio.to_thread(json.loads, body)
        except (ValueError, RecursionError) as exc:
            raise _unavailable() from exc


async def _crossref(path: str, limit: float | None = None) -> dict[str, Any] | None:
    async with _crossref_turn, asyncio.timeout(limit):
        data = await _get_json("https://api.crossref.org/works" + path)
    message = data.get("message") if isinstance(data, dict) else None
    return message if isinstance(message, dict) else None


async def _datacite(doi: str) -> dict[str, Any] | None:
    data = await _get_json("https://api.datacite.org/dois/" + quote(doi, safe=""))
    for step in ("data", "attributes"):
        data = data.get(step) if isinstance(data, dict) else None
    return data if isinstance(data, dict) else None


async def _doi(doi: str) -> dict[str, Any] | None:
    if work := await _crossref("/" + quote(doi, safe="")):
        return await asyncio.to_thread(cite_entry.from_crossref, work)
    if work := await _datacite(doi):
        return await asyncio.to_thread(cite_entry.from_datacite, work)
    # Neither of the two large registries: the resolver knows who else holds it.
    work = await _get_json("https://doi.org/" + quote(doi, safe="/"), CSL_JSON)
    return await asyncio.to_thread(cite_entry.from_crossref, work) if isinstance(work, dict) else None


async def _arxiv(arxiv_id: str) -> dict[str, Any] | None:
    # arXiv registers a DOI for every paper, and DataCite has the names already split into given and family name.
    work = await _datacite("10.48550/arXiv." + re.sub(r"v\d+$", "", arxiv_id))
    return await asyncio.to_thread(cite_entry.from_datacite, work, arxiv_id) if work else None


async def _openalex(work_id: str) -> dict[str, Any] | None:
    work = await _get_json(f"https://{OPENALEX}/works/{work_id}?select=doi,title,type,publication_date,publication_year,authorships,primary_location,biblio")
    if not isinstance(work, dict):
        return None
    if (m := _DOI.search(str(work.get("doi") or ""))) and (entry := await _doi(m.group(0))):
        return entry  # the registry of the DOI knows the paper better
    return await asyncio.to_thread(cite_entry.from_openalex, work)


async def _isbn_book(isbn: str) -> tuple[dict[str, Any] | None, bool]:
    """The entry and whether both catalogues answered."""
    async def crossref() -> dict[str, Any] | None:
        types = ",".join("type:" + t for t in _BOOK_TYPES)
        found = await _crossref(f"?filter=isbn:{isbn},{types}&rows=1", BOOK_SEARCH)
        items = found.get("items") if found else None
        if not isinstance(items, list) or not items or not isinstance(items[0], dict):
            return None
        return await asyncio.to_thread(cite_entry.from_crossref, items[0], isbn)

    async def open_library() -> dict[str, Any] | None:
        data = await _get_json(f"https://openlibrary.org/api/books?bibkeys=ISBN:{isbn}&format=json&jscmd=data")
        book = data.get("ISBN:" + isbn) if isinstance(data, dict) else None
        return await asyncio.to_thread(cite_entry.from_open_library, book, isbn) if isinstance(book, dict) else None

    # Crossref knows editors and DOIs but few trade books; Open Library knows most books but calls everybody an author.
    async def bounded(search: Coroutine[Any, Any, dict[str, Any] | None]) -> dict[str, Any] | None:
        async with asyncio.timeout(BOOK_WAIT):
            return await search

    results = await asyncio.gather(bounded(crossref()), bounded(open_library()), return_exceptions=True)
    failed = next((r for r in results if isinstance(r, BaseException)), None)
    entries = [r for r in results if isinstance(r, dict)]
    if entries:
        return next((e for e in entries if e["creators"]), entries[0]), failed is None
    if failed:  # one catalogue did not answer: "not found" would be a guess
        raise failed
    return None, True


async def _resolve(key: tuple[str, str], ident: str) -> dict[str, Any] | None:
    kind, complete = key[0], True
    try:
        async with asyncio.timeout(DEADLINE):
            if kind == "isbn":
                entry, complete = await _isbn_book(ident)
            else:
                entry = await {"doi": _doi, "arxiv": _arxiv, "openalex": _openalex}[kind](ident)
    except TimeoutError as exc:
        raise _unavailable() from exc
    except ValueError as exc:  # the finished entry did not parse: never hand it out
        log.warning("citation lookup: unusable metadata for a %s", kind)
        raise _error(404, "no_metadata", "The registry's data for this identifier is unusable") from exc
    _cache[key] = (time.monotonic() + (MISS_SECONDS if entry is None else CACHE_SECONDS if complete else PARTIAL_SECONDS), entry)
    _cache.move_to_end(key)
    while len(_cache) > CACHE_MAX:
        _cache.popitem(last=False)
    return entry


def _finished(key: tuple[str, str], task: asyncio.Task[dict[str, Any] | None]) -> None:
    if _running.get(key) is task:
        del _running[key]
    if not task.cancelled():
        task.exception()  # seen, also when nobody waits any more


async def lookup(raw: str) -> dict[str, Any]:
    kind, ident = identify(raw)
    key = (kind, ident.lower())
    hit = _cache.get(key)
    if hit and hit[0] > time.monotonic():
        entry = hit[1]
    else:
        task = _running.get(key)
        if task is None:
            task = _running[key] = asyncio.create_task(_resolve(key, ident))
            task.add_done_callback(partial(_finished, key))
        entry = await asyncio.shield(task)  # a caller that leaves does not take the answer away from the others
    if entry is None:
        raise _not_found()
    if not entry["title"]:
        raise _error(404, "no_metadata", "The registry has no title for this identifier")
    return {"kind": kind, "id": ident, **entry}
