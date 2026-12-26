"""BibLaTeX entries from the metadata of Crossref, DataCite and Open Library.

The metadata is untrusted: every value is cleaned to plain text and escaped here. Markup and TeX become Unicode,
because Typst prints commands such as \\emph or $\\alpha$ in a .bib field literally.
"""
from __future__ import annotations

import html
import re
import unicodedata
import xml.etree.ElementTree as ET
from collections.abc import Iterable
from typing import Any

from backend.services import zotero_bib
from backend.services.cite_tex import SUB, SUP, formulas, fraction, script, show

# Attributes need a value: "x<b and c>d" is no tag.
_TAG = re.compile(r"<(/?)((?:jats|mml|xhtml):[\w-]+|i|b|u|em|strong|italic|bold|sub|sup|sc|scp|tt|span|p|br|inline-formula)"
                  r"(?:\s+[\w:.-]+\s*=\s*(?:\"[^\"]*\"|'[^']*'|[^\s<>\"']+))*\s*(/?)>", re.IGNORECASE)
_MATHML = re.compile(r"<(?:mml:)?math\b[^<>]*>.*?</(?:mml:)?math>", re.IGNORECASE | re.DOTALL)
_ESCAPE = {"\\": r"\textbackslash{}", "~": r"\textasciitilde{}", "^": r"\textasciicircum{}", **{c: "\\" + c for c in "{}$%&#_"}}
MAX_CREATORS = 6000  # the longest real lists have about 5,200 authors
MAX_NAMES = 300_000  # characters of all names together, escaped
MAX_ROWS = 200  # any other list
_KEEP_CASE = re.compile(r"\w+")
_FOLD = str.maketrans({"ß": "ss", "ø": "o", "Ø": "O", "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "ð": "d", "þ": "th", "æ": "ae", "Æ": "AE", "œ": "oe", "Œ": "OE", "ı": "i"})
_STOPWORDS = {"a", "an", "the", "on", "of", "and", "for", "in", "to", "der", "die", "das", "ein", "eine", "le", "la", "les", "un", "une", "el", "los", "il"}

_CROSSREF_TYPES = {
    "journal-article": "article", "article-journal": "article", "proceedings-article": "inproceedings", "paper-conference": "inproceedings",
    "book": "book", "monograph": "book", "edited-book": "book", "reference-book": "book", "proceedings": "proceedings",
    "book-chapter": "incollection", "book-section": "incollection", "book-part": "incollection", "reference-entry": "incollection", "chapter": "incollection",
    "dissertation": "thesis", "thesis": "thesis", "report": "report", "report-component": "report", "report-series": "report", "dataset": "dataset",
    "software": "software", "webpage": "online"}
_DATACITE_TYPES = {
    "Dataset": "dataset", "Software": "software", "ComputationalNotebook": "software", "Dissertation": "thesis", "JournalArticle": "article",
    "ConferencePaper": "inproceedings", "ConferenceProceeding": "proceedings", "Report": "report", "Book": "book", "BookChapter": "incollection"}
_DATACITE_BIBTEX = {"article": "article", "phdthesis": "thesis", "mastersthesis": "thesis", "book": "book", "inbook": "incollection",
                    "techreport": "report", "inproceedings": "inproceedings"}


def _mathml(node: ET.Element) -> str:
    kids = [_mathml(k) for k in node]
    tag = node.tag.rsplit("}", 1)[-1]
    if tag in ("annotation", "annotation-xml"):
        return ""
    if tag == "msup" and len(kids) == 2:
        return kids[0] + script(kids[1], SUP, "^")
    if tag == "msub" and len(kids) == 2:
        return kids[0] + script(kids[1], SUB, "_")
    if tag == "msubsup" and len(kids) == 3:
        return kids[0] + script(kids[1], SUB, "_") + script(kids[2], SUP, "^")
    if tag == "mfrac" and len(kids) == 2:
        return fraction(*kids)
    if tag == "msqrt":
        return "√" + "".join(kids)
    return " ".join((node.text or "").split()) + "".join(kids)


def _mathml_text(m: re.Match[str]) -> str:
    raw = re.sub(r"(</?)[A-Za-z]+:", r"\1", m.group(0))  # prefixes may be undeclared in a fragment
    raw = re.sub(r"\sxmlns(?::\w+)?=(\"[^\"]*\"|'[^']*')", "", raw)
    if "<!" not in raw:
        try:
            return _mathml(ET.fromstring(raw))
        except (ET.ParseError, RecursionError):
            pass
    return re.sub(r"<[^<>]*>", "", raw)


def _untag(text: str) -> str:
    low = text.lower()

    def tag(m: re.Match[str]) -> str:
        name = m[2].lower()
        if name in ("p", "br"):
            return " "
        return "" if m[1] or m[3] or f"</{name}" in low else m[0]  # "a<b>c" opens nothing

    return _TAG.sub(tag, text)


def clean(value: Any) -> str:
    """Plain text of a metadata value: tags, entities, MathML and TeX resolved, control characters gone, spaces collapsed."""
    if not isinstance(value, (str, int, float)) or isinstance(value, bool):
        return ""
    s = str(value)[:5000]
    for _ in range(2):  # some publishers deposit their markup escaped twice
        s = _MATHML.sub(_mathml_text, s)
        s = re.sub(r"<sup>([^<>]*)</sup>", lambda m: script(m[1].strip(), SUP, ""), s, flags=re.IGNORECASE)
        s = re.sub(r"<sub>([^<>]*)</sub>", lambda m: script(m[1].strip(), SUB, ""), s, flags=re.IGNORECASE)
        s = html.unescape(_untag(s))
    s = formulas(s)
    if "\\" in s:  # accents and commands outside math, as arXiv titles have them
        s = zotero_bib.decode(s)
    s = "".join(" " if unicodedata.category(c) in ("Cc", "Zl", "Zp") else c for c in show(s)
                if c not in "\u200b\u2060\ufeff\u00ad" and not "\u202a" <= c <= "\u202e" and not "\u2066" <= c <= "\u2069")
    return unicodedata.normalize("NFC", " ".join(s.split()))


def escape(text: str) -> str:
    return "".join(_ESCAPE.get(c, c) for c in text)


def _title(text: str) -> str:
    """Escaped title with acronyms and formulas in braces, so sentence case styles leave DNA and BibTeX alone."""
    letters = [c for c in text if c.isalpha()]
    if sum(c.isupper() for c in letters) * 2 > len(letters):  # set in capitals: nothing to tell apart
        return escape(text)
    out, at = [], 0
    for m in _KEEP_CASE.finditer(text):
        word = m.group(0)
        symbol = "\u0370" <= word[0] <= "\u03ff" and not word[1:2].isalpha()  # a lower-case Λ would be another quantity
        if any(c.isupper() for c in word[1:]) or (word[0].isupper() and (symbol or any(c.isnumeric() for c in word))):
            out += [escape(text[at:m.start()]), "{", escape(word), "}"]
            at = m.end()
    return "".join(out) + escape(text[at:])


def _first(value: Any) -> str:
    """Crossref wraps most values in a list, CSL-JSON does not."""
    if isinstance(value, list):
        return next((c for v in value[:MAX_ROWS] if (c := clean(v))), "")
    return clean(value)


def _dicts(value: Any, limit: int = MAX_ROWS) -> list[dict[str, Any]]:
    return [v for v in value[:limit] if isinstance(v, dict)] if isinstance(value, list) else []


def _date(value: Any) -> str:
    """Checked ISO date (year, month or day precision) from CSL date-parts or an ISO string."""
    if isinstance(value, dict):
        parts = value.get("date-parts")
        first = parts[0] if isinstance(parts, list) and parts else None
        raw = [str(p) for p in first] if isinstance(first, list) else []
    else:
        raw = str(value or "").split("T")[0].split("-")
    nums = []
    for p, (lo, hi) in zip(raw, ((1000, 2999), (1, 12), (1, 31)), strict=False):
        if not re.fullmatch(r"[0-9]{1,4}", p) or not lo <= int(p) <= hi:
            break
        nums.append(int(p))
    return "-".join(f"{n:02d}" for n in nums)


def _creator(role: str, last: str, first: str = "", suffix: str = "", *, literal: bool = False) -> dict[str, Any] | None:
    last, first, suffix = clean(last), clean(first), clean(suffix)
    if not last:
        last, first = first, ""
    if not last:
        return None
    return {"role": role, "literal": literal, "last": last, "first": first, "suffix": suffix,
            "name": " ".join(filter(None, (first, last, suffix)))}


def _people(rows: Any, role: str) -> list[dict[str, Any]]:
    """Crossref and CSL-JSON contributors."""
    out = []
    for p in _dicts(rows, MAX_CREATORS + 1):
        group = p.get("name") or p.get("literal")
        if group and not p.get("family"):
            c = _creator(role, group, literal=True)
        else:
            family = " ".join(x for x in (p.get("non-dropping-particle"), p.get("family")) if isinstance(x, str) and x)
            given = " ".join(x for x in (p.get("given"), p.get("dropping-particle")) if isinstance(x, str) and x)
            if len(family) > 1 and family.isupper() and any(ch.islower() for ch in given):  # HAYASHI, Kazuhiro
                family = family.title()
            c = _creator(role, family, given, p.get("suffix") or "")
        if c:
            out.append(c)
    return out


def _name_part(text: str) -> str:
    """A name as one BibLaTeX token: a comma or the word "and" inside it must not split it."""
    return "{" + escape(text) + "}" if "," in text or re.search(r"\band\b", text, re.IGNORECASE) else escape(text)


def _names(creators: Iterable[dict[str, Any]]) -> str:
    out = []
    for c in creators:
        if c["literal"]:
            out.append("{" + escape(c["last"]) + "}")
        elif not c["first"] and not c["suffix"]:  # one name only: braces keep its words together
            out.append("{" + escape(c["last"]) + "}" if " " in c["last"] else _name_part(c["last"]))
        else:
            out.append(", ".join(_name_part(x) for x in (c["last"], c["suffix"], c["first"]) if x))
    return " and ".join(out)


def _ascii(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", unicodedata.normalize("NFKD", text.translate(_FOLD)).lower())


def cite_key(creators: list[dict[str, Any]], title: str, year: str) -> str:
    """Readable ASCII key such as lecun2015; without a usable author the first telling word of the title."""
    lead = creators[0] if creators else None
    words = lead["last"].split() if lead and lead["literal"] else [lead["last"].replace(" ", "")] if lead else []
    for word in [*words, *title.split()]:
        stem = _ascii(word)
        if stem and stem not in _STOPWORDS and not stem.isdigit():
            return stem[:30] + year
    return "ref" + year


def _build(kind: str, title: str, creators: list[dict[str, Any]], fields: dict[str, str], *, published_doi: str = "") -> dict[str, Any]:
    """fields: plain values, escaped here. doi and url are verbatim fields in BibLaTeX."""
    title = title or ""
    size, kept = 0, 0
    for c in creators[:MAX_CREATORS]:
        size += len(escape(c["last"] + c["first"] + c["suffix"]))
        if size > MAX_NAMES:
            break
        kept += 1
    cut = {c["role"] for c in creators[kept:]}
    creators = creators[:kept]
    year = fields.get("date", "")[:4]
    key = cite_key(creators, title, year)
    values: dict[str, str] = {"title": _title(title)}
    for role in zotero_bib.CREATORS:
        if names := _names(c for c in creators if c["role"] == role):
            values[role] = names + (" and others" if role in cut else "")
    for name, value in fields.items():
        if value:
            values[name] = re.sub(r"[\s{}\\]", "", value) if name == "doi" else escape(value)
    biblatex = f"@{kind}{{{key},\n" + "".join(f"  {name} = {{{value}}},\n" for name, value in values.items()) + "}"
    zotero_bib.parse(biblatex, strict=True)  # a mistake in here must not reach a project file
    return {"key": key, "type": kind, "biblatex": biblatex, "title": title, "year": year, "creators": creators,
            "container": next((fields[f] for f in ("journaltitle", "booktitle", "publisher", "institution") if fields.get(f)), ""),
            "doi": values.get("doi", ""), "eprint": fields.get("eprint", ""), "isbn": fields.get("isbn", ""), "published_doi": published_doi}


def _pages(value: str) -> str:
    ends = re.split(r"\s*[-\u2010-\u2015]+\s*", value)
    if len(ends) != 2 or not all(ends):
        return value  # one page, an article number or a list
    return ends[0] if ends[0] == ends[1] else "--".join(ends)


def _with_subtitle(title: str, subtitle: str) -> str:
    """One title: Typst does not print the subtitle field."""
    if not title or not subtitle or subtitle.lower() in title.lower():
        return title
    return title + (" " if title[-1] in ":?!" else ": ") + subtitle


def _doi_text(value: Any) -> str:
    s = clean(value) if not isinstance(value, str) else " ".join(value[:1000].split())
    return re.sub(r"^https?://(?:dx\.)?doi\.org/", "", s, flags=re.IGNORECASE)


def _related_doi(rows: Any) -> str:
    return next((_doi_text(r.get("id")) for r in _dicts(rows) if str(r.get("id-type", "")).lower() == "doi"), "")


def from_crossref(work: dict[str, Any], isbn: str = "") -> dict[str, Any]:
    """Entry from a Crossref work. CSL-JSON of the other DOI registries has the same field names."""
    source = str(work.get("type") or "")
    preprint = source == "posted-content" or work.get("subtype") == "preprint"
    kind = "misc" if preprint else _CROSSREF_TYPES.get(source, "misc")
    containers = [c for v in (work["container-title"][:MAX_ROWS] if isinstance(work.get("container-title"), list) else [work.get("container-title")]) if (c := clean(v))]
    printed = work.get("published-print") if kind == "article" else None  # volume and pages belong to the printed issue
    date = _date(printed) or _date(work.get("issued")) or _date(work.get("posted"))
    publisher, place = _first(work.get("publisher")), _first(work.get("publisher-location") or work.get("publisher-place"))
    institution = next((clean(i.get("name")) for i in _dicts(work.get("institution"))), "")
    creators = [c for role in zotero_bib.CREATORS for c in _people(work.get(role), role)]
    fields = {"date": date}
    if kind == "article":
        fields["journaltitle"] = containers[0] if containers else ""
    elif kind in ("inproceedings", "incollection"):
        event = work.get("event")
        fields["booktitle"] = containers[-1] if containers else clean(event.get("name")) if isinstance(event, dict) else ""
        fields["series"] = containers[0] if len(containers) > 1 else ""
    elif kind in ("book", "proceedings", "report"):
        fields["series"] = containers[0] if containers else ""
    fields["volume"] = _first(work.get("volume"))
    fields["number"] = _first(work.get("issue"))
    if kind in ("article", "inproceedings", "incollection"):
        # Typst has no place for eid, so an article number goes where Zotero puts it too.
        fields["pages"] = _pages(_first(work.get("page")) or _first(work.get("article-number")))
    fields["edition"] = _first(work.get("edition-number") or work.get("edition"))
    if kind == "thesis":
        fields["type"] = _first(work.get("degree") or work.get("genre"))
    if kind in ("thesis", "report"):
        fields["institution"] = institution or publisher
    elif kind != "article":
        fields["publisher"] = (institution if preprint else "") or publisher
    if kind != "article":
        fields["location"] = place
    if kind in ("book", "proceedings", "incollection", "inproceedings"):
        fields["isbn"] = isbn or re.sub(r"^.*/", "", _first(work.get("ISBN")))
    fields["doi"] = _doi_text(work.get("DOI"))
    relation = work.get("relation")
    published = _related_doi(relation.get("is-preprint-of")) if preprint and isinstance(relation, dict) else ""
    return _build(kind, _with_subtitle(_first(work.get("title")), _first(work.get("subtitle"))), creators, fields, published_doi=published)


def _datacite_people(rows: Any, role: str) -> list[dict[str, Any]]:
    out = []
    for p in _dicts(rows, MAX_CREATORS + 1):
        family, given, name = (clean(p.get(k)) for k in ("familyName", "givenName", "name"))
        if p.get("nameType") == "Organizational" or (not given and " " in (family or name) and "," not in name):
            c = _creator(role, name or family, literal=True)
        elif not family and "," in name:
            family, given = (x.strip() for x in name.split(",", 1))
            c = _creator(role, family, given)
        else:
            c = _creator(role, family or name, given)
        if c:
            out.append(c)
    return out


def from_datacite(work: dict[str, Any], arxiv_id: str = "") -> dict[str, Any]:
    types = work.get("types")
    types = types if isinstance(types, dict) else {}
    held = work.get("container")
    container: dict[str, Any] = held if isinstance(held, dict) else {}
    kind = _DATACITE_TYPES.get(str(types.get("resourceTypeGeneral")), "")
    if not kind and types.get("resourceTypeGeneral") != "Preprint":
        kind = _DATACITE_BIBTEX.get(str(types.get("bibtex")), "")
    if arxiv_id or not kind or kind == "article" and not container.get("title"):
        kind = "misc"
    main = [t for t in _dicts(work.get("titles")) if not t.get("titleType")] or _dicts(work.get("titles"))
    subtitle = next((clean(t.get("title")) for t in _dicts(work.get("titles")) if t.get("titleType") == "Subtitle"), "")
    dates = [(str(d.get("dateType")), str(d.get("dateInformation") or ""), _date(d.get("date"))) for d in _dicts(work.get("dates"))]
    if arxiv_id:  # the version asked for, else the first one: that is the year everybody cites
        version = re.search(r"v\d+$", arxiv_id)
        date = next((d for t, info, d in dates if t == "Submitted" and info == (version.group(0) if version else "v1")), "")
    else:
        date = next((d for t, _, d in dates if t == "Issued"), "")
    held = work.get("publisher")
    publisher = clean(held.get("name") if isinstance(held, dict) else held)
    creators = _datacite_people(work.get("creators"), "author")
    creators += _datacite_people([c for c in _dicts(work.get("contributors"), MAX_CREATORS) if c.get("contributorType") == "Editor"], "editor")
    fields = {"date": date or _date(work.get("publicationYear"))}
    if kind == "article":
        fields["journaltitle"] = clean(container.get("title"))
    elif kind in ("inproceedings", "incollection"):
        fields["booktitle"] = clean(container.get("title"))
    fields["volume"], fields["number"] = clean(container.get("volume")), clean(container.get("issue"))
    fields["pages"] = _pages("-".join(p for k in ("firstPage", "lastPage") if (p := clean(container.get(k)))))
    if kind in ("dataset", "software"):
        fields["version"] = clean(work.get("version"))
    if kind == "thesis":
        fields["type"] = clean(types.get("resourceType"))
    fields["institution" if kind in ("thesis", "report") else "publisher"] = "" if kind == "article" else publisher
    published = ""
    if arxiv_id:
        fields["eprint"], fields["eprinttype"] = arxiv_id, "arxiv"
        subject = next((clean(s.get("subject")) for s in _dicts(work.get("subjects")) if s.get("subjectScheme") == "arXiv"), "")
        if m := re.search(r"\(([\w.-]+)\)$", subject):
            fields["eprintclass"] = m.group(1)
        published = next((_doi_text(r.get("relatedIdentifier")) for r in _dicts(work.get("relatedIdentifiers"))
                          if r.get("relationType") == "IsVersionOf" and r.get("relatedIdentifierType") == "DOI"), "")
    doi = _doi_text(work.get("doi"))
    fields["doi"] = re.sub(r"^10\.48550/arxiv\.", "10.48550/arXiv.", doi)  # as arXiv spells it
    return _build(kind, _with_subtitle(clean(main[0].get("title")) if main else "", subtitle), creators, fields, published_doi=published)


def from_open_library(book: dict[str, Any], isbn: str) -> dict[str, Any]:
    creators = []
    for a in _dicts(book.get("authors"), MAX_CREATORS + 1):
        if name := clean(a.get("name")):
            person = zotero_bib.names(escape(name), "author")  # "Ludwig van Beethoven": the same split as for typed entries
            if person and "lastName" in person[0]:
                creators.append(_creator("author", person[0]["lastName"], person[0]["firstName"]))
    year = re.search(r"\b(1[4-9]|20)\d\d\b", str(book.get("publish_date") or ""))
    publishers, places = _dicts(book.get("publishers")), _dicts(book.get("publish_places"))
    fields = {"date": year.group(0) if year else "", "publisher": clean(publishers[0].get("name")) if publishers else "",
              "location": clean(places[0].get("name")) if places else "", "isbn": isbn}
    return _build("book", _with_subtitle(clean(book.get("title")), clean(book.get("subtitle"))), [c for c in creators if c], fields)


_OPENALEX_TYPES = {"article": "journal-article", "review": "journal-article", "letter": "journal-article", "preprint": "posted-content", "book-chapter": "book-chapter",
                   "book": "book", "dissertation": "dissertation", "report": "report", "dataset": "dataset"}


def from_openalex(work: dict[str, Any]) -> dict[str, Any]:
    """Entry of a paper without a DOI, through the Crossref field names."""
    def part(row: Any, name: str) -> dict[str, Any]:
        value = row.get(name) if isinstance(row, dict) else None
        return value if isinstance(value, dict) else {}

    source, biblio = part(part(work, "primary_location"), "source"), part(work, "biblio")
    kind = _OPENALEX_TYPES.get(str(work.get("type")), "other")
    if kind == "journal-article" and source.get("type") == "conference":
        kind = "proceedings-article"
    people = []
    for row in _dicts(work.get("authorships"), MAX_CREATORS + 1):
        if name := clean(part(row, "author").get("display_name")):
            person = zotero_bib.names(escape(name), "author")  # one string per person: the same split as for typed entries
            people.append({"family": person[0]["lastName"], "given": person[0]["firstName"]} if person and "lastName" in person[0] else {"name": name})
    pages = "-".join(p for k in ("first_page", "last_page") if (p := clean(biblio.get(k))))
    parts = re.findall(r"\d+", str(work.get("publication_date") or work.get("publication_year") or ""))[:3]
    return from_crossref({"type": kind, "title": [work.get("title")], "author": people, "issued": {"date-parts": [[int(x) for x in parts]]},
                          "container-title": [source.get("display_name")] if kind != "posted-content" else [], "publisher": source.get("host_organization_name"),
                          "volume": biblio.get("volume"), "issue": biblio.get("issue"), "page": pages, "DOI": work.get("doi")})
