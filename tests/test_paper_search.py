"""Paper search in OpenAlex and adding a paper it found without a DOI, against recorded-style answers."""
from __future__ import annotations

import asyncio
import json
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from conftest import register_user
from fastapi import HTTPException

from backend import config
from backend.services import cite_lookup, paper_search, project_git

WORK = {
    "id": "https://openalex.org/W2626778328", "doi": "https://doi.org/10.1000/ab", "display_name": "Soil <i>moisture</i> &amp; drought", "publication_year": 2021, "type": "article",
    "cited_by_count": 95, "authorships": [{"author": {"display_name": "Ada Example"}}, {"author": None}, {"author": {"display_name": "Bo Sample"}}],
    "primary_location": {"source": {"display_name": "Journal of Rain"}}, "best_oa_location": {"pdf_url": "https://example.org/a.pdf"},
    "abstract_inverted_index": {"Abstract": [0], "dry": [2, 4], "Soils": [1], "and": [3]},
}


@pytest.fixture
def web(monkeypatch):
    asked: list[str] = []
    answers: dict[str, Any] = {}

    async def fetch(url: str, accept: str) -> tuple[int, httpx.Headers, bytes]:
        asked.append(url)
        status, data = next((a for part, a in answers.items() if part in url), (404, None))
        return status, httpx.Headers(), json.dumps(data).encode()

    monkeypatch.setattr(cite_lookup, "_fetch", fetch)
    monkeypatch.setattr(cite_lookup, "BUSY_WAIT", 0)
    monkeypatch.setattr(cite_lookup, "_crossref_turn", asyncio.Semaphore(1))
    paper_search._cache.clear()
    cite_lookup._cache.clear()
    yield answers, asked
    paper_search._cache.clear()
    cite_lookup._cache.clear()


def test_search_returns_plain_text_and_sends_only_words_and_filters(c, web):
    answers, asked = web
    broken = [{"id": "https://evil.example/W1", "display_name": "No"}, {"id": "https://openalex.org/W5"}, "text"]
    answers["/works?"] = (200, {"meta": {"count": 41}, "results": [WORK, *broken]})
    register_user(c, "searcher1")
    r = c.get("/api/papers/search", params={"q": "soil, drought: filter", "year_from": 2018, "free": "true", "page": 2})
    assert r.status_code == 200, r.text
    assert r.json() == {"more": True, "total": 41, "papers": [{
        "id": "10.1000/ab", "doi": "10.1000/ab", "title": "Soil moisture & drought", "authors": ["Ada Example", "Bo Sample"], "more_authors": False, "year": "2021",
        "container": "Journal of Rain", "type": "article", "cited": 95, "abstract": "Soils dry and dry", "free_pdf": True}]}
    sent = urlsplit(asked[0])
    query = {k: v[0] for k, v in parse_qs(sent.query).items()}
    assert sent.hostname == "api.openalex.org"
    assert query.pop("select")
    assert query == {"search": "soil drought filter", "per-page": "20", "page": "2", "filter": "publication_year:2018-,is_oa:true,has_pdf_url:true"}
    c.get("/api/papers/search", params={"q": "soil drought  filter", "year_from": 2018, "free": "true", "page": 2})
    assert len(asked) == 1  # the same search again comes from the cache


def test_exact_filters(c, web):
    web[0]["/works?"] = (200, {"meta": {"count": 0}, "results": []})
    register_user(c, "searcher3")
    params = {"q": "soil", "year_to": 2020, "type": "review,article,x:1", "author": "Ex, Ada|Bo", "cited": 10, "language": "de", "title": "true", "sort": "new"}
    assert c.get("/api/papers/search", params=params).status_code == 200
    assert c.get("/api/papers/search", params={"author": "Ada"}).status_code == 200  # an author alone is enough
    assert c.get("/api/papers/search", params={"q": "soil", "language": "de,x"}).status_code == 400
    first, second = ({k: v[0] for k, v in parse_qs(urlsplit(url).query).items()} for url in web[1])
    assert first["filter"] == "publication_year:-2020,type:article|review,raw_author_name.search:Ex Ada Bo,cited_by_count:>9,language:de,title.search:soil"
    assert "search" not in first and first["sort"] == "publication_date:desc"
    assert (second["filter"], second["sort"]) == ("raw_author_name.search:Ada", "cited_by_count:desc")


