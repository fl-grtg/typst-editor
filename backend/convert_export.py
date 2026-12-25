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
import zipfile
from collections import Counter
from pathlib import Path, PurePosixPath
from typing import Any

from fastapi import HTTPException

from backend import pandoc, render
from backend.constants import EXPORT_MAX
from backend.pandoc import problem
from backend.services import cite_export

log = logging.getLogger("typst.export")

FOLDER = Path(__file__).with_name("pandoc_export")
KINDS = ("docx", "tex")
BUDGET_S = 60.0  # for all steps together
HTML_MAX = 40 * 1024 * 1024  # without its pictures. The text of a document is far smaller.
PICTURES_MAX = 500
MISSING = "[Picture could not be converted]"
PACKAGE_RE = re.compile(rb"@preview/([A-Za-z0-9_-]+):(\d+\.\d+\.\d+)")
LAYOUT_RE = re.compile(rb"(?<![\w.-])layout\(")
# Typst's HTML export drops layout(..), which every cetz drawing and many boxes are made of.
LAYOUT = b'#let layout(f) = context if target() == "html" { f((width: 16cm, height: 24cm)) } else { std.layout(f) }\n'
LAYOUT_LOST = "warning: layout was ignored"
HARMLESS = {"flush", "pdf-marker-tag", "v", "h", "pagebreak", "colbreak", "place", "parbreak", "repeat"}  # nothing to read in them
IGNORED_RE = re.compile(r"^warning: (?:`?)([\w.-]+)(?:`?) was ignored during HTML export", re.MULTILINE)
# Every start tag, and scripts and styles as a whole. Typst writes "<" and ">" in both as they are.
TAG_RE = re.compile(rb"""<(?:(script|style)(?:[^>"]++|"[^"]*+")*+>.*?</\1>|[A-Za-z](?:[^>"]++|"[^"]*+")*+>)""", re.DOTALL)
PICTURE_RE = re.compile(rb'<img src="data:image/([\w+.-]+);base64,([^"]*)"([^>]*)>|<svg [^>]*?viewBox="0 0 ([\d.]+) ([\d.]+)"[^>]*>.*?</svg>', re.DOTALL)


# LaTeX's fonts have none of these: spaces of a special width, and marks without a width.
SPACES = dict.fromkeys((*range(0x2000, 0x200B), 0x205F), " ") | {0x2007: "\u00a0", 0x202F: "\u00a0"} | dict.fromkeys((0x200B, 0x2060, 0xFE0E, 0xFE0F, 0xFEFF))


class _Run:
    def __init__(self, root: Path, end: float) -> None:
        self.root, self.end = root, end

    def left(self) -> float:
        left = self.end - time.monotonic()
        if left < 1:
            raise problem(422, "conversion_timeout", "The document takes too long to convert")
        return left

    def typst(self, *args: str) -> str:
        timeout = min(self.left(), render.EXPORT_TIMEOUT)
        try:
            return render._typst_compile(["compile", "--root", ".", *render._font_args(), *args], str(self.root), timeout)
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
    found = [{**d, "file": (d["file"] or "").replace("\\", "/").split("export-doc-")[-1].partition("/")[2] or None} for d in e.detail["diagnostics"]]
    for d in found:
        d["message"] = re.sub(r"\S*export-doc-\w+[\\/]?", "", d["message"])
    first = found[0]
    place = f" ({first['file']}:{first['line']})" if first["file"] else ""
    return HTTPException(422, {"message": f"compile error: {first['message']}{place}"[:500], "diagnostics": found})


