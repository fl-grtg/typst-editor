"""LaTeX import in the compiler worker: a LaTeX project in, one Typst document with a clean .bib file out.

1. backend/latex joins the files, expands macros and rewrites what Pandoc would lose, in a process of its own with
   the limits of backend/pandoc.py.
2. Pandoc and pandoc_filter/ write the Typst, as for Word and Markdown.
3. Typst compiles it. What still fails is replaced by a visible mark, so that the document opens.
"""
from __future__ import annotations

import json
import logging
import posixpath
import re
import secrets
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path
from typing import Any

from fastapi import HTTPException

from backend import pandoc, render
from backend.constants import MAX_TXT
from backend.convert import FILTER
from backend.pandoc import problem

log = logging.getLogger("typst.import")

BUDGET_S = 50.0  # for all steps, less than render.CONVERT_TIMEOUT
STEP_S = 20.0
ROUNDS = 8  # compile and repair
WORKER = Path(__file__).with_name("latex") / "project.py"
TOO_COMPLEX = 3  # exit code of project.py
MARKS = {
    "en": {"drawing": "Drawing not converted", "picture": "Picture not converted", "file": "File missing", "formula": "Formula not converted", "source": "Source missing",
           "reference": "Reference missing", "table": "Table not converted", "part": "Not converted"},
    "de": {"drawing": "Zeichnung nicht umgewandelt", "picture": "Bild nicht umgewandelt", "file": "Datei fehlt", "formula": "Formel nicht umgewandelt", "source": "Quelle fehlt",
           "reference": "Verweis fehlt", "table": "Tabelle nicht umgewandelt", "part": "Nicht umgewandelt"},
    "es": {"drawing": "Dibujo no convertido", "picture": "Imagen no convertida", "file": "Falta el archivo", "formula": "Fórmula no convertida", "source": "Falta la fuente",
           "reference": "Falta la referencia", "table": "Tabla no convertida", "part": "No convertido"},
    "fr": {"drawing": "Dessin non converti", "picture": "Image non convertie", "file": "Fichier manquant", "formula": "Formule non convertie", "source": "Source manquante",
           "reference": "Référence manquante", "table": "Tableau non converti", "part": "Non converti"},
    "it": {"drawing": "Disegno non convertito", "picture": "Immagine non convertita", "file": "File mancante", "formula": "Formula non convertita", "source": "Fonte mancante",
           "reference": "Riferimento mancante", "table": "Tabella non convertita", "part": "Non convertito"},
    "nl": {"drawing": "Tekening niet omgezet", "picture": "Afbeelding niet omgezet", "file": "Bestand ontbreekt", "formula": "Formule niet omgezet", "source": "Bron ontbreekt",
           "reference": "Verwijzing ontbreekt", "table": "Tabel niet omgezet", "part": "Niet omgezet"},
    "pl": {"drawing": "Rysunek nieprzekonwertowany", "picture": "Obraz nieprzekonwertowany", "file": "Brak pliku", "formula": "Wzór nieprzekonwertowany", "source": "Brak źródła",
           "reference": "Brak odsyłacza", "table": "Tabela nieprzekonwertowana", "part": "Nieprzekonwertowane"},
}
TODO = "// Search for #todo to find the places that could not be converted.\n#let todo(body) = highlight(fill: rgb(\"#ffe08a\"), body)\n"
REF_RE = re.compile(r"#ref\(<[^<>]*>, supplement: none\)")
ENTRY_RE = re.compile(r"^@\w+\{([^,\s]+),\n.*?\n\}\n", re.DOTALL | re.MULTILINE)


