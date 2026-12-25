"""Add a looked-up reference to a project .bib, unless the project already has the work."""
from __future__ import annotations

import re
from itertools import count
from string import ascii_lowercase
from typing import Any

import yaml

from backend.services import bib_append, cite_lookup, zotero, zotero_bib

_BOOK = re.compile(r"(?:mv)?(?:book|collection|proceedings|reference|manual)")


def _arxiv(fields: dict[str, str]) -> str:
    """arXiv ID without version and subject class, from the DOI arXiv registers for every paper or the eprint field."""
    kind = fields.get("eprinttype") or fields.get("archiveprefix") or ""
    m = re.fullmatch(r"10\.48550/arxiv\.(.+)", zotero._norm_doi(fields.get("doi", "")))
    ident = m.group(1) if m else fields.get("eprint", "") if not kind or "arxiv" in kind.lower() else ""
    ident = re.sub(r"^arxiv:|v\d+$", "", ident.strip().lower())
    return re.sub(r"\.[a-z]{2}(?=/)", "", ident)


def _isbns(value: str) -> set[str]:
    """Without the check digit, so ISBN-10 and ISBN-13 of one book match."""
    found = (x.replace("-", "").upper() for x in re.split(r"[,;\s]+", value))
    return {x[:12] if len(x) == 13 else "978" + x[:9] for x in found if re.fullmatch(r"97[89][0-9]{10}|[0-9]{9}[0-9X]", x)}


def same_work(entry: dict[str, Any], found: dict[str, Any]) -> bool:
    """As citeSameEntry in web/js/features/cite-lookup.js, which decides what the user sees before adding."""
    if zotero.same_entry(entry, found):
        return True
    mine, theirs = zotero_bib.plain(entry), zotero_bib.plain(found)
    if (paper := _arxiv(mine)) and paper == _arxiv(theirs):
        return True
    if found["type"] not in ("book", "collection", "proceedings") or not _BOOK.fullmatch(entry["type"]):
        return False  # a chapter carries the ISBN of its book
    return bool(_isbns(mine.get("isbn", "")) & _isbns(theirs.get("isbn", "")))


def _yaml_keys(text: str) -> set[str]:
    try:
        data = yaml.load(text, Loader=yaml.BaseLoader)
        return {str(k).lower() for k in data} if isinstance(data, dict) else set()
    except (yaml.YAMLError, RecursionError, ValueError, TypeError):
        return {m[2].lower() for m in re.finditer(r"""^(['"]?)([^\s:#'"]+)\1\s*:""", text, re.MULTILINE)}


def free_key(base: str, taken: set[str]) -> str:
    """lecun2015, then lecun2015a, lecun2015b, ... as citeFreeKey in the browser."""
    names = [base, *(base + c for c in ascii_lowercase)]
    return next((k for k in names if k.lower() not in taken), "") or next(k for n in count(2) if (k := f"{base}-{n}").lower() not in taken)


async def cite(project_id: str, user: str, q: str, path: str) -> dict[str, Any]:
    target = bib_append.bib_path(path)
    found = await cite_lookup.lookup(q)
    parsed = zotero_bib.parse(found["biblatex"])[0]

    def pick(files: dict[str, bytes]) -> tuple[str, str, str | None]:
        taken: set[str] = set()
        for name, raw in sorted(files.items(), key=lambda f: f[0] != target):  # an entry in the chosen file wins
            text = raw.decode("utf-8", errors="replace")
            if not name.lower().endswith(".bib"):
                taken |= _yaml_keys(text)
                continue
            for entry in zotero_bib.parse(text):
                if entry["key"]:
                    if same_work(entry, parsed):
                        return entry["key"], name, None
                    taken.add(entry["key"].lower())
        key = free_key(found["key"], taken)
        return key, target, found["biblatex"].replace("{" + found["key"] + ",", "{" + key + ",", 1)

    return await bib_append.add_entry(project_id, user, target, pick)
