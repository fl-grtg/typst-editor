"""LaTeX in a file import: which file is the document, and what of the archive stays in the project."""
from __future__ import annotations

import json
import posixpath
import re
from collections.abc import Callable
from pathlib import PurePosixPath
from typing import Any

SOURCES = {".tex", ".ltx", ".sty", ".cls", ".bib", ".bbl", ".tikz", ".def", ".cfg"}  # what the conversion reads as text
# Files that only LaTeX needs, and what it writes. They do not come into the project.
_LATEX = SOURCES - {".bib"} | set(".bst .bbx .cbx .lbx .clo .fd .dtx .ins .aux .log .out .toc .lof .lot .blg .bcf .fls .fdb_latexmk .gls .glo .ist .idx .ind .ilg .nav .snm .vrb .spl".split())
_LATEX_NAMES = {"latexmkrc", ".latexmkrc", "00readme", "00readme.json", "00readme.xxx", "makefile"}
READ_MAX = 8 * 1024 * 1024  # of LaTeX text, for the choice of the main file

# These run in the app, on hostile text: no two neighbours may match the same characters.
_COMMENT_RE = re.compile(r"(?m)(?<!\\)%.*$")
_CLASS_RE = re.compile(r"\\document(?:class|style)\s*(?:\[[^\]]{0,500}\]\s*)?\{\s*([\w-]+)")
_INPUT_RE = re.compile(r"\\(?:input|include|subfile|subfileinclude|subimport\s*\{[^{}]*\}|import\s*\{[^{}]*\})\s*\{([^{}]{1,300})\}")
_ROOT_RE = re.compile(r"(?im)^[ \t]*%[ \t]*![ \t]*TEX\s+root\s*=\s*(\S+)")
_TOP_RE = re.compile(r"(?<![\w./-])([\w./-]{1,200})\s+toplevelfile")
_DEFAULT_RE = re.compile(r"@default_files\s*=\s*\(\s*['\"]([^'\"]+)")


def decode(data: bytes) -> str:
    """Old sources are often not UTF-8. Any bytes are valid in the second encoding."""
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("latin-1")


def is_source(name: str) -> bool:
    return PurePosixPath(name).suffix.lower() in SOURCES


def _top_files(text: str) -> list[str]:
    """arXiv's 00README: "paper.tex toplevelfile", or JSON."""
    try:
        return [str(s["filename"]) for s in json.loads(text)["sources"] if s.get("usage") == "toplevel"]
    except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
        return _TOP_RE.findall(text)


def documents(names: list[str], read: Callable[[str], str]) -> list[str]:
    """The files that can be the document. More than one only if it is really unclear."""
    texts, size = {}, 0
    for name in names:
        if PurePosixPath(name).suffix.lower() in (".tex", ".ltx") and size < READ_MAX:
            texts[name] = read(name)
            size += len(texts[name])
    plain = {n: _COMMENT_RE.sub("", t) for n, t in texts.items()}
    classes = {n: m[1] for n, t in plain.items() if (m := _CLASS_RE.search(t)) and m[1] not in ("subfiles", "standalone")}
    found = sorted((n for n in classes if "\\begin{document}" in plain[n]), key=lambda n: (n.count("/"), n)) or sorted(classes)

    def named(target: str, folder: str = "") -> str:
        path = posixpath.normpath(posixpath.join(folder, target.strip()))
        return path if path in classes else path + ".tex"

    included = {named(m, posixpath.dirname(n)) for n, t in plain.items() for m in _INPUT_RE.findall(t)}
    roots = {named(m, posixpath.dirname(n)) for n, t in texts.items() for m in _ROOT_RE.findall(t[:2000])}
    for name in names:
        base = posixpath.basename(name).lower()
        if base in ("latexmkrc", ".latexmkrc"):
            roots |= {named(m, posixpath.dirname(name)) for m in _DEFAULT_RE.findall(read(name)[:20000])}
        elif base.startswith("00readme"):
            roots |= {named(m, posixpath.dirname(name)) for m in _top_files(read(name)[:20000])}
    built = {posixpath.splitext(n)[0] + ".tex" for n in names if n.endswith(".bbl")}
    top = min((n.count("/") for n in found), default=0)
    rules: list[Callable[[str], bool]] = [
        lambda n: n not in included, lambda n: n in roots, lambda n: n.count("/") == top,
        lambda n: posixpath.basename(n).lower() == "main.tex", lambda n: n in built,
    ]
    for rule in rules:
        if len(found) > 1:
            found = [n for n in found if rule(n)] or found
    return found


def job(main: str, files: list[tuple[str, bytes]], usable: Callable[[str, bytes], bool]) -> tuple[dict[str, str], dict[str, bool]]:
    """(the LaTeX texts, all other files and whether Typst can show them as a picture)"""
    texts = {n: decode(d) for n, d in files if is_source(n) or n == main}
    return texts, {n: usable(n, d) for n, d in files if n not in texts}


def kept(files: list[tuple[str, bytes]], main: str, result: dict[str, Any]) -> list[tuple[str, bytes]]:
    """What stays in the project: pictures and other files, not the LaTeX sources and the .bib files that were cleaned."""
    gone = set(result["sources"]) | {main}
    return [(n, d) for n, d in files if n not in gone and PurePosixPath(n).suffix.lower() not in _LATEX and posixpath.basename(n).lower() not in _LATEX_NAMES]