def convert(kind: str, main_text: str, files: list[tuple[str, bytes]]) -> dict[str, Any]:
    """{"data", "suffix", "issues"}: issues counts what the reader has to check, by code."""
    pandoc.command()  # a clear error before any work
    issues: Counter[str] = Counter()
    with tempfile.TemporaryDirectory(prefix="export-doc-") as source, tempfile.TemporaryDirectory(prefix="export-doc-") as work:
        end = time.monotonic() + BUDGET_S
        mark = f"x{secrets.token_hex(12)}x"
        page = _html(_Run(Path(source), end), main_text, files, kind == "tex", mark, issues)
        run = _Run(Path(work), end)
        text, images = _pictures(run, page, kind, issues)
        bibliography, keys = _bibliography(text, files, mark, issues) if kind == "tex" else ("", set())
        if language := re.search(rf'<div class="{mark}lang" data-lang="([a-z]+)"></div>', text):
            text = re.sub(rf'<html lang="(?!{language[1]}\b)[^"]*"', f'<html lang="{language[1]}"', text, count=1)
        title = re.search(r"<title>(.*?)</title>", text, re.DOTALL)
        authors = re.search(r'<meta name="authors" content="([^"]*)"', text)
        about = {"title": html.unescape(title[1]) if title else "", "authors": html.unescape(authors[1]) if authors else ""}
        info = {"mark": mark, "images": dict.fromkeys(images, True), "keys": dict.fromkeys(keys, True), "bibliography": bool(bibliography),
                **about, "missing": MISSING}
        (run.root / "input.json").write_text(json.dumps(info), encoding="utf-8")
        (run.root / "input.html").write_text(_marked(text, mark), encoding="utf-8")
        name = f"document.{kind}"
        args = ["-f", "html", "-t", "docx" if kind == "docx" else "latex", "--standalone", "--wrap=none", "--eol=lf", "--lua-filter", str(FOLDER / "main.lua"), "-o", name, "input.html"]
        if kind == "tex":
            numeric = re.search(rf'<span class="{mark}cite"[^>]*>(?:<span[^>]*>.{{0,500}}?</span>)?<a [^>]*>\W*\d', text)
            (run.root / "header.tex").write_text(_biblatex(bool(numeric)) if bibliography else "", encoding="utf-8")
            args[:0] = ["--number-sections", "--syntax-highlighting=none", "--include-in-header", "header.tex", "-V", "geometry:margin=2.5cm"]
        warnings = run.pandoc(*args)
        issues["formula"] += warnings.count("Could not convert TeX math")
        issues.update(json.loads((run.root / "issues.json").read_text(encoding="utf-8")) or {})
        data = (run.root / name).read_bytes()
        if kind == "docx":
            data, suffix = _polish(data, about), "docx"
        else:
            data, suffix = _tex(data, images, run.root, bibliography, issues)
    if len(data) > EXPORT_MAX:
        raise problem(413, "too_large", "Export too large (max 100 MB)")
    return {"data": data, "suffix": suffix, "issues": dict(+issues)}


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
        error, warnings = e, ""
    if error or LAYOUT_LOST in warnings:  # labels in lost content are errors
        packages = _patch_layout(root, folder)
        # Typst gives up on documents that change with every pass. The marks for citations can be one change too many.
        for cites in dict.fromkeys((tex, False)):
            try:
                warnings, error = compile_html(cites, "--package-path", packages), None
                break
            except HTTPException as e:
                error = e
    if error:
        if error.status_code != 422:
            raise error
        run.typst("--format", "pdf", entry, f"{folder}/out.pdf")  # the document's own error comes first
        first = (error.detail.get("diagnostics") or [{}])[0].get("message", "") if isinstance(error.detail, dict) else ""
        raise problem(422, "not_convertible", f"The document can only be exported as PDF, not converted: {first}"[:300]) from error
    issues["left_out"] += sum(name not in HARMLESS for name in IGNORED_RE.findall(warnings))
    out = root / folder / "out.html"
    if out.stat().st_size > EXPORT_MAX:
        raise problem(413, "too_large", "Export too large (max 100 MB)")
    return TAG_RE.sub(_plain_tag, out.read_bytes())


def _plain_tag(m: re.Match[bytes]) -> bytes:
    """So that no search for a tag finds one inside a value or a script."""
    if m[1]:
        return b""
    return b"<" + m[0][1:-1].replace(b"<", b"&lt;").replace(b">", b"&gt;") + b">"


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

    page = PICTURE_RE.sub(picture, page)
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
    text = text.replace("<script", "<x-script").replace("<annotation", "<x-annotation")  # Pandoc takes TeX code from both
    text = re.sub(r'<span id="[^"]*"> </span>(?=<sup role="doc-noteref">)', "", text)
    text = re.sub(r'<sup role="doc-noteref"><a href="#([^"]*)">(.{0,500}?)</a></sup>', rf'<span class="{mark}noteref" data-note="\1">\2</span>', text)
    text = re.sub(r'<sup role="doc-backlink">.{0,500}?</sup>', "", text)
    text = re.sub(rf'<div class="{mark}lang".*?</div>', "", text)
    text = text.translate(SPACES)
    text = re.sub(r"<math\b.*?</math>", lambda m: _math(m[0], mark), text, flags=re.DOTALL)
    text = re.sub(r'<p id="([^"]*)">', r'<p><span id="\1"></span>', text)
    text = re.sub(r'<li id="([^"]*)">', rf'<li><span class="{mark}item" id="\1"></span>', text)
    text = re.sub(r'<pre><code data-lang="([\w+-]*)">', r'<pre class="\1"><code>', text)
    text = text.replace('<section role="doc-endnotes">', f'<div class="{mark}notes">')
    return text.replace('<nav role="doc-toc">', f'<div class="{mark}toc">').replace("</nav>", "</div>")


