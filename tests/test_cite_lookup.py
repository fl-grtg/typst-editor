"""Citation lookup by DOI, arXiv ID and ISBN against recorded answers of the catalogues (tests/fixtures/cite)."""
from __future__ import annotations

import asyncio
import json
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
from conftest import register_user
from fastapi import HTTPException

from backend import config
from backend.services import cite_entry, cite_lookup, project_git, zotero_bib

FIXTURES = Path(__file__).parent / "fixtures" / "cite"


def recorded(name: str) -> dict[str, Any]:
    return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


class _Web:
    """Stands in for the network: URL part -> (status, headers, body) or an exception. Unknown URLs answer 404."""

    def __init__(self) -> None:
        self.answers: dict[str, Any] = {}
        self.asked: list[str] = []

    def json(self, part: str, data: Any) -> None:
        self.answers[part] = (200, {}, json.dumps(data).encode())

    async def fetch(self, url: str, accept: str) -> tuple[int, httpx.Headers, bytes]:
        self.asked.append(url)
        answer: Any = next((a for part, a in self.answers.items() if part in url), (404, {}, b""))
        if isinstance(answer, list):
            answer = answer.pop(0)
        if isinstance(answer, Exception):
            raise answer
        status, headers, body = answer
        return status, httpx.Headers(headers), body


@pytest.fixture
def web(monkeypatch):
    fake = _Web()
    monkeypatch.setattr(cite_lookup, "_fetch", fake.fetch)
    monkeypatch.setattr(cite_lookup, "BUSY_WAIT", 0)
    monkeypatch.setattr(cite_lookup, "_crossref_turn", asyncio.Semaphore(1))  # it belongs to the loop that first waited on it
    cite_lookup._cache.clear()
    yield fake
    cite_lookup._cache.clear()


def look(raw: str) -> dict[str, Any]:
    return asyncio.run(cite_lookup.lookup(raw))


def fails(raw: str) -> tuple[int, str]:
    with pytest.raises(HTTPException) as e:
        look(raw)
    return e.value.status_code, e.value.detail["code"]  # type: ignore[index]


def fields(entry: dict[str, Any]) -> dict[str, str]:
    return zotero_bib.parse(entry["biblatex"], strict=True)[0]["fields"]


@pytest.mark.parametrize("raw, want", [
    ("10.1038/nature14539", ("doi", "10.1038/nature14539")),
    (" https://doi.org/10.1038%2Fnature14539?utm=1 ", ("doi", "10.1038/nature14539")),
    ("doi: 10.1038/nature14539.", ("doi", "10.1038/nature14539")),
    ("see (10.1016/S0140-6736(20)30183-5)", ("doi", "10.1016/S0140-6736(20)30183-5")),
    ("10.1002/(SICI)1097-4571(199806)49:8<693::AID-ASI4>3.0.CO;2-O", ("doi", "10.1002/(SICI)1097-4571(199806)49:8<693::AID-ASI4>3.0.CO;2-O")),
    ("https://dl.acm.org/doi/pdf/10.1145/3065386", ("doi", "10.1145/3065386")),
    ("https://onlinelibrary.wiley.com/doi/10.1002/abc.1/full", ("doi", "10.1002/abc.1")),
    ("https://www.biorxiv.org/content/10.1101/2020.03.22.002386v3.full", ("doi", "10.1101/2020.03.22.002386")),
    ("1706.03762", ("arxiv", "1706.03762")),
    ("arXiv:1706.03762v5", ("arxiv", "1706.03762v5")),
    ("https://arxiv.org/pdf/1706.03762v5.pdf", ("arxiv", "1706.03762v5")),
    ("https://doi.org/10.48550/arXiv.1706.03762", ("arxiv", "1706.03762")),
    ("https://arxiv.org/abs/hep-th/9711200", ("arxiv", "hep-th/9711200")),
    ("math.GT/0309136", ("arxiv", "math/0309136")),
    ("https://arxiv.org/abs/math.GT/0309136v2", ("arxiv", "math/0309136v2")),
    ("arXiv:1706.03762v7  [cs.CL]  2 Aug 2023", ("arxiv", "1706.03762v7")),
    ("arXiv:2103.00020v1 [cond-mat.mes-hall] 26 Feb 2021", ("arxiv", "2103.00020v1")),
    ("arXiv:1706.03762 [cs.CL]", ("arxiv", "1706.03762")),
    ("arXiv:hep-th/9711200v3 22 Jan 1998", ("arxiv", "hep-th/9711200v3")),
    ("ISBN 978-0-262-03561-3", ("isbn", "9780262035613")),
    ("0-8044-2957-X", ("isbn", "9780804429573")),
])
def test_identify(raw, want):
    assert cite_lookup.identify(raw) == want