def convert(main: str, texts: dict[str, str], pictures: dict[str, bool], files: list[tuple[str, bytes]], lang: str, bib_name: str) -> dict[str, Any]:
    """`texts`: the LaTeX files by path. `pictures`: whether Typst can show it. `files`: what the document may use.
    {"text", "bibliography", "issues", "marks", "sources"}: `sources` are the .bib files that `bibliography` replaces."""
    pandoc.command()  # a clear error before any work
    end = time.monotonic() + BUDGET_S
    names = MARKS.get(lang, MARKS["en"])
    with tempfile.TemporaryDirectory(prefix="import-") as work:
        root = Path(work)
        document, out = _document(root, {"main": main, "texts": texts, "pictures": pictures}, names, bib_name, end)
    issues = Counter({k: v for k, v in (out["issues"] or {}).items() if v})
    with tempfile.TemporaryDirectory(prefix="import-") as tmp:
        repair = _Repair(Path(tmp), main, document, out, names, bib_name, end)
        render._write_root(repair.root, "", [(posixpath.join(posixpath.dirname(main), "__doc__.typ"), b""), *files])
        issues.update(repair.run())
    text = repair.text()[0]
    if repair.marks:
        text = TODO + text
    if len(text.encode()) > MAX_TXT:
        raise problem(413, "document_too_long", "The converted document is longer than a document can be")
    return {"text": text, "bibliography": repair.bibliography, "issues": dict(+issues), "marks": repair.marks, "sources": out["sources"]}


def _left(end: float) -> float:
    left = end - time.monotonic()
    if left < 1:
        raise problem(422, "conversion_timeout", "The file takes too long to convert")
    return min(left, STEP_S)


def _document(root: Path, job: dict[str, Any], names: dict[str, str], bib_name: str, end: float) -> tuple[str, dict[str, Any]]:
    """The Typst text with a placeholder for each formula and picture, and the output of the filter."""
    unwrap: list[str] = []
    while True:
        key = f"x{secrets.token_hex(12)}i"
        (root / "job.json").write_text(json.dumps({**job, "key": key, "unwrap": unwrap}), encoding="utf-8")
        with render._compile_slot():
            code = pandoc.limited([sys.executable, "-I", str(WORKER)], root, _left(end), root / "job.json", root / "tex.json")
        if code:
            log.log(logging.INFO if code == TOO_COMPLEX or code < 0 else logging.WARNING, "latex rewrite exit %d: %s", code, (root / "stderr.txt").read_bytes()[-2000:].decode("utf-8", "replace"))
            raise problem(422, "too_complex", "The file needs too much memory or time to convert")
        tex = json.loads((root / "tex.json").read_text(encoding="utf-8"))
        info = {"kind": "latex", "mark": f"x{secrets.token_hex(12)}x", "key": key, "folder": posixpath.dirname(job["main"]), "files": {}, "keys": dict.fromkeys(tex["known"], True),
                "bibliography": f'"{bib_name}"' if tex["known"] or tex["everything"] else "", "bib_name": bib_name, "marks": names,
                **{k: tex[k] for k in ("items", "alias", "numbers", "cites", "style", "lang", "words", "within", "chapters")}}
        (root / "input.json").write_text(json.dumps(info), encoding="utf-8")
        (root / "input.tex").write_text(tex["tex"], encoding="utf-8")
        with render._compile_slot():
            pandoc.run(["-f", "latex", "-t", "typst+smart", "--wrap=none", "--quiet", "--log", "log.json", "--lua-filter", str(FILTER), "-o", "main.typ", "input.tex"], root, _left(end))
        skipped, lost = _skipped(json.loads((root / "log.json").read_text(encoding="utf-8")))
        if unwrap or not skipped:
            break
        unwrap = skipped
    out = json.loads((root / "output.json").read_text(encoding="utf-8"))
    issues = {**tex["issues"], **(out["issues"] or {})}
    issues["command"] = len(lost)  # names of commands, not places
    out |= {"bibliography": tex["bibliography"], "sources": tex["sources"], "mark": info["mark"], "issues": issues}
    return (root / "main.typ").read_text(encoding="utf-8"), out


# Commands without any text of their own: layout, settings, counters.
LAYOUT_RE = re.compile(r"set[A-Z]\w*|\w*(?:break|skip|space|spacing|setup|style|size|strut|rule|section|toc|index|reset\w*|penalty|stretch|sep|width|height|indent|align\w*|float\w*|color|options|config\w*|anchor|marks?|numbers?|"
                       r"selectfont|sc|dn|up|penalties|language|counter|thref|layout|geometry|raggedright|fill|kern|glue|box|group|par|on|off|begin|end)", re.IGNORECASE)