NUMBER_RE = re.compile(r'(?:<mspace [^>]*/>)?((?:<span id="[^"]*"></span>)*)<span style="display: inline-block">([^<]*\d[^<]*)</span></math>$')


def _math(formula: str, mark: str) -> str:
    """Pandoc reads no formula with HTML inside. Packages such as equate write the number of the line there."""
    if "<span" not in formula and "<div" not in formula and "<img" not in formula:
        return formula
    number = NUMBER_RE.search(formula, max(0, len(formula) - 2000))
    if number:
        formula = formula[:number.start()] + "</math>"
    formula = re.sub(r"<span[^>]*>([^<>]+)</span>", r"<mtext>\1</mtext>", formula)
    formula = re.sub(r"</?(?:span|div|p)\b[^>]*>", "", formula)
    return formula + (f'{number[1]}<span class="{mark}number">{number[2]}</span>' if number else "")


def _bibliography(text: str, files: list[tuple[str, bytes]], mark: str, issues: Counter[str]) -> tuple[str, set[str]]:
    """The cited entries for LaTeX. ("", set()) keeps citations and references as Typst's text, which is always possible."""
    keys = {html.unescape(k) for k in re.findall(rf'<span class="{mark}cite" data-key="([^"]*)"', text)}
    sources = re.findall(rf'<div class="{mark}entry" data-kind="bibliography" data-label(?:="[^"]*")? data-level="(\d)" data-text="([^"]*)"', text)
    if not sources:
        return "", set()
    if not keys and 'role="doc-biblioref"' in text:  # compiled without the marks
        issues["bibliography"] += 1
        return "", set()
    picked = []
    for name in (n for _, names in sources for n in html.unescape(names).split("\n")):
        # The path is relative to a file we do not know: take the file that has the most of the cited keys.
        ending = re.sub(r"^(?:\.{0,2}/)+", "", name)
        found = [d for n, d in files if n == ending or n.endswith("/" + ending)] if ending.lower().endswith(".bib") else []
        if not found:
            break
        picked.append(max(found, key=lambda d: sum(k.encode() in d for k in sorted(keys)[:50])) if len(found) > 1 else found[0])
    else:
        try:
            bibliography = cite_export.cited(picked, keys, everything=any(full == "1" for full, _ in sources))
            return bibliography, keys
        except cite_export.Unusable:
            pass
    issues["bibliography"] += 1
    return "", set()


def _biblatex(numeric: bool) -> str:
    style = "style=numeric-comp,sorting=none" if numeric else "style=authoryear"
    return f"\\usepackage{{csquotes}}\n\\usepackage[backend=biber,{style}]{{biblatex}}\n\\addbibresource{{references.bib}}\n"


def _polish(data: bytes, about: dict[str, str]) -> bytes:
    """What Pandoc has no option for: title and authors as properties only, indented contents, equation numbers in the
    middle of their line."""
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
                part = re.sub(rb'<w:gridCol w:w="792" /><w:gridCol w:w="6336" /><w:gridCol w:w="792" /></w:tblGrid>.*?</w:tbl>', center, part, flags=re.DOTALL)
            target.writestr(entry, part)
    return out.getvalue()


# Latin Modern, the default font, has none of these. LaTeX then leaves the letters out and only says so in its log.
OTHER_SCRIPT_RE = re.compile("[\u0370-\u1cff\u2600-\u27bf\u2e80-\ud7ff\uf900-\ufdff\ufe70-\ufeff\U0001f000-\U0001faff\U00020000-\U0003ffff]")


def _tex(data: bytes, images: list[str], root: Path, bibliography: str, issues: Counter[str]) -> tuple[bytes, str]:
    text = data.decode("utf-8")
    issues["script"] += bool(OTHER_SCRIPT_RE.search(text))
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
