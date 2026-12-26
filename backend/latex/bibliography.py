"""Sources as a .bib file that Typst accepts: only cited entries, no duplicates, or rebuilt from a .bbl file.

A formula in a title would run as Typst code, so no "$" gets through."""
from __future__ import annotations

import re
from collections.abc import Iterable

from backend.latex.scan import Reader, TooComplex
from backend.services import cite_tex, zotero_bib

FIELDS = set("author editor translator title subtitle booktitle journal journaltitle year date volume number issue pages publisher address location institution school organization series edition "
             "chapter doi url eprint eprinttype archiveprefix isbn issn note howpublished type month version".split())
TYPES = set("article book booklet inbook incollection inproceedings conference manual mastersthesis phdthesis thesis misc proceedings techreport report unpublished online software dataset "
            "collection patent mvbook electronic www periodical reference inreference".split())
MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split()
DATE_RE = re.compile(r"(?<!\d)(?:1[4-9]|20)\d\d(?!\d)(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?(?![\d-]))?")
ENTRIES_MAX = 5000
Entry = tuple[str, dict[str, str]]  # type and fields


def _balanced(text: str) -> bool:
    depth = 0
    for m in re.finditer(r"\\.|[{}]", text):
        depth += {"{": 1, "}": -1}.get(m[0], 0)
        if depth < 0:
            return False
    return not depth


def _value(name: str, value: str) -> str:
    value = re.sub(r"\s+", " ", value).strip()
    if name in ("doi", "url", "eprint"):
        return re.sub(r"[\\{}\s$]", "", value)
    value = cite_tex.show(cite_tex.formulas(value))
    value = re.sub(r"\\(?:emph|textit|textbf|textsc|textrm|texttt|text|mathrm|mbox|uppercase|natexlab|bibinfo\s*\{\w+\}|bibnamefont|bibfnamefont|enquote|em|it|bf|sc|rm|tt|url|newblock|relax|protect|ensuremath)(?![A-Za-z])\s*",
                   "", value)
    value = re.sub(r"\\href\s*\{[^{}]*\}", "", value).replace("$", "").replace("~", " ")
    if not _balanced(value):
        value = value.replace("{", "").replace("}", "")
    return value.rstrip("\\").strip()


def _write(key: str, entry: Entry) -> str:
    kind, given = entry
    fields: dict[str, str] = {}
    for name, value in given.items():
        if name not in FIELDS or not (value := _value(name, value)):
            continue
        if name in ("year", "date"):
            m = DATE_RE.search(value)
            if not m:
                fields.setdefault("note", value)  # "in press"
                continue
            value = m[0] if name == "date" else m[0][:4]
        elif name == "month":
            if value[:3].lower() not in MONTHS:
                continue
            value = str(MONTHS.index(value[:3].lower()) + 1)
        elif name == "pages" and not re.fullmatch(r"[\w.:]+(?:\s*[-\u2013\u2014]+\s*[\w.:]+)?", value):
            name = "note" if "note" not in fields else ""
        if name:
            fields[name] = value
    if "date" in fields:
        fields.pop("year", None)
        fields.pop("month", None)
    if kind not in ("article", "book") and "howpublished" in fields:  # Typst shows no "howpublished"
        fields.setdefault("publisher", fields.pop("howpublished"))
    if "title" not in fields:
        fields["title"] = fields.get("booktitle") or fields.get("note") or key
    return f"@{kind if kind in TYPES else 'misc'}{{{key},\n" + ",\n".join(f"  {k} = {{{v}}}" for k, v in fields.items()) + "\n}\n"


def _from_bib(texts: Iterable[str]) -> dict[str, Entry]:
    out: dict[str, Entry] = {}
    strings = {m: m for m in MONTHS}
    for text in texts:
        try:
            entries = zotero_bib.parse(text, strings=strings)
        except ValueError as e:
            raise TooComplex from e
        for entry in entries[:ENTRIES_MAX]:
            out.setdefault(entry["key"], (entry["type"].lower(), {k.lower(): v for k, v in entry["fields"].items()}))
    for _, fields in out.values():
        parent = out.get(fields.get("crossref", "").strip())
        if parent and parent[1] is not fields:
            for name, value in parent[1].items():
                fields.setdefault("booktitle" if name == "title" else name, value)
    return out


# .bbl: what BibTeX or Biber wrote ---------------------------------------------------------------

def _plain(tex: str) -> str:
    tex = re.sub(r"\\(?:bibinfo|bibfield|Eprint|eprint|href|href@noop)\s*\{[^{}]*\}", "", tex)
    tex = re.sub(r"\\(?:bibitem\w*|BibitemOpen|BibitemShut)\s*(?:\{NoStop\})?|\\(?:bibAnnoteFile|penalty)\s*\{?\w*\}?", " ", tex)
    tex = re.sub(r"%%CITATION[^\n]*", "", tex)
    return re.sub(r"\s+([,.;:])", r"\1", re.sub(r"\s+", " ", re.sub(r"\\[A-Za-z@]{2,}\*?\s*|(?<!\\)[{}]", " ", _keep_accents(_value("", tex))))).strip(" ,.")


def _keep_accents(tex: str) -> str:
    tex = re.sub(r"\\url\s*|\\doi\s*", " ", tex)
    return zotero_bib._ACCENT_RE.sub(lambda m: m[2] + zotero_bib._ACCENT[m[1]], zotero_bib._SPECIAL_RE.sub(lambda m: zotero_bib._SPECIAL[m[0]].strip("\x00\x01"), tex))