@pytest.mark.parametrize("raw", ["hello world", "9780262035614", "10.1038/", "https://example.org/paper", "12345", "1706.03762 and more"])
def test_identify_rejects(raw):
    with pytest.raises(HTTPException) as e:
        cite_lookup.identify(raw)
    assert e.value.status_code == 400


def test_journal_article(web):
    web.json("api.crossref.org", recorded("crossref-article"))
    e = look("https://doi.org/10.1038/nature14539")
    assert e["biblatex"] == ("@article{lecun2015,\n  title = {Deep learning},\n  author = {LeCun, Yann and Bengio, Yoshua and Hinton, Geoffrey},\n"
                             "  date = {2015-05-28},\n  journaltitle = {Nature},\n  volume = {521},\n  number = {7553},\n  pages = {436--444},\n"
                             "  doi = {10.1038/nature14539},\n}")
    assert (e["key"], e["year"], e["container"], e["published_doi"]) == ("lecun2015", "2015", "Nature", "")
    assert look("10.1038/NATURE14539")["key"] == "lecun2015" and len(web.asked) == 1  # cached, DOIs ignore case


def test_chapter_splits_series_and_book(web):
    web.json("api.crossref.org", recorded("crossref-chapter"))
    f = fields(look("10.1007/978-3-319-24574-4_28"))
    assert f["series"] == "Lecture Notes in Computer Science" and f["booktitle"].startswith("Medical Image Computing")
    assert f["title"] == "U-Net: Convolutional Networks for Biomedical Image Segmentation"


def test_mathml_title_and_collaborations(web):
    web.json("api.crossref.org", recorded("crossref-collaboration"))
    e = look("10.1103/PhysRevLett.114.191803")
    assert e["title"] == "Combined Measurement of the Higgs Boson Mass in pp Collisions at √s=7 and 8 TeV with the ATLAS and CMS Experiments"
    assert fields(e)["author"].endswith("{ATLAS Collaboration} and {CMS Collaboration}")
    assert fields(e)["pages"] == "191803"  # the article number: Typst prints no eid


def test_arxiv_preprint_names_the_journal_version(web):
    web.json("10.48550%2FarXiv.hep-th%2F9711200", recorded("datacite-arxiv"))
    e = look("arXiv:hep-th/9711200")
    f = fields(e)
    assert (e["type"], e["key"], e["published_doi"]) == ("misc", "maldacena1997", "10.1023/a:1026654312961")
    assert (f["eprint"], f["eprinttype"], f["eprintclass"], f["date"]) == ("hep-th/9711200", "arxiv", "hep-th", "1997-11-27")
    assert f["doi"] == "10.48550/arXiv.hep-th/9711200" and f["publisher"] == "arXiv"
    v3 = look("https://arxiv.org/abs/hep-th/9711200v3")
    assert fields(v3)["date"] == "1998-01-22" and v3["eprint"] == "hep-th/9711200v3"


def test_crossref_preprint_names_the_journal_version():
    e = cite_entry.from_crossref({"type": "posted-content", "title": ["T"], "institution": [{"name": "bioRxiv"}], "publisher": "openRxiv", "DOI": "10.1101/1",
                                  "posted": {"date-parts": [[2020, 3, 22]]}, "relation": {"is-preprint-of": [{"id-type": "doi", "id": "10.1038/x"}]}})
    assert e["type"] == "misc" and e["published_doi"] == "10.1038/x"
    assert fields(e) == {"title": "T", "date": "2020-03-22", "publisher": "bioRxiv", "doi": "10.1101/1"}


def test_datacite_software_by_a_group(web):
    web.json("api.datacite.org", recorded("datacite-software"))
    e = look("10.5281/zenodo.3509134")
    assert (e["type"], e["key"]) == ("software", "pandas2026") and fields(e)["author"] == "{The pandas development team}"
    assert e["published_doi"] == ""


def test_other_registries_through_the_resolver(web):
    web.answers["doi.org/10.1400"] = (302, {"location": "https://data.medra.org/10.1400%2F19172"}, b"")
    web.json("data.medra.org", recorded("csl-medra"))
    assert fields(look("10.1400/19172"))["journaltitle"] == "Rivista di psicolinguistica applicata"


