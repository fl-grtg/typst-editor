"""Word and LaTeX export in the compiler worker: a project in, a .docx, a .tex or a .zip out.

Typst compiles the document to HTML with the rules of pandoc_export/prelude.typ: only Typst itself runs packages,
templates and data files correctly. Then Pandoc writes the result, with our filter pandoc_export/main.lua and the
limits of backend/pandoc.py. Drawings are converted by Typst too.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import html
import io
import json
import logging
import re
import secrets
import shutil
import tempfile
import time
import unicodedata
import zipfile
from collections import Counter
from functools import lru_cache
from pathlib import Path, PurePosixPath
from typing import Any

from fastapi import HTTPException

from backend import convert_check, pandoc, render
from backend.constants import EXPORT_MAX
from backend.pandoc import problem
from backend.services import cite_export, cite_tex

log = logging.getLogger("typst.export")

FOLDER = Path(__file__).with_name("pandoc_export")
KINDS = ("docx", "tex")
BUDGET_S = 25.0  # for all steps together: less than others wait for their turn (doc_import.QUEUE_TIMEOUT_S)
HTML_MAX = 12 * 1024 * 1024  # without its pictures. The text of a document is far smaller.
HTML_TAGS_MAX = 2_000_000  # with those of drawings
# The number of a page as text: the HTML has one page only. Headers and footers are not exported, so they do not count.
PAGE_RE = re.compile(rb"\b(?:counter\(page\)|here\(\)\.page\(\)|locate\([^()]{1,200}\)\.page\(\))|\b(?:set )?page\(|[()]")
PICTURES_MAX = 500
MISSING = "[Picture could not be converted]"
PACKAGE_RE = re.compile(rb"@preview/([A-Za-z0-9_-]+):(\d+\.\d+\.\d+)")
LAYOUT_RE = re.compile(rb"(?<![\w.-])layout\(")
# Typst's HTML export drops layout(..), which every cetz drawing and many boxes are made of.
LAYOUT = b'#let layout(f) = context if target() == "html" { f((width: 16cm, height: 24cm)) } else { std.layout(f) }\n'
LAYOUT_LOST = "warning: layout was ignored"
HARMLESS = {"flush", "pdf-marker-tag", "v", "h", "pagebreak", "colbreak", "place", "parbreak", "repeat"}  # nothing to read in them
IGNORED_RE = re.compile(r"^warning: (?:`?)([\w.-]+)(?:`?) was ignored during (?:HTML|MathML) export", re.MULTILINE)
# Scripts, styles and TeX code for a formula as a whole, drawings as a whole, every other tag, and any "<" that is left.
TAG_RE = re.compile(rb"""<(script|style|annotation|annotation-xml)\b(?:[^>"]++|"[^"]*+")*+>.*?</\1>|(<svg\b(?:[^>"]++|"[^"]*+")*+>(?:[^<]++|<(?!/svg>)(?:[^>"]++|"[^"]*+")*+>)*+</svg>)"""
                    rb"""|<(/?)([A-Za-z][^\s"/>]*+)((?:[^>"]++|"[^"]*+")*+)>|<""", re.DOTALL | re.IGNORECASE)
ACTIVE_RE = re.compile(rb"<(script|style|annotation|annotation-xml)\b[^>]*>.*?</\1>|</?(?:script|style|annotation|annotation-xml)\b[^>]*>", re.DOTALL | re.IGNORECASE)
FORMULA_RE = re.compile(rb"<math\b[^>]*>.*?</math>", re.DOTALL)
FOREIGN_RE = re.compile(rb"<svg\b.*?</svg>|<img\b[^>]*>", re.DOTALL | re.IGNORECASE)  # in a formula
INNER_TAG_RE = re.compile(rb"""<((?:[^>"]++|"[^"]*+")*+)>""")
ATTRIBUTE_RE = re.compile(rb"""([^\s"=/]++)(?:="([^"]*+)")?""")
# All that Pandoc gets to see. A tag that is not here loses only itself, not its content.
MATHML = ("math mrow mi mn mo ms mtext mspace msup msub msubsup munder mover munderover mfrac msqrt mroot mtable mtr mtd mmultiscripts mprescripts none mstyle "
          "mpadded mphantom menclose mfenced").split()
TAGS = {t.encode() for t in [*MATHML, *(
    "html head meta title body p div span h1 h2 h3 h4 h5 h6 ul ol li dl dt dd blockquote pre code a em strong b i u s del ins mark sub sup small br hr img table thead tbody "
    "tfoot tr td th caption colgroup col figure figcaption section nav article aside header footer main address cite q kbd samp var").split()]}
# In the order in which _marked() looks for them, whatever the order in Typst's HTML
ATTRIBUTES = [a.encode() for a in (
    "src role class id href style data-key data-form data-lang data-kind data-label data-level data-outlined data-style data-start data-text data-align data-widths alt width height colspan rowspan "
    "name content lang display mathvariant linethickness accent accentunder form fence separator stretchy lspace rspace notation open close separators columnalign").split()]
PICTURE_RE = re.compile(rb'<img src="data:image/([\w+.-]+);base64,([^"]*)"([^>]*)>|<svg [^>]*?viewBox="0 0 ([\d.]+) ([\d.]+)"[^>]*>.*?</svg>', re.DOTALL)


# LaTeX's fonts have none of these: spaces of a special width, and marks without a width.
SPACES = dict.fromkeys((*range(0x2000, 0x200B), 0x205F), " ") | {0x2007: "\u00a0", 0x202F: "\u00a0"} | dict.fromkeys((0x200B, 0x2060, 0xFE00, 0xFE01, 0xFE0E, 0xFE0F, 0xFEFF))


# What Latin Modern, the default font of LaTeX, has. LaTeX leaves out other letters and only says so in its log.
LATIN_MODERN = ("0-7e a0-137 139-148 14a-165 168-17f 18e 192 1a0-1a1 1af-1b0 1cd-1d4 1d7-1dd 1e6-1e7 1ea-1eb 1f0 1f4-1f5 1fa-201 204-205 208-209 20c-20d 210-211 214-215 218-21b 237 258-259 2be-2bf"
                " 2c6-2c7 2d8-2dd 300-304 306-30c 30f 311 323 326 32e-332 391-3a1 3a3-3a9 e3f 1e0c-1e0f 1e24-1e27 1e2a-1e2b 1e2e-1e2f 1e36-1e39 1e42-1e47 1e58-1e5d 1e62-1e63 1e6c-1e6f 1e80-1e85 1e92-1e93 1e97"
                " 1ea0-1ef9 2010-2011 2013-2014 2016 2018-201a 201c-201e 2020-2022 2026 2030-2031 2039-203b 203d 203f-2040 2044-2046 2052 2054 20a1 20a4 20a6 20a9 20ab-20ac 20b1 2103 2116-2117 211e"
                " 2120 2122 2126-2127 212e 2190-2193 2212 2215 2217 221a 221e 2222 2300 2329-232a 2422-2423 25e6 266a 26ad-26ae 27e6-27e7 fb00-fb04").split()
OTHER_RE = re.compile("[^%s]" % "".join("-".join(rf"\u{int(n, 16):04x}" for n in part.split("-")) for part in LATIN_MODERN))
SIGNS = {c: f"\\{name}" for name, c in [*convert_check.GREEK.items(), *cite_tex._LETTERS.items(), *cite_tex._SYMBOLS.items()][::-1] if len(c) == 1} | {"\u2032": r"{}^{\prime}", "\u2033": r"{}^{\prime\prime}", "\u1e9e": r"\text{SS}", "\u03b5": r"\varepsilon", "\u03f5": r"\epsilon", "\u03c6": r"\varphi", "\u03d5": r"\phi"}
GREEK = {c: sign for c, sign in SIGNS.items() if "\u0370" <= c <= "\u03ff" or c in "\u2202\u2207"} | {"\u03bf": "o"}  # omicron
WORD_RE = re.compile(r"<mtext>([^<]*)</mtext>")  # in a formula
ALPHABETS = {"DOUBLE-STRUCK": "mathbb", "SCRIPT": "mathcal", "FRAKTUR": "mathfrak", "BLACK-LETTER": "mathfrak"}


def _sign(c: str) -> str:
    """TeX for a character that the font for text does not have, "" if there is none."""
    kind, plain = unicodedata.decomposition(c).partition(" ")[0], unicodedata.normalize("NFKC", c)
    if c in SIGNS:
        return SIGNS[c]
    if "\u2190" <= c <= "\u22ff" and unicodedata.category(c) in ("Sm", "So"):
        return c  # the font for formulas has them
    if not re.fullmatch(r"[A-Za-z0-9()+=\u2212\u2044]+", plain):
        return ""
    if kind in ("<sub>", "<super>"):
        return f"{{}}{'_' if kind == '<sub>' else '^'}{{\\text{{{plain}}}}}"
    if kind == "<fraction>":
        over, _, under = plain.partition("\u2044")
        return f"\\tfrac{{{over}}}{{{under}}}"
    if kind == "<circle>":
        return f"\\text{{\\textcircled{{{plain}}}}}"
    alphabet = next((a for part, a in ALPHABETS.items() if part in unicodedata.name(c, "")), "mathrm")
    return f"\\{alphabet}{{{plain}}}" if kind == "<font>" else ""


def _words(m: re.Match[str]) -> str:
    """Bold and Greek words in a formula: letters that only the font for formulas has."""
    parts = re.sub(rf"((?![\ue001-\ue003]){OTHER_RE.pattern})", r"</mtext><mi>\1</mi><mtext>", m[0]).replace("<mtext></mtext>", "")
    return parts if parts == m[0] else f"<mrow>{parts}</mrow>"


class _Run:
    def __init__(self, root: Path, end: float) -> None:
        self.root, self.end = root, end

    def left(self) -> float:
        left = self.end - time.monotonic()
        if left < 1:
            raise problem(422, "conversion_timeout", "The document takes too long to convert")
        return left

    def typst(self, *args: str) -> str:
        self.left()
        try:
            return render._typst_compile(["compile", "--root", ".", *render._font_args(), *args], str(self.root), self.end)
        except HTTPException as e:
            if "timed out" in str(e.detail):
                raise problem(422, "conversion_timeout", "The document takes too long to convert") from e
            raise _clear(e) from e

    def pandoc(self, *args: str) -> str:
        with render._compile_slot():
            pandoc.run(list(args), self.root, min(self.left(), pandoc.TIMEOUT_S))
        return (self.root / "stderr.txt").read_text(encoding="utf-8", errors="replace")


def _clear(e: HTTPException) -> HTTPException:
    """The errors of the document without the folders of the server, the first one as the message."""
    if e.status_code != 422 or not isinstance(e.detail, dict) or not e.detail.get("diagnostics"):
        return e
    found = [{**d, "file": re.sub(r"^.*export-doc-[^/]*/", "", (d["file"] or "").replace("\\", "/")) or None} for d in e.detail["diagnostics"]]
    for d in found:
        d["message"] = re.sub(r"\S*export-doc-\w+[\\/]?", "", d["message"])
    first = found[0]
    place = f" ({first['file']}:{first['line']})" if first["file"] else ""
    return HTTPException(422, {"message": f"compile error: {first['message']}{place}"[:500], "diagnostics": found})


def convert(kind: str, main_text: str, files: list[tuple[str, bytes]]) -> dict[str, Any]:
    """{"data", "suffix", "issues", "missing"}: issues counts what the reader has to check, by code; missing has samples of lost text."""
    pandoc.command()  # a clear error before any work
    issues: Counter[str] = Counter()
    with tempfile.TemporaryDirectory(prefix="export-doc-") as source, tempfile.TemporaryDirectory(prefix="export-doc-") as work:
        end = time.monotonic() + BUDGET_S
        mark = f"x{secrets.token_hex(12)}x"
        page = _html(_Run(Path(source), end), main_text, files, kind == "tex", mark, issues)
        run = _Run(Path(work), end)
        text, images = _pictures(run, page, kind, issues)
        text = text.translate(SPACES)
        body, _, rest = text.partition("<body>")[2].partition(f'<div class="{mark}index">')
        content = convert_check.of_html(body + rest.partition(f'<div class="{mark}end">')[2], NUMBER_RE)
        bibliography, keys, style = _bibliography(text, files, mark, issues) if kind == "tex" else ("", set(), "")
        if language := re.search(rf'<div class="{mark}lang" data-lang="([a-z]+)"></div>', text):
            text = re.sub(rf'<html lang="(?!{language[1]}\b)[^"]*"', f'<html lang="{language[1]}"', text, count=1)
        text = re.sub(r'<html lang="(?![A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*")[^"]*"', "<html", text, count=1)
        title = re.search(r"<title>(.*?)</title>", text, re.DOTALL)
        authors = re.search(r'<meta name="authors" content="([^"]*)"', text)
        about = {"title": html.unescape(title[1]) if title else "", "authors": html.unescape(authors[1]) if authors else ""}
        info = {"mark": mark, "images": dict.fromkeys(images, True), "keys": dict.fromkeys(keys, True), "bibliography": bool(bibliography), "notes": style == "verbose",
                **about, "missing": MISSING, "signs": _signs(text, issues) if kind == "tex" else {}, "greek": GREEK}
        if kind == "tex":
            text = WORD_RE.sub(_words, text)
        (run.root / "input.json").write_text(json.dumps(info), encoding="utf-8")
        (run.root / "input.html").write_text(_marked(text, mark), encoding="utf-8")
        name = f"document.{kind}"
        args = ["-f", "html", "-t", "docx" if kind == "docx" else "latex", "--standalone", "--wrap=none", "--eol=lf", "--lua-filter", str(FOLDER / "main.lua"), "-o", name, "input.html"]
        if kind == "tex":
            header = _biblatex(style) if bibliography else ""
            header += "\\usepackage{cancel}\n" * ("\ue003" in text) + "\\usepackage[normalem]{ulem}\n" * bool(re.search(r"<(?:u|s|del|ins)\b|text-decoration", text))
            (run.root / "header.tex").write_text(header, encoding="utf-8")
            args[:0] = ["--number-sections", "--syntax-highlighting=none", "--include-in-header", "header.tex", "-V", "geometry:margin=2.5cm"]
        warnings = run.pandoc(*args)
        issues["formula"] += warnings.count("Could not convert TeX math")
        issues.update(json.loads((run.root / "issues.json").read_text(encoding="utf-8")) or {})
        data = (run.root / name).read_bytes()
        run.left()
        body = "" if kind == "docx" else data.decode("utf-8").partition("\\begin{document}")[2]
        if _runs_code(body):
            log.error("LaTeX export stopped: code in the text")
            raise problem(422, "not_convertible", "The document contains TeX code that cannot be exported")
        found = convert_check.of_tex(body) if body else convert_check.of_docx(data)
        missing = convert_check.missing(content, found, convert_check.of_filter((run.root / "printed.json").read_text(encoding="utf-8")))
        issues["text"] += len(missing)
        if kind == "docx":
            data, suffix = _polish(data, about), "docx"
        else:
            data, suffix = _tex(data, images, run.root, bibliography, issues)
    if len(data) > EXPORT_MAX:
        raise problem(413, "too_large", "Export too large (max 100 MB)")
    return {"data": data, "suffix": suffix, "issues": dict(+issues), "missing": missing}


def _html(run: _Run, main_text: str, files: list[tuple[str, bytes]], tex: bool, mark: str, issues: Counter[str]) -> bytes:
    root = run.root
    entry = render._write_root(root, main_text, files)
    taken = {n.split("/")[0].casefold() for n, _ in files}
    folder = next(n for n in (f"export-{i}" for i in range(len(taken) + 1)) if n not in taken)
    (root / folder).mkdir()
    shutil.copyfile(FOLDER / "prelude.typ", root / folder / "prelude.typ")
    command = ["--features", "html", "--format", "html", f"{folder}/main.typ", f"{folder}/out.html"]

    def compile_html(cites: bool, *args: str) -> str:
        (root / folder / "main.typ").write_text(
            f'#import "prelude.typ": export\n#show: export.with("{mark}", {str(cites).lower()})\n#include {json.dumps("/" + entry, ensure_ascii=False)}\n', encoding="utf-8")
        return run.typst(*args, *command)

    error: Any = None
    try:
        warnings = compile_html(tex)
    except HTTPException as e:
        if _final(e):
            raise
        error, warnings = e, ""
    if error or LAYOUT_LOST in warnings:  # labels in lost content are errors
        packages = _patch_layout(root, folder)
        # Typst gives up on documents that change with every pass. The marks for citations can be one change too many.
        for cites in dict.fromkeys((tex, False)):
            try:
                warnings, error = compile_html(cites, "--package-path", packages), None
                break
            except HTTPException as e:
                if _final(e):
                    raise
                error = e
    if error:
        try:
            run.typst("--format", "pdf", entry, f"{folder}/out.pdf")  # the document's own error comes first
        except HTTPException as e:
            if "unknown variable: html" in str(e.detail):  # made for HTML
                raise error from e
            raise
        first = (error.detail.get("diagnostics") or [{}])[0].get("message", "") if isinstance(error.detail, dict) else ""
        raise problem(422, "not_convertible", f"The document can only be exported as PDF, not converted: {first}"[:300]) from error
    issues["page"] += any(_page_number(data) for name, data in files if name.endswith(".typ"))
    issues["left_out"] += sum(name not in HARMLESS for name in IGNORED_RE.findall(warnings))
    out = root / folder / "out.html"
    if out.stat().st_size > EXPORT_MAX:
        raise problem(413, "too_large", "Export too large (max 100 MB)")
    page = out.read_bytes().removeprefix(b"<!DOCTYPE html>")
    if page.count(b"<") > HTML_TAGS_MAX:
        raise problem(413, "too_large", "The document is too long to convert")

    def formula(m: re.Match[bytes]) -> bytes:
        text, found = FOREIGN_RE.subn(b"<mtext>%s</mtext>" % MISSING.encode(), m[0])
        issues["formula"] += found
        return text
    return FORMULA_RE.sub(formula, TAG_RE.sub(_plain_tag, page))


def _page_number(source: bytes) -> bool:
    depth = 0  # of the brackets of a page(...)
    for m in PAGE_RE.finditer(source):
        if m[0].endswith(b"page("):
            depth += 1
        elif m[0] in (b"(", b")"):
            depth += (1 if m[0] == b"(" else -1) if depth else 0
        elif not depth:
            return True
    return False


def _final(e: HTTPException) -> bool:
    """Trying again would not help: no time left, a busy server, a limit."""
    return e.status_code != 422 or isinstance(e.detail, dict) and "code" in e.detail


def _plain_tag(m: re.Match[bytes]) -> bytes:
    """Pandoc takes TeX code from some tags, whatever the case of their letters, so it only gets those we know. And no
    search for a tag may find one inside a value."""
    if m[1]:
        return b""
    if m[2]:
        return ACTIVE_RE.sub(b"", INNER_TAG_RE.sub(lambda tag: b"<" + _escaped(tag[1]) + b">", m[2]))
    if not m[4]:
        return b"&lt;"
    return _tag(m[3], m[4].lower(), m[5]) if len(m[5]) < 300 else _tag.__wrapped__(m[3], m[4].lower(), m[5])


def _escaped(value: bytes) -> bytes:
    return value.replace(b"<", b"&lt;").replace(b">", b"&gt;")


@lru_cache(maxsize=2000)
def _tag(slash: bytes, name: bytes, rest: bytes) -> bytes:
    if name not in TAGS:
        return b""
    if slash:
        return b"</" + name + b">"
    found = {a.lower(): v or b"" for a, v in ATTRIBUTE_RE.findall(rest)}
    return b"<" + name + b"".join(b' %s="%s"' % (a, _escaped(found[a])) for a in ATTRIBUTES if a in found) + (b"/>" if rest.endswith(b"/") else b">")


def _patch_layout(root: Path, folder: str) -> str:
    """Put LAYOUT into the project's files and into copies of its packages; returns the folder of the copies."""
    todo, seen = set(), set()
    for path in root.rglob("*.typ"):
        if path.parent.name != folder:
            data = path.read_bytes()
            todo |= set(PACKAGE_RE.findall(data))
            if LAYOUT_RE.search(data):
                path.write_bytes(LAYOUT + data)
    cache = Path(render._typst_env(root)["TYPST_PACKAGE_CACHE_PATH"])
    copies = root / folder / "packages"
    copies.mkdir()
    while todo:
        package = todo.pop()
        seen.add(package)
        name = PurePosixPath("preview", *(part.decode() for part in package))
        sources = [p for p in (cache / name).rglob("*.typ") if p.is_file() and not p.is_symlink()]
        texts = {p: p.read_bytes() for p in sources}
        todo |= {found for data in texts.values() for found in PACKAGE_RE.findall(data)} - seen
        if any(LAYOUT_RE.search(data) for data in texts.values()):
            shutil.copytree(cache / name, copies / name, ignore=lambda at, names: [n for n in names if (Path(at) / n).is_symlink()])
            for path, data in texts.items():
                if LAYOUT_RE.search(data):
                    (copies / name / path.relative_to(cache / name)).write_bytes(LAYOUT + data)
    return f"{folder}/packages"


def _pictures(run: _Run, page: bytes, kind: str, issues: Counter[str]) -> tuple[str, list[str]]:
    """Take the pictures out of the HTML into files that Word and LaTeX can show."""
    (run.root / "figures").mkdir()
    (run.root / "drawings").mkdir()
    names: dict[bytes, str] = {}
    drawings: list[tuple[str, str]] = []

    def picture(m: re.Match[bytes]) -> bytes:
        if m[1]:
            suffix = {b"png": "png", b"jpeg": "jpg"}.get(m[1])
            source = {b"svg+xml": "svg", b"webp": "webp", b"gif": "gif"}.get(m[1], "")
            try:
                data = base64.b64decode(m[2], validate=True)
            except binascii.Error:
                data = b""
            if not data or not (suffix or source):
                return b'<img src="">'
            size = _size(m[3].decode())
        else:
            issues["picture"] += b'<use xlink:href="#g' in m[0]  # with letters
            suffix, source = None, "svg"
            tag = m[0][:m[0].index(b">")]
            spaces = "".join(f' {name}="http://www.w3.org/{url}"' for name, url in (("xmlns", "2000/svg"), ("xmlns:xlink", "1999/xlink")) if f" {name}=".encode() not in tag)
            data = b"<svg" + spaces.encode() + m[0][4:]
            size = f'width="{min(float(m[4]), 453):.1f}pt"'
        key = hashlib.sha256(data).digest()
        if key not in names:
            if len(names) >= PICTURES_MAX:
                issues["too_many_images"] += 1
                return b'<img src="">'
            number = len(names) + 1
            if suffix:
                names[key] = f"figures/figure-{number}.{suffix}"
                (run.root / names[key]).write_bytes(data)
            else:
                names[key] = f"figures/figure-{number}.{'pdf' if kind == 'tex' else 'png'}"
                drawings.append((f"drawings/{number}.{source}", names[key]))
                (run.root / drawings[-1][0]).write_bytes(data)
        alt = re.search(rb' alt="[^"]*"', m[3] or b"")
        return f'<img src="{names[key]}" {size}'.encode() + (alt[0] if alt else b"") + b">"

    page = re.sub(rb"<svg\b(?:.*?</svg>)?", b'<img src="">', PICTURE_RE.sub(picture, page), flags=re.DOTALL | re.IGNORECASE)
    if len(page) > HTML_MAX:
        raise problem(413, "too_large", "The document is too long to convert")
    if drawings:
        # One run writes all files. The size limit keeps a huge drawing from becoming a huge PNG.
        pages = "".join(
            f'#document({json.dumps(target)})[#set page(width: auto, height: auto, margin: 0pt, fill: none)\n#context {{ let it = measure(image({json.dumps(source)})); '
            f"image({json.dumps(source)}, width: it.width * calc.min(1, 16cm / it.width, 23cm / it.height)) }}]\n" for source, target in drawings)
        (run.root / "drawings.typ").write_text(pages, encoding="utf-8")
        try:
            run.typst("--features", "bundle", "--format", "bundle", "--ppi", "300", "drawings.typ", ".")
        except HTTPException as e:
            if e.status_code != 422:
                raise
            log.warning("drawings not converted: %s", e.detail)
    return page.decode("utf-8"), [name for name in names.values() if (run.root / name).is_file()]


def _size(attributes: str) -> str:
    """Typst's size of a picture for Pandoc. Without one: a point per pixel, at most the width of the text."""
    found = dict(re.findall(r"(?<![\w-])(width|height): ([\d.]+(?:%|pt))", attributes))
    if not found and (width := re.search(r' width="([\d.]+)"', attributes)):
        found = {"width": f"{min(float(width[1]), 453):.1f}pt"}
    return " ".join(f'{name}="{value}"' for name, value in found.items())


def _marked(text: str, mark: str) -> str:
    """What Pandoc would drop from Typst's HTML, written as marks for the filter."""
    text = re.sub(r'<span id="[^"]*"> </span>(?=<sup role="doc-noteref")', "", text)
    # A template can add more to the number, for example a picture: only the start is certain.
    text = re.sub(r'<sup role="doc-noteref"[^>]*>(?=<a href="#([^"]*)">)', rf'<sup><span class="{mark}noteref" data-note="\1"></span>', text)
    text = re.sub(r'<sup role="doc-backlink"[^>]*>.{0,500}?</sup>', "", text)
    text = re.sub(rf'<div class="{mark}(?:lang|index|end)"[^>]*></div>', "", text)
    text = re.sub(r"<math\b.*?</math>", lambda m: _math(m[0], mark), text, flags=re.DOTALL)
    text = re.sub(r'<p(?: class="[^"]*")? id="([^"]*)"[^>]*>', r'<p><span id="\1"></span>', text)
    text = re.sub(r'<li(?: class="[^"]*")? id="([^"]*)"[^>]*>', rf'<li><span class="{mark}item" id="\1"></span>', text)
    text = re.sub(r'<pre><code data-lang="([\w+-]*)">', r'<pre class="\1"><code>', text)
    text = re.sub(r'<section role="doc-endnotes"[^>]*>', f'<div class="{mark}notes">', text)
    return re.sub(r'<nav role="doc-toc"[^>]*>', f'<div class="{mark}toc">', text).replace("</nav>", "</div>")


def _signs(text: str, issues: Counter[str]) -> dict[str, str]:
    """TeX for the characters of the text that LaTeX's font does not have. Code and formulas stay as they are."""
    outside = re.sub(r"<math\b.*?</math>", "", text, flags=re.DOTALL)
    code = "".join(re.findall(r"<code\b.*?</code>", outside, re.DOTALL))
    signs = {c: _sign(c) for c in set(OTHER_RE.findall(outside))}
    issues["script"] |= "" in signs.values() or bool(OTHER_RE.search(code))
    return {c: sign for c, sign in signs.items() if sign}


NUMBER_RE = re.compile(r'((?:<span id="[^"]*"></span>|<mspace [^>]*/>)*)<span style="display: inline-block">([^<]*\d[^<]*)</span>(?:<mspace [^>]*/>)?</math>$')


HTML_RE = re.compile(rf"<(?!/?(?:{'|'.join(MATHML)})[ />])[^>]*>")


def _math(formula: str, mark: str) -> str:
    """Pandoc reads no formula with HTML inside. Packages such as equate write the number of the line there."""
    if not HTML_RE.search(formula):
        return formula
    number = NUMBER_RE.search(formula, max(0, len(formula) - 2000))
    if number:
        formula = re.sub(r"^(<math[^>]*>)<mspace [^>]*/>", r"\1", formula[:number.start()]) + "</math>"  # its place on the page
    formula = re.sub(r"<span[^>]*>([^<>]+)</span>", r"<mtext>\1</mtext>", formula)
    formula = HTML_RE.sub("", formula)
    ids = "".join(re.findall(r'<span id="[^"]*"></span>', number[1])) if number else ""
    return formula + (f'{ids}<span class="{mark}number">{number[2]}</span>' if number else "")


def _bibliography(text: str, files: list[tuple[str, bytes]], mark: str, issues: Counter[str]) -> tuple[str, set[str], str]:
    """The cited entries for LaTeX, their keys and the style for biblatex. ("", set(), "") keeps citations and references as
    Typst's text, which is always possible."""
    keys = {html.unescape(k) for k in re.findall(rf'<span class="{mark}cite" data-key="([^"]*)"', text)}
    sources = re.findall(rf'<div class="{mark}entry" data-kind="bibliography" data-label="[^"]*" data-level="(\d)" data-style="([^"]*)" data-text="([^"]*)"', text)
    if not sources:
        return "", set(), ""
    if not keys and 'role="doc-biblioref"' in text:  # compiled without the marks
        issues["bibliography"] += 1
        return "", set(), ""
    picked = []
    for name in (n for *_, names in sources for n in html.unescape(names).split("\n")):
        # The path is relative to a file we do not know: take the file that has the most of the cited keys.
        ending = re.sub(r"^(?:\.{0,2}/)+", "", name)
        found = [d for n, d in files if n == ending or n.endswith("/" + ending)] if ending.lower().endswith(".bib") else []
        if not found:
            break
        picked.append(max(found, key=lambda d: sum(k.encode() in d for k in sorted(keys)[:50])) if len(found) > 1 else found[0])
    else:
        try:
            bibliography = cite_export.cited(picked, keys, everything=any(full == "1" for full, *_ in sources))
            style = html.unescape(sources[0][1])
            issues["style"] += any(name == "own" or name.endswith(".csl") for _, name, _ in sources)
            if style == "own" or style.endswith(".csl"):
                ending = re.sub(r"^(?:\.{0,2}/)+", "", style)
                own = re.search(rb'citation-format="([a-z-]+)"', next((d for n, d in files if n == ending or n.endswith("/" + ending)), b""))
                style = own[1].decode() if own else "ieee" if re.search(rf'<span class="{mark}cite"[^>]*data-form="normal"[^>]*>(?:<span[^>]*>.{{0,500}}?</span>)?<a [^>]*>\W*\d', text) else "author-date"
            return bibliography, keys, next((name for name, known in STYLES.items() if re.search(known, style)), "numeric-comp,sorting=none")
        except cite_export.Unusable:
            pass
    issues["bibliography"] += 1
    return "", set(), ""


# biblatex's style for the names of Typst's styles and the formats of CSL. All others have numbers.
STYLES = {"verbose": r"note|modern-humanities", "alphabetic": r"label",
          "authoryear": r"author|harvard|name-year|anthropolog|geophysic|meteorolog|politic|psychological|sociolog|civil-eng|^apa$|^mla|modern-lang|brasileira|bristol|copernicus|deutsche|frontiers|pensoft|linguist"}


def _biblatex(style: str) -> str:
    return f"\\usepackage{{csquotes}}\n\\usepackage[backend=biber,style={style}]{{biblatex}}\n\\addbibresource{{references.bib}}\n"


# What Pandoc and main.lua write themselves. Text in verbatim is not read as code.
OURS_RE = re.compile(r"^\\begin\{verbatim\}\n.*?^\\end\{verbatim\}$|\\def\\(?:labelenum|LTcaptype)|\\renewcommand\{\\(?:the[a-z]+|figurename|tablename)\}|\\makeatletter\\@starttoc", re.DOTALL | re.MULTILINE)
COMMAND_RE = re.compile(r"\^\^|\\(?:([A-Za-z@]+)|.)", re.DOTALL)
CODE_RE = re.compile(r".*(?:input|write|catcode|csname|newcommand|environment|package|import|subfile|listing|lua|scantokens|@starttoc|makeatletter).*|include(?!graphics$).*|new(?:read|toks|count)"
                     r"|open(?:in|out)|close(?:in|out)|read|readline|[egx]?def|let|futurelet|special|immediate|every.+|expandafter|primitive|shipout|loop|endlinechar|.*file.*", re.IGNORECASE)


def _runs_code(body: str) -> bool:
    """The last check before a .tex leaves the server: commands that read files or define others are never the document's text."""
    return any(m[0] == "^^" or m[1] and CODE_RE.fullmatch(m[1]) for m in COMMAND_RE.finditer(OURS_RE.sub("", body)))


def _polish(data: bytes, about: dict[str, str]) -> bytes:
    """What Pandoc has no option for: title and authors as properties only, indented contents, equation numbers in the
    middle of their line, notes numbered through the document."""
    def text(value: str) -> bytes:
        return html.escape(re.sub(r"[\x00-\x1f\ufffe\uffff]", " ", value), quote=False).encode()

    def contents(m: re.Match[bytes]) -> bytes:
        return m[0] + b'<w:pPr><w:spacing w:before="0" w:after="60" /><w:ind w:left="%d" /></w:pPr>' % ((int(m[1]) - 1) * 240)

    def center(m: re.Match[bytes]) -> bytes:
        return m[0].replace(b"<w:tcPr />", b'<w:tcPr><w:vAlign w:val="center" /></w:tcPr>')

    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as source, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
        for entry in source.infolist():
            part = source.read(entry)
            if entry.filename == "docProps/core.xml":
                part = part.replace(b"<dc:title></dc:title>", b"<dc:title>" + text(about["title"]) + b"</dc:title>")
                part = part.replace(b"<dc:creator></dc:creator>", b"<dc:creator>" + text(about["authors"]) + b"</dc:creator>")
            elif entry.filename == "word/styles.xml":
                part = re.sub(rb'<w:name w:val="TOC (\d)" /><w:basedOn w:val="BodyText" /><w:qFormat />', contents, part)
            elif entry.filename == "word/document.xml":  # the widths of equation() in main.lua
                part = part.replace(b'<w:numRestart w:val="eachSect" />', b"")  # LibreOffice begins again at each chapter then
                part = re.sub(rb'<w:gridCol w:w="792" /><w:gridCol w:w="6336" /><w:gridCol w:w="792" /></w:tblGrid>.*?</w:tbl>', center, part, flags=re.DOTALL)
            target.writestr(entry, part)
    return out.getvalue()


# Letters and signs in formulas that LaTeX's fonts do not have either
OTHER_SCRIPT_RE = re.compile(r"\\pitchfork(?![A-Za-z])|" f"(?![{''.join(GREEK)}])" "[\u219c\u219d\u21a8\u21af\u21b8\u21b9\u21de-\u21e5\u21ea-\u21f2\u21f4\u21f7-\u21ff\u221b\u221c\u22b0\u22b1\u22d4\u22f2-\u22ff\u29f5\u0370-\u1cff\u2600-\u27bf\u2e80-\ud7ff\uf900-\ufdff\ufe70-\ufeff\U0001f000-\U0001faff\U00020000-\U0003ffff]")


def _tex(data: bytes, images: list[str], root: Path, bibliography: str, issues: Counter[str]) -> tuple[bytes, str]:
    text = data.decode("utf-8")
    issues["script"] |= bool(OTHER_SCRIPT_RE.search(text))
    data = b"% !TeX program = xelatex\n" + data
    if not images and not bibliography:
        return data, "tex"
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("main.tex", data)
        if bibliography:
            z.writestr("references.bib", bibliography)
        for name in images:
            z.write(root / name, name)
    return out.getvalue(), "zip"