def _from_biber(text: str) -> dict[str, Entry]:
    out: dict[str, Entry] = {}
    for part in re.split(r"\\entry\{", text)[1:ENTRIES_MAX]:
        r = Reader("{" + part.partition("\\endentry")[0])
        key, kind, _ = r.arg(), r.arg(), r.arg()
        fields: dict[str, str] = {}
        while token := r.token():
            if token == "\\field":
                name, value = r.arg(), r.arg()
                fields[name] = value.replace("\\bibrangedash", "--")
            elif token == "\\name":
                role, _, _, people = r.arg(), r.arg(), r.arg(), r.arg()
                names = [[m[1] or m[2] or "" for m in re.finditer(field + r"=\{?(?:\{((?:[^{}]|\{[^{}]*\})*)\}|([^,{}]*))", people)] for field in (r"(?<!\w)family", r"(?<!\w)given")]
                fields[role] = " and ".join(f"{a}, {b}" if b else a for a, b in zip(names[0], names[1] + [""] * len(names[0]), strict=False)).replace("\\bibnamedelima", " ").replace("\\bibinitperiod", ".")
            elif token == "\\verb" and r.peek() == "{":
                name = r.arg()
                m = re.match(r"\s*\\verb\s+(\S+)", r._top()[0][r._top()[1]:][:2000])
                if m:
                    fields[name] = m[1]
        out.setdefault(key.strip(), (kind, fields))
    return out


def _person(name: str) -> str | None:
    """J. A. van Beek, or Beek JA, as "van Beek, J. A."; None if it does not look like a name."""
    words = re.sub(r"(?<=\w\.)(?=\w)", " ", name).split()
    if not 1 < len(words) < 8 or not all(re.fullmatch(r"[^\W\d_][\w'\u2019.-]*", w) for w in words):
        return None
    if re.fullmatch(r"[A-Z]{1,3}", words[-1]):
        return f"{' '.join(words[:-1])}, {words[-1]}"
    start = next((n for n, w in enumerate(words) if n and not re.fullmatch(r"[^\W\d_](?:\.?-?[^\W\d_])?\.", w)), len(words) - 1)
    return f"{' '.join(words[start:])}, {' '.join(words[:start])}" if words[0][0].isupper() else None


def _people(text: str) -> str:
    """The names in a finished list of references as BibTeX writes them. Unclear text stays one name."""
    parts = [p for p in re.split(r"\s*,?\s+(?:and|und|et|&)\s+(?!al\b)|\s*,\s*", text.replace("~", " ")[:4000].strip()) if p]
    others = bool(parts) and bool(re.search(r"(?:^|\s)et al\.?$", parts[-1]))
    if others:
        parts[-1] = re.sub(r"\s*et al\.?$", "", parts[-1])
        parts = [p for p in parts if p]
    names = [_person(p) for p in parts]
    if not parts or not all(names):
        return "{" + text + "}"
    return " and ".join([*map(str, names), *["others"] * others])


def _from_list(text: str) -> dict[str, Entry]:
    out: dict[str, Entry] = {}
    text = text.partition("\\end{thebibliography}")[0]
    for part in re.split(r"\\bibitem(?![A-Za-z])", text)[1:ENTRIES_MAX]:
        r = Reader(part)
        label, key = r.opt() or "", r.arg().strip()
        body = r._top()[0][r._top()[1]:]
        named = re.match(r"\s*\{?(.*?)\((\d{4})\w?\)", _plain(label), re.DOTALL)
        parts = [p for p in (_plain(p) for p in re.split(r"\\newblock(?![A-Za-z])|\\BibitemOpen", body)) if p]
        years = re.findall(r"(?<!\d)(?:1[89]|20)\d\d(?!\d)", " ".join(parts))
        fields = {"title": "{" + ". ".join(parts) + "}"}
        if len(parts) >= 3:
            fields = {"author": _people(parts[0]), "title": "{" + parts[1] + "}", "publisher": "{" + ". ".join(parts[2:]) + "}"}
        elif named and parts:
            before, _, after = parts[0].partition(named[2])
            if len(before) < 400 and after:  # Author A, Author B (2020) Title ...
                fields = {"author": _people(before.strip(" (,.")), "title": "{" + ". ".join([after.lstrip("abcdefgh"), *parts[1:]]).strip(" ).,") + "}"}
        if named or len(fields) > 1 and years:
            fields["year"] = named[2] if named else years[-1]
        if key:
            out.setdefault(key, ("misc", fields))
    return out


def bibliography(cited: list[str], keys: dict[str, str], bibs: Iterable[str], lists: Iterable[str]) -> tuple[str, set[str]]:
    """(the .bib text, the keys it has). `keys` gives every cited key the name it has in the document."""
    everything = "*" in cited
    wanted = set(cited) - {"*"}
    found = _from_bib(bibs)
    folded = {k.casefold(): k for k in found}
    for key in sorted(wanted - found.keys()):  # BibTeX does not care about upper and lower case
        if key.casefold() in folded:
            found[key] = found[folded[key.casefold()]]
    if everything or len(wanted & found.keys()) < len(wanted):
        for text in lists:
            for key, entry in (_from_biber(text) if "\\entry{" in text else _from_list(text)).items():
                found.setdefault(key, entry)
    names = {k: keys.get(k, k) for k in found if everything or k in wanted}
    return "\n".join(_write(names[k], found[k]) for k in names if re.fullmatch(r"[^\s,{}()\[\]\"'#%=~\\&$^]+", names[k])), {k for k in names if k in wanted}