def test_isbn_prefers_the_catalogue_that_knows_the_people(web):
    web.json("openlibrary.org", recorded("openlibrary-book"))
    book = look("978-0-262-03561-3")
    assert (book["key"], book["isbn"], fields(book)["publisher"]) == ("goodfellow2017", "9780262035613", "MIT Press")
    web.json("api.crossref.org", recorded("crossref-isbn"))
    f = fields(look("9783319245744"))
    assert "editor" in f and "author" not in f and f["doi"] == "10.1007/978-3-319-24574-4"


def test_isbn_with_one_catalogue_down(web):
    web.answers["api.crossref.org"] = httpx.ReadTimeout("slow")
    assert fails("9780262035613") == (502, "unavailable")  # Open Library has no such book, but Crossref could not say so
    web.json("openlibrary.org", recorded("openlibrary-book"))
    assert look("9780262035613")["key"] == "goodfellow2017"


def _isbn13(n: int) -> str:
    s = f"978{n:09d}"
    return s + str(-sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(s)) % 10)


def _slow_catalogues(web, monkeypatch, crossref: float, library: float = 0) -> None:
    async def fetch(url, accept):
        await asyncio.sleep(crossref if "crossref" in url else library)
        return await web.fetch(url, accept)

    monkeypatch.setattr(cite_lookup, "_fetch", fetch)
    web.json("api.crossref.org", recorded("crossref-isbn"))
    book = next(iter(recorded("openlibrary-book").values()))
    web.answers["openlibrary.org"] = (200, {}, json.dumps({"ISBN:" + _isbn13(n): book for n in range(30)}).encode())


def test_waiting_for_crossref_does_not_use_up_the_isbn_search(web, monkeypatch):
    _slow_catalogues(web, monkeypatch, 0.02)
    monkeypatch.setattr(cite_lookup, "BOOK_SEARCH", 0.25)

    async def many():
        return await asyncio.gather(*(cite_lookup.lookup(_isbn13(n)) for n in range(25)))  # 0.5 s of Crossref, one after the other

    assert {e["doi"] for e in asyncio.run(many())} == {"10.1007/978-3-319-24574-4"}


@pytest.mark.parametrize("limit", ["BOOK_SEARCH", "BOOK_WAIT"])
def test_a_book_without_crossref_is_kept_only_briefly(web, monkeypatch, limit):
    _slow_catalogues(web, monkeypatch, 30)
    monkeypatch.setattr(cite_lookup, limit, 0.05)
    assert look(_isbn13(1))["key"] == "goodfellow2017"
    (until, _), = cite_lookup._cache.values()
    assert until - time.monotonic() <= cite_lookup.PARTIAL_SECONDS
    _slow_catalogues(web, monkeypatch, 0)
    assert look(_isbn13(1))["key"] == "goodfellow2017"  # the same answer when it is added a moment later
    monkeypatch.setattr(cite_lookup.time, "monotonic", lambda: until + 1)
    assert look(_isbn13(1))["doi"] == "10.1007/978-3-319-24574-4"


def test_one_request_for_everybody_who_waits(web, monkeypatch):
    _slow_catalogues(web, monkeypatch, 0.05)
    web.json("api.crossref.org", recorded("crossref-article"))

    async def three():
        first, *others = (asyncio.create_task(cite_lookup.lookup(q)) for q in ("10.1038/nature14539", "10.1038/NATURE14539", "doi:10.1038/nature14539"))
        await asyncio.sleep(0.01)
        first.cancel()  # its browser went away
        assert [e["key"] for e in await asyncio.gather(*others)] == ["lecun2015"] * 2
        assert first.cancelled() or first.done()
        assert not cite_lookup._running

    asyncio.run(three())
    assert len(web.asked) == 1


def test_a_lookup_ends_at_the_deadline(web, monkeypatch):
    _slow_catalogues(web, monkeypatch, 30)
    monkeypatch.setattr(cite_lookup, "DEADLINE", 0.05)
    assert fails("10.1038/nature14539") == (502, "unavailable") and not cite_lookup._cache and not cite_lookup._running


