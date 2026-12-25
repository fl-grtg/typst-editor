"""Safety net of the Word and LaTeX export: is every word of Typst's HTML in the finished file?

Order does not matter. Formulas are compared by their letters and digits, because Word and LaTeX group these
differently. main.lua reports the text it replaced on purpose, for example a number that LaTeX prints itself.
"""
from __future__ import annotations

import html
import io
import json
import re
import unicodedata
import zipfile
from collections import Counter

from backend.services import cite_export, cite_tex

WORD_RE = re.compile(r"\d+|[^\W\d_]+")
SAMPLES = 3
CHECKED = 300  # different words looked up once more, fewer in a huge document
_JOINED = str.maketrans("\u03bf\u03dc", "o\u03dd", "\u00ad\u200b\u2060")
_INLINE = "a|abbr|b|cite|code|del|em|i|ins|kbd|mark|q|s|samp|small|span|strong|sub|sup|u|var"  # they do not end a word
_INLINE_RE = re.compile(rf"</?(?:{_INLINE})(?: [^>]*)?>")
_TAG_RE = re.compile(r"<[^>]*>")
_MATH_RE = re.compile(r"<math\b[^>]*>(.*?)</math>", re.DOTALL)
_NOTE_RE = re.compile(r'<sup role="doc-(?:noteref|backlink)"[^>]*>.{0,500}?</sup>')

Text = tuple[str, str]  # (text, letters of all formulas)


