"""The cited entries of a project's .bib files as one clean file for LaTeX.

Typst reads more than LaTeX does: a bare "%" or "&" in a title is text there and breaks a LaTeX document. And a field
is code for LaTeX, so only commands that print something may stay."""
from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Any

from backend.services import cite_tex, zotero_bib

KEY_RE = re.compile(r"[^\s,{}()\[\]\"'#%=~\\&$^]+")
PRIVATE = {"abstract", "file", "annote", "annotation", "keywords", "timestamp", "owner", "groups"}  # never printed
VERBATIM = {"url", "doi", "eprint", "crossref", "xref", "xdata", "related", "ids"}
MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split()
_GREEK = ("alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi pi rho sigma tau upsilon phi chi psi omega "
          "Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega")
_TEXT = ("c v u H k r b d t i j l L o O ss ae AE oe OE aa AA dh DH dj DJ th TH ng NG emph textit textbf textsc texttt textrm textsf "
         "textsuperscript textsubscript enquote mkbibquote mkbibemph url href TeX LaTeX textendash textemdash textquoteright "
         "textquoteleft textquotesingle textbackslash textasciitilde textasciicircum copyright textregistered texttrademark "
         "S P slash sqrt frac prime noopsort")
COMMANDS = {*_GREEK.split(), *_TEXT.split(), *cite_tex._SYMBOLS, *cite_tex._LETTERS, *cite_tex._FUNCTIONS, *cite_tex._STYLES, *cite_tex._ACCENTS}
SIGNS = {*"'\"`^~=.&%$#_{}-/ ,;:!|\\\n"}  # accents, escaped characters and spaces, but not \@
LINK = r"(?:https?://|mailto:)"  # others could open files and programs of the reader
_LINK_RE = re.compile(rf"\\(?:href|url)(?![A-Za-z])(?!\s*\{{\s*{LINK})")
_COMMAND_RE = re.compile(r"\\([A-Za-z]+|.|$)", re.DOTALL)
_SPECIAL_RE = re.compile(r"\\.|[&%#_^~]", re.DOTALL)


class Unusable(ValueError):
    """LaTeX could not read these entries, or not safely."""


def _value(name: str, value: str) -> str:
    if name in VERBATIM:
        if re.search(r"[\\{}\s]", value.strip()):
            raise Unusable(name)
        value = value.strip()
        if name == "url" and value.startswith("www."):
            value = "https://" + value
        if value and not re.match({"url": LINK, "eprint": rf"{LINK}|arxiv:|(?![A-Za-z][\w+.-]*:)"}.get(name, ""), value, re.IGNORECASE):
            raise Unusable(name)
        return value
    if "^^" in value or _LINK_RE.search(value) or any(m[1] not in COMMANDS if m[1].isalpha() else m[1] not in SIGNS for m in _COMMAND_RE.finditer(value)):
        raise Unusable(name)
    depth = 0
    for m in re.finditer(r"\\.|[{}]", value, re.DOTALL):
        depth += {"{": 1, "}": -1}.get(m[0], 0)
        if depth < 0:
            raise Unusable(name)
    parts = re.split(r"(?<!\\)\$", value)
    if depth or len(parts) % 2 == 0:
        raise Unusable(name)
    # Even parts are text, odd ones formulas: a_1 is right there.
    for n, part in enumerate(parts):
        keep = "^_&" if n % 2 else "~"
        parts[n] = _SPECIAL_RE.sub(lambda m, keep=keep: m[0] if len(m[0]) > 1 or m[0] in keep else {"^": r"\textasciicircum{}"}.get(m[0], "\\" + m[0]), part)
    return "$".join(parts)


def _entry(entry: dict[str, Any]) -> str:
    lines = []
    for name, value in entry["fields"].items():
        if name in PRIVATE:
            continue
        month = value.strip().lower()[:3] if name == "month" and value.strip().isalpha() else ""
        lines.append(f"  {name} = {month}" if month in MONTHS else f"  {name} = {{{_value(name, value)}}}")
    return f"@{entry['type']}{{{entry['key']},\n" + ",\n".join(lines) + "\n}\n"


def cited(files: Iterable[bytes], keys: set[str], *, everything: bool = False) -> str:
    """One .bib text with all `keys` (or `everything`) and their parent entries. Raises Unusable."""
    found: dict[str, dict[str, Any]] = {}
    strings = {month: month for month in MONTHS}
    for data in files:
        try:
            text = data.decode("utf-8-sig")
            entries = zotero_bib.parse(text, strict=True, allow_macros=True, strings=strings)
        except ValueError as e:
            raise Unusable("syntax") from e
        for entry in entries:
            found.setdefault(entry["key"], entry)
    if everything:
        keys = keys | found.keys()
    out, todo = {}, sorted(keys)
    while todo:
        key = todo.pop()
        if key in out:
            continue
        if key not in found or not KEY_RE.fullmatch(key):
            raise Unusable(key)
        out[key] = _entry(found[key])
        fields = found[key]["fields"]
        todo += [parent.strip() for name in ("crossref", "xref", "xdata") for parent in fields.get(name, "").split(",") if parent.strip() in found]
    return "\n".join(out[key] for key in found if key in out)