SETTING_RE = re.compile(r"\s*(?:-?[\d.,]+\s*(?:pt|em|ex|cm|mm|in|bp|pc|sp|dd|\\[A-Za-z]+)|[\w-]+\s*=.*|\\\w+)?\s*\}?\s*", re.DOTALL)


def _skipped(log_: list[dict[str, Any]]) -> tuple[list[str], list[str]]:
    """Commands that Pandoc does not know and left out: those with something in their braces, and all others that can stand for text."""
    texts, others = set(), set()
    for entry in log_:
        m = re.match(r"\\([A-Za-z@]+)\*?(?:\[[^\]]*\])?(\{(.*))?", entry.get("contents", ""), re.DOTALL) if entry.get("type") == "SkippedContent" else None
        if not m or LAYOUT_RE.fullmatch(m[1]):
            continue
        if not m[2]:
            others.add(m[1])
        elif not SETTING_RE.fullmatch(m[3]):
            texts.add(m[1])
    return sorted(texts)[:200], sorted(others | texts)


def _quoted(text: str) -> str:
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"').replace("\r", " ").replace("\n", " ") + '"'


class _Repair:
    def __init__(self, root: Path, main: str, template: str, out: dict[str, Any], names: dict[str, str], bib_name: str, end: float) -> None:
        self.root, self.end, self.names = root, end, names
        folder = posixpath.dirname(main)
        self.main, self.probe, self.bib = (posixpath.join(folder, n) for n in ("__doc__.typ", f"{out['mark']}.typ", bib_name))
        self.template, self.pieces = template, out["pieces"] or []
        self.bibliography, self.marks = out["bibliography"], out["marks"]
        self.place = re.compile(rf"(image\()?{out['mark']}p(\d+);(?(1)\))")
        self.broken: set[int] = set()
        self.probed = False

    def _piece(self, m: re.Match[str]) -> str:
        n = int(m[2])
        piece = self.pieces[n - 1]
        if n not in self.broken:
            return f"image({piece['text']})" if m[1] else piece["text"]
        if piece["kind"] == "image":
            return f"todo[{self.names['picture']}: #raw({_quoted(piece['source'])})]"
        mark = f"#todo[{self.names['formula']}: #raw({_quoted(piece['source'][:2000])})]"
        return f"#box(width: 85%)[{mark}]" if piece["kind"] == "display" else mark

    def text(self) -> tuple[str, list[tuple[int, int, int, int, int]]]:
        """The document, and for each piece where it starts and ends in it and in the template, and its number."""
        out, places, at, size = [], [], 0, 0
        for m in self.place.finditer(self.template):
            before, piece = self.template[at:m.start()], self._piece(m)
            size += len(before)
            places.append((size, size + len(piece), m.start(), m.end(), int(m[2])))
            size += len(piece)
            out += [before, piece]
            at = m.end()
        return "".join([*out, self.template[at:]]), places

    def _compile(self, path: str, text: str) -> list[dict[str, Any]]:
        (self.root / path).parent.mkdir(parents=True, exist_ok=True)
        (self.root / path).write_text(text, encoding="utf-8")
        (self.root / self.bib).write_text(self.bibliography, encoding="utf-8")
        _left(self.end)
        try:
            render._typst_compile(["compile", "--root", ".", *render._font_args(), "--format", "pdf", path, "out.pdf"], str(self.root), self.end)
        except HTTPException as e:
            if e.status_code == 422 and isinstance(e.detail, dict) and e.detail.get("diagnostics"):
                return e.detail["diagnostics"]
            raise
        return []

    def run(self) -> dict[str, int]:
        """Compile, replace what fails, compile again. Returns the issues found on the way."""
        issues: Counter[str] = Counter()
        try:
            for _ in range(ROUNDS):
                text, places = self.text()
                errors = self._compile(self.main, TODO + text)
                log.debug("%s", errors)
                if not errors:
                    return issues
                if not self.probed:
                    self.probed = True
                    if self._probe(issues):
                        continue
                if not self._replace(errors, text, places, issues):
                    break
            issues["typst_error"] += len(errors)
        except HTTPException as e:
            if e.status_code == 503:
                raise
            log.info("imported LaTeX not checked: %s", str(e.detail)[:300])
            issues["not_checked"] += 1
        return issues

    def _probe(self, issues: Counter[str]) -> bool:
        """Try every formula, picture and source on its own. An error in a context does not stop Typst, so one run finds all."""
        lines = [f"#context image({p['text']})" if p["kind"] == "image" else f"#context eval({_quoted('$' + REF_RE.sub('x', p['text']) + '$')}, mode: \"markup\")" for p in self.pieces]
        entries = list(ENTRY_RE.finditer(self.bibliography))
        lines += [f"#context {{ let _ = bibliography(bytes({_quoted(m[0])})) }}" for m in entries]
        found = {e["line"] for e in self._compile(self.probe, "\n".join(lines)) if e["line"]}
        for n in found:
            if n <= len(self.pieces):
                self.broken.add(n)
                self.marks += 1
                issues["image_format" if self.pieces[n - 1]["kind"] == "image" else "formula"] += 1
        bad = [entries[n - 1 - len(self.pieces)] for n in sorted(found) if len(self.pieces) < n <= len(lines)]
        for m in bad:  # keep at least the title
            title = re.search(r"^  title = \{(.*)\},?$", m[0], re.MULTILINE)
            plain = re.sub(r"[\\{}$]", "", title[1] if title else m[1])
            self.bibliography = self.bibliography.replace(m[0], f"@misc{{{m[1]},\n  title = {{{plain}}}\n}}\n")
            issues["source_reduced"] += 1
        return bool(found)

    def _replace(self, errors: list[dict[str, Any]], text: str, places: list[tuple[int, int, int, int, int]], issues: Counter[str]) -> bool:
        """A mark for a reference without a target, or for the paragraph with the error."""
        starts = [0]
        for line in (TODO + text).split("\n"):
            starts.append(starts[-1] + len(line) + 1)
        cuts: dict[int, tuple[int, str, str]] = {}
        for error in errors:
            if not error["line"] or not (error["file"] or "").endswith("__doc__.typ") or error["line"] >= len(starts):
                continue
            at = starts[error["line"] - 1] + (error["col"] or 1) - 1 - len(TODO)
            if at < 0:
                continue
            inside = next((p for p in places if p[0] <= at < p[1]), None)
            if inside and inside[4] not in self.broken:
                self.broken.add(inside[4])
                self.marks += 1
                issues["formula"] += 1
                return True
            moved = at
            for p in places:
                if p[1] <= at:
                    moved = p[3] + at - p[1]
            reference = next((m for m in re.finditer(r"#(?:ref|link)\(<([^<>]*)>[^()]*\)(?:\[[^\[\]]*\])?;?|@([\w:.-]*\w)", self.template[max(0, moved - 200):moved + 200])
                              if m.start() <= moved - max(0, moved - 200) <= m.end()), None)
            if reference:
                start = max(0, moved - 200) + reference.start()
                cuts[start] = (start + len(reference[0]), f"#todo[{self.names['reference']}];", "reference")
                continue
            start = self.template.rfind("\n\n", 0, moved) + 2
            stop = self.template.find("\n\n", moved)
            stop = len(self.template) if stop < 0 else stop
            if start < 2 or self.template.startswith("#let", start):  # our own first lines
                continue
            part = self.place.sub("", self.template[start:stop])
            cuts[start] = (stop, f"#todo[{self.names['part']}: #raw({_quoted(part[:4000])})]", "raw_code")
        last = len(self.template) + 1
        for start in sorted(cuts, reverse=True):
            stop, mark, issue = cuts[start]
            if stop <= last:
                self.template = self.template[:start] + mark + self.template[stop:]
                self.marks += 1
                issues[issue] += 1
                last = start
        return bool(cuts)