def test_a_doi_finds_its_one_paper_in_the_registry(web):
    answers, asked = web
    answers["api.crossref.org/works/10.1000%2Fab"] = (200, {"message": {"type": "journal-article", "title": ["Better"], "DOI": "10.1000/ab", "author": [{"given": "Ada", "family": "Example"}]}})
    found = asyncio.run(paper_search.search("https://doi.org/10.1000/ab"))
    assert [(p["id"], p["title"], p["authors"], p["free_pdf"]) for p in found["papers"]] == [("10.1000/ab", "Better", ["Ada Example"], False)] and not found["more"]
    assert not any("openalex" in url for url in asked)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(paper_search.search("10.1000/unknown"))
    assert exc.value.status_code == 404


def test_search_needs_a_user_and_words(c, web):
    assert c.get("/api/papers/search", params={"q": "soil"}).status_code == 401
    register_user(c, "searcher2")
    r = c.get("/api/papers/search", params={"q": "?!"})
    assert (r.status_code, r.json()["detail"]["code"], web[1]) == (400, "invalid", [])


def test_spent_daily_allowance_has_its_own_message(web):
    web[0]["/works?"] = (429, {})
    with pytest.raises(HTTPException) as exc:
        asyncio.run(paper_search.search("soil"))
    assert (exc.value.status_code, exc.value.detail["code"]) == (503, "budget")


def test_paper_without_doi_becomes_an_entry(web):
    answers, asked = web
    answers["/works/W77?"] = (200, {
        "doi": None, "title": "Deep Rain", "type": "article", "publication_date": "2019-06-02", "publication_year": 2019, "authorships": [{"author": {"display_name": "Ada von Example"}}],
        "primary_location": {"source": {"display_name": "Rain Conf", "type": "conference", "host_organization_name": "Rain Society"}}, "biblio": {"first_page": "3", "last_page": "9"}})
    found = asyncio.run(cite_lookup.lookup("https://openalex.org/w77"))
    assert (found["kind"], found["id"], found["key"], found["type"], found["container"]) == ("openalex", "W77", "vonexample2019", "inproceedings", "Rain Conf")
    assert "author = {von Example, Ada}" in found["biblatex"] and "pages = {3--9}" in found["biblatex"] and "date = {2019-06-02}" in found["biblatex"]
    assert len(asked) == 1


def test_paper_with_doi_uses_its_registry(web):
    answers, _ = web
    answers["/works/W78?"] = (200, {"doi": "https://doi.org/10.1000/ab", "title": "Worse"})
    answers["api.crossref.org/works/10.1000%2Fab"] = (200, {"message": {"type": "journal-article", "title": ["Better"], "DOI": "10.1000/ab"}})
    assert asyncio.run(cite_lookup.lookup("W78"))["title"] == "Better"


def test_key_goes_only_to_openalex_as_a_header(monkeypatch):
    sent = []

    class Client(httpx.AsyncClient):
        def __init__(self, **_: Any) -> None:
            super().__init__(transport=httpx.MockTransport(lambda r: sent.append(r) or httpx.Response(200, json={})))

    monkeypatch.setattr(cite_lookup.httpx, "AsyncClient", Client)
    monkeypatch.setattr(project_git, "_address", lambda url: "93.184.216.34")
    monkeypatch.setenv("OPENALEX_API_KEY", "secret-key")
    assert config.load().OPENALEX_API_KEY == "secret-key"
    for url in ("https://api.openalex.org/works?search=a", "https://api.crossref.org/works/10.1/a"):
        asyncio.run(cite_lookup._fetch(url, "application/json"))
    assert [r.headers.get("authorization") for r in sent] == ["Bearer secret-key", None]
    assert all("secret-key" not in str(r.url) for r in sent)