def test_errors(web):
    assert fails("10.1038/doesnotexist") == (404, "not_found")
    asked = len(web.asked)
    assert fails("10.1038/doesnotexist") == (404, "not_found") and len(web.asked) == asked  # a miss is remembered for a while
    web.answers["api.crossref.org/works/10.1000%2Foffline"] = httpx.ConnectError("offline")
    assert fails("10.1000/offline") == (502, "unavailable")
    web.answers["api.crossref.org/works/10.1000%2Fhtml"] = (200, {}, b"<html>")
    assert fails("10.1000/html") == (502, "unavailable")
    web.answers["api.crossref.org/works/10.1000%2Fdeep"] = (200, {}, b"[" * 200_000)
    assert fails("10.1000/deep") == (502, "unavailable")
    web.answers["api.crossref.org/works/10.1000%2Fbadhop"] = (302, {"location": "https://[bad"}, b"")
    assert fails("10.1000/badhop") == (502, "unavailable")
    web.json("api.crossref.org/works/10.1000%2Funtitled", {"message": {"type": "book", "title": []}})
    assert fails("10.1000/untitled") == (404, "no_metadata")
    web.answers["api.crossref.org/works/10.1000%2Fbusy"] = [(429, {}, b""), (200, {}, json.dumps(recorded("crossref-article")).encode())]
    assert look("10.1000/busy")["key"] == "lecun2015"


def test_redirects_stay_on_allowed_hosts(monkeypatch):
    """_fetch refuses before it opens a connection, whatever a redirect says."""
    monkeypatch.setattr(httpx, "AsyncClient", lambda **_k: pytest.fail("must not connect"))
    monkeypatch.setattr(project_git, "_address", lambda _u: "93.184.215.14")
    for url in ("https://evil.example/x", "http://doi.org/x", "https://doi.org:8443/x", "https://doi.org@evil.example/", "https://user@doi.org/", "https://127.0.0.1/"):
        with pytest.raises(HTTPException) as e:
            asyncio.run(cite_lookup._fetch(url, "application/json"))
        assert e.value.detail["code"] == "unsupported", url  # type: ignore[index]
    for address in ("127.0.0.1", "10.0.0.5", "169.254.169.254", "fd00::1"):
        monkeypatch.setattr(project_git, "_address", lambda _u, a=address: a)
        with pytest.raises(HTTPException) as e:
            asyncio.run(cite_lookup._fetch("https://doi.org/x", "application/json"))
        assert e.value.status_code == 502


def test_request_is_pinned_generic_and_capped(monkeypatch):
    seen: list[httpx.Request] = []

    def answer(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        return httpx.Response(200, content=b"x" * 50)

    real = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **k: real(transport=httpx.MockTransport(answer), **k))
    monkeypatch.setattr(project_git, "_address", lambda _u: "93.184.215.14")
    assert asyncio.run(cite_lookup._fetch("https://doi.org/10.1/x", "application/json"))[2] == b"x" * 50
    req = seen[0]
    assert (req.url.host, req.headers["host"], req.extensions["sni_hostname"], req.headers["user-agent"]) == ("93.184.215.14", "doi.org", "doi.org", "typst-editor")
    assert "cookie" not in req.headers and "from" not in req.headers
    monkeypatch.setattr(cite_lookup, "MAX_BYTES", 10)
    with pytest.raises(HTTPException) as e:
        asyncio.run(cite_lookup._fetch("https://doi.org/10.1/x", "application/json"))
    assert e.value.status_code == 502


@pytest.mark.parametrize("raw, want", [
    ("H<sub>2</sub>O and x<sup>10</sup>", "H₂O and x¹⁰"),
    ("<i>E. coli</i> &amp; friends", "E. coli & friends"),
    ("A &amp;amp; B", "A & B"),
    ("p &lt; 0.05 and q > 3", "p < 0.05 and q > 3"),
    (r"The $\mathcal{N}=4$ limit of $\alpha_s$ at $10^{-3}$", "The N=4 limit of α_s at 10⁻³"),
    ("From $5 to $10", "From $5 to $10"),
    (r"Schr\"odinger operators", "Schrödinger operators"),
    ("a\n   b\u202e c\u200b", "a b c"),
    ("<mml:math><mml:msup><mml:mi>x</mml:mi><mml:mn>2</mml:mn></mml:msup></mml:math>-rays", "x²-rays"),
    ("High-energy resummation in $$\\Lambda _c$$ baryon production", "High-energy resummation in Λ_c baryon production"),  # 10.1140/epjc/s10052-021-09448-3
    ("a new baryon state in the $$ {\\Lambda}_{\\mathrm{b}}^0{\\pi}^{+}{\\pi}^{-} $$ mass spectrum", "a new baryon state in the Λ_b⁰π⁺π⁻ mass spectrum"),  # 10.1007/jhep06(2020)136
    (r"$x^{a_{b}}$ at $\sqrt{s_{N}}$ and $x_{ab}$", "x^(a_b) at √(s_N) and x_ab"),
    (r"$\lambda$-Convergence and $\lambda$-Conullity", "λ-Convergence and λ-Conullity"),  # 10.4171/zaa/572
    (r"$\vartheta\varrho\varsigma\varpi\varGamma$ $K^*$ $90^\circ$ $f\circ g$", "ϑϱςϖΓ K* 90° f∘g"),
    (r"$\frac{1}{2}$ or $\frac{a+b}{c}$ of $5 \times 10^{-3}$", "1/2 or (a+b)/c of 5 × 10⁻³"),
    (r"$x^{a+b}$, $p\bar{p}$ at $\sqrt{s}$ and $a \not= b$", "x^(a+b), pp̄ at √s and a ≠ b"),
    (r"$\binom{n}{k}$ by Schr\"odinger", r"$\binom{n}{k}$ by Schrödinger"),  # no plain form: better TeX than "binomnk"
    ("$" + "{" * 200, "$" + "{" * 200),
    ("Effects of x<b and c>d", "Effects of x<b and c>d"),
    ("a<b>c", "a<b>c"),
    ('<span class="x">A</span><br/>b', "A b"),
    (None, ""), (["x"], ""), (True, ""),
])
def test_clean(raw, want):
    assert cite_entry.clean(raw) == want