def missing(source: Text, *found: Text) -> list[str]:
    """Up to SAMPLES pieces of `source` that `found` does not have, [] if everything is there."""
    text, wanted = (_plain(part) for part in source)
    there, letters = (_plain("\n".join(f[n] for f in found)) for n in (0, 1))
    words = Counter(WORD_RE.findall(there))
    lost = Counter(WORD_RE.findall(text)) - words
    if lost:  # "ab" can be "a" and "b" on the other side
        joined, other = ("".join(WORD_RE.findall(part)) for part in (text, there))
        lost = Counter({w: n for w, n in lost.most_common(min(CHECKED, 1 + 300_000_000 // (len(joined) + 1))) if joined.count(w) > other.count(w)
                        and not any(w[:n].isupper() and w[:n] in words and w[n:] in words for n in range(1, 5))})  # a number: "A" and "Appendix"
    out = _samples(text, lost) if lost else []
    if symbols := _letters(wanted) - _letters(letters):
        out.append("formula: " + " ".join(sorted(symbols)[:10]))
    return out[-SAMPLES:]


def _plain(text: str) -> str:
    return unicodedata.normalize("NFKC", text).translate(_JOINED)


def _letters(formulas: str) -> Counter[str]:
    return Counter({c: n for c, n in Counter(formulas).items() if c.isalnum()})


def _samples(text: str, lost: Counter[str]) -> list[str]:
    """The longest runs of lost words, as they stand in the text."""
    runs: list[tuple[int, int, int]] = []  # words, start, end
    open_run = False
    for m in WORD_RE.finditer(text):
        if m[0] not in lost:
            open_run = False
        elif open_run:
            words, start, _ = runs[-1]
            runs[-1] = (words + 1, start, m.end())
        else:
            runs.append((1, m.start(), m.end()))
            open_run = True
    best = sorted(sorted(runs, key=lambda run: -run[0])[:SAMPLES], key=lambda run: run[1])
    return [" ".join(text[start:end].split())[:80] for _, start, end in best]


def of_html(page: str, number: re.Pattern[str]) -> Text:
    """`page`: Typst's HTML without head and index. `number` finds the number a package wrote into a formula."""
    formulas: list[str] = []

    def formula(m: re.Match[str]) -> str:
        found = number.search(m[0], max(0, len(m[0]) - 2000))
        formulas.append(_TAG_RE.sub(" ", m[0][:found.start()] if found else m[1]))
        return f" {found[2]} " if found else " "
    text = _MATH_RE.sub(formula, _NOTE_RE.sub("", page))
    text = _TAG_RE.sub(" ", _INLINE_RE.sub("", text))
    return html.unescape(text), html.unescape(" ".join(formulas))


_PARAGRAPH_RE = re.compile(rb'<w:p>(?:<w:pPr><w:pStyle w:val="(TOC\d)" />)?(.*?)</w:p>', re.DOTALL)
_RUN_RE = re.compile(rb"<(w:t|m:t)(?: [^>]*)?>([^<]*)</\1>|<(?:w:br|w:tab|w:footnoteReference)\b")


def of_docx(data: bytes) -> Text:
    text: list[bytes] = []
    formulas: list[bytes] = []
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for name in {"word/document.xml", "word/footnotes.xml"} & set(z.namelist()):
            for paragraph in _PARAGRAPH_RE.finditer(z.read(name)):
                if paragraph[1]:
                    continue  # the contents repeat the headings
                for run in _RUN_RE.finditer(paragraph[2]):
                    (formulas if run[1] == b"m:t" else text).append(run[2] if run[1] else b" ")
                text.append(b"\n")
    return html.unescape(b"".join(text).decode()), html.unescape(b" ".join(formulas).decode())


# Commands whose arguments are not text, with their number. The argument of begin decides about more.
_ARGUMENTS = {"begin": 1, "end": 1, "label": 1, "ref": 1, "eqref": 1, "hyperref": 0, "hypertarget": 1, "href": 1, "includegraphics": 1, "setcounter": 2, "renewcommand": 2,
              "def": 1, "multicolumn": 2, "multirow": 2, "vspace": 1, "hspace": 1, "mspace": 1, "tag": 1, "real": 1, "caption": 0, "addcontentsline": 3,
              "labelenumi": 1, "labelenumii": 1, "labelenumiii": 1, "labelenumiv": 1,
              "autocite": 1, "cite": 1, "textcite": 1, "citeauthor": 1, "citeyear": 1, "fullcite": 1, "nocite": 1}
_BREAKS = {"item", "footnote", "footnotetext", "pandocfootnotetext", "newline", "linebreak", "par"}  # a new word begins, in all others it can go on
_CITES = {"autocite", "cite", "textcite", "citeauthor", "citeyear", "fullcite"}  # their option is text: "S. 3"
_COLUMNS = {"longtable", "tabular", "minipage", "array"}
GREEK = {n: unicodedata.lookup(f"GREEK {'CAPITAL' if n[0].isupper() else 'SMALL'} LETTER {'LAMDA' if n.lower() == 'lambda' else n.upper()}") for n in cite_export._GREEK.split()}
_NAMES = {n: n for n in cite_tex._FUNCTIONS | {"sinh", "sec", "csc", "arcsin", "arccos", "arctan", "coth", "hom", "liminf", "limsup", "lg", "LaTeX", "TeX"}} | GREEK | {
    n: c for n, c in cite_tex._LETTERS.items() if c.isalnum()} | {"hslash": "\u0127", "digamma": "\u03dd", "beth": "\u05d1", "gimel": "\u05d2", "daleth": "\u05d3"}
_TOKEN_RE = re.compile(r"\\begin\{verbatim\}\n(.*?)\\end\{verbatim\}|\\([A-Za-z]+)\*?|\\(.)|[{}$]", re.DOTALL)
_BRACE_RE = re.compile(r"\\.|[{}]", re.DOTALL)


def of_tex(source: str) -> Text:
    """The text that LaTeX prints. `source` comes from Pandoc and our filter, so a small set of commands is enough."""
    out: tuple[list[str], list[str]] = ([], [])
    at, formula = 0, ""
    while m := _TOKEN_RE.search(source, at):
        parts = out[bool(formula)]
        parts.append(source[at:m.start()])
        at, name = m.end(), m[2]
        if m[1] is not None:
            parts.append(m[1])
        elif m[3]:
            if m[3] in "([" and not formula:
                formula = ")" if m[3] == "(" else "]"
            elif m[3] == formula:
                formula = ""
            elif m[3] not in "-/":  # "\\-" only allows a break in a word
                parts.append(" ")
            if m[3] in "()[]":
                out[1].append(" ")
        elif name:
            parts.append(_NAMES.get(name, " " if formula or name in _BREAKS else ""))
            if name == "texorpdfstring":  # the second is the first without formulas
                end = _group(source, at)
                for part, inner in zip(out, of_tex(source[at + 1:end - 1]), strict=True):
                    part.append(inner)
                at = _group(source, end)
            elif name in _ARGUMENTS:
                if name not in _CITES and source[at:at + 1] == "[":
                    at = max(at, source.find("]", at) + 1)
                elif name in _CITES and source[at:at + 2] == "[{":
                    end = _group(source, at + 1)
                    out[0].append(of_tex(source[at + 2:end - 1])[0])
                    at = end + 1
                for _ in range(_ARGUMENTS[name]):
                    start, at = at, _group(source, at)
                    environment = source[start:at].strip("{*}")
                    if name in ("begin", "end") and environment == "equation":
                        formula = "end" if name == "begin" else ""
                    elif name == "begin" and environment in _COLUMNS:
                        if source[at:at + 1] == "[":
                            at = max(at, source.find("]", at) + 1)
                        at = _group(source, at)
    out[0].append(source[at:])
    return "".join(out[0]), "".join(out[1])


def _group(source: str, at: int) -> int:
    """Where the {group} at this place ends."""
    if source[at:at + 1] != "{":
        return at
    depth = 0
    for m in _BRACE_RE.finditer(source, at):
        depth += {"{": 1, "}": -1}.get(m[0], 0)
        if not depth:
            return m.end()
    return at


def of_filter(printed: str) -> Text:
    """What main.lua replaced: {"text": [...], "math": [TeX, ...]}"""
    found = json.loads(printed)
    return " ".join(found["text"]), of_tex(r"\(" + " ".join(found["math"]) + r"\)")[1]