def test_clean_never_expands_xml_entities():
    assert cite_entry.clean('<math><!DOCTYPE x [<!ENTITY a "secret">]><mi>&a;</mi></math>').count("secret") <= 1  # the declaration itself, never its use


def test_names_and_keys():
    def entry(authors: list[dict[str, str]], title: str = "The Study of Things") -> tuple[str, str]:
        e = cite_entry.from_crossref({"type": "journal-article", "title": [title], "author": authors, "issued": {"date-parts": [[2020]]}})
        return e["key"], fields(e).get("author", "")

    assert entry([{"family": "Müller-Lüdenscheidt", "given": "Jörg"}]) == ("mullerludenscheidt2020", "Müller-Lüdenscheidt, Jörg")
    assert entry([{"family": "van der Berg", "given": "Jan"}]) == ("vanderberg2020", "van der Berg, Jan")
    assert entry([{"family": "King", "given": "Martin Luther", "suffix": "Jr."}]) == ("king2020", "King, Jr., Martin Luther")
    assert entry([{"family": "HAYASHI", "given": "Kazuhiro"}]) == ("hayashi2020", "Hayashi, Kazuhiro")
    assert entry([{"name": "Smith, Jones and Sons"}]) == ("smith2020", "{Smith, Jones and Sons}")
    assert entry([{"family": "Plato"}]) == ("plato2020", "Plato")
    assert entry([{"family": "王", "given": "伟"}]) == ("study2020", "王, 伟")
    assert entry([]) == ("study2020", "")
    assert entry([], "研究")[0] == "ref2020"


def test_huge_author_lists():
    def entry(n: int, name: str = "Doe", **more) -> dict[str, Any]:
        return cite_entry.from_crossref({"type": "journal-article", "title": ["T"], "author": [{"family": name, "given": "J"}] * n, **more})

    assert len(entry(5200)["creators"]) == 5200 and "others" not in entry(5200)["biblatex"]
    many = entry(20_000, editor=[{"family": "Ed"}])
    assert len(many["creators"]) == cite_entry.MAX_CREATORS and fields(many)["author"].endswith(" and Doe, J and others") and "editor" not in fields(many)
    assert len(entry(1000, "x" * 1000)["biblatex"]) < 400_000


def test_big_answers_do_not_stop_the_server(web):
    """A crafted record keeps a worker thread busy, never the event loop."""
    web.json("api.crossref.org", {"message": {"type": "book", "title": ["<b a=" * 900] * 5000, "container-title": ["$a\\" * 900] * 1000, "DOI": "1 " * 500_000,
                                              "author": [{"family": "{\\'" * 1000, "given": "$x^" * 1000}] * 700}})

    async def longest_pause() -> float:
        task, worst = asyncio.create_task(cite_lookup.lookup("10.1000/big")), 0.0
        while not task.done():
            start = time.perf_counter()
            await asyncio.sleep(0.005)
            worst = max(worst, time.perf_counter() - start)
        assert len(task.result()["biblatex"]) < 500_000
        return worst

    assert asyncio.run(longest_pause()) < 1


def test_formula_symbols_keep_their_case():
    e = cite_entry.from_crossref({"type": "journal-article", "title": [r"Decays of $\Lambda_c$ and $\Lambda$ baryons, Λόγος"]})
    assert "  title = {Decays of {Λ\\_c} and {Λ} baryons, Λόγος},\n" in e["biblatex"]


HOSTILE = r"""}, note = {x} } @book{evil, title = {%s # & _ ~ ^ $x$ \input{/etc/passwd} " \ """


def test_hostile_metadata_stays_one_entry():
    e = cite_entry.from_crossref({"type": "journal-article", "title": [HOSTILE], "author": [{"family": HOSTILE, "given": "a, b and c"}, {"name": HOSTILE}],
                                  "container-title": [HOSTILE], "volume": {"a": 1}, "issued": {"date-parts": [[2020, 99, "x"]]}, "DOI": "10.1/a}{b\\c", "page": ["1-2"]})
    parsed = zotero_bib.parse(e["biblatex"], strict=True)
    assert len(parsed) == 1 and set(parsed[0]["fields"]) == {"title", "author", "date", "journaltitle", "pages", "doi"}
    assert parsed[0]["fields"]["date"] == "2020" and parsed[0]["fields"]["doi"] == "10.1/abc"


@pytest.mark.parametrize("build", [cite_entry.from_crossref, cite_entry.from_datacite, lambda w: cite_entry.from_open_library(w, "9780262035613")])
def test_unexpected_shapes_do_not_crash(build):
    keys = ("title", "titles", "author", "authors", "creators", "container-title", "container", "issued", "dates", "types", "publisher", "publishers",
            "relation", "institution", "event", "ISBN", "DOI", "doi", "subjects", "publish_date", "published-print")
    for value in (None, 5, "x", [], {}, [None], [5], ["x"], [[]], [{}], {"date-parts": None}, {"date-parts": [[None]]}, {"date-parts": [5]}):
        build(dict.fromkeys(keys, value))


@pytest.mark.skipif(not shutil.which("typst"), reason="typst CLI missing")
def test_typst_reads_the_entries(tmp_path):
    odd = {"type": "journal-article", "title": [HOSTILE], "author": [{"family": HOSTILE, "given": "a, b and c"}, {"name": HOSTILE}], "issued": {"date-parts": [[2020]]}}
    entries = [cite_entry.from_crossref(recorded(n)["message"]) for n in ("crossref-article", "crossref-chapter", "crossref-collaboration")]
    entries += [cite_entry.from_datacite(recorded("datacite-arxiv")["data"]["attributes"], "hep-th/9711200"), cite_entry.from_crossref(odd),
                cite_entry.from_datacite(recorded("datacite-software")["data"]["attributes"]), cite_entry.from_crossref({"title": "Only a title"}),
                *(cite_entry.from_crossref({"type": t, "title": ["T"]}) for t in cite_entry._CROSSREF_TYPES)]
    bib = "\n\n".join(e["biblatex"].replace("{" + e["key"] + ",", f"{{k{i},", 1) for i, e in enumerate(entries))
    (tmp_path / "a.bib").write_text(bib, encoding="utf-8")
    (tmp_path / "a.typ").write_text('#bibliography("a.bib", full: true, style: "apa")\n' + "".join(f"@k{i} " for i in range(len(entries))), encoding="utf-8")
    done = subprocess.run(["typst", "compile", "a.typ", "a.pdf"], cwd=tmp_path, capture_output=True, text=True, encoding="utf-8")
    assert done.returncode == 0, done.stderr


def test_endpoint_needs_login_and_is_limited(c, web, monkeypatch):
    web.json("api.crossref.org", recorded("crossref-article"))
    assert c.get("/api/cite/lookup", params={"q": "10.1038/nature14539"}).status_code == 401
    register_user(c, "alice")
    r = c.get("/api/cite/lookup", params={"q": "10.1038/nature14539"})
    assert r.status_code == 200 and r.json()["kind"] == "doi" and r.json()["id"] == "10.1038/nature14539"
    assert c.get("/api/cite/lookup", params={"q": "nonsense"}).json()["detail"]["code"] == "invalid"
    assert c.get("/api/cite/lookup", params={"q": "x" * 501}).status_code == 400
    monkeypatch.setenv("RATE_CITE_PER_MIN", "2")
    assert config.load().RATE_CITE_PER_MIN == 2
    assert c.get("/api/cite/lookup", params={"q": "10.1038/nature14539"}).status_code == 429
