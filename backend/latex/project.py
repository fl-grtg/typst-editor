"""The child process of the LaTeX import: a JSON job on stdin, {"tex", "items", "bibliography", ...} on stdout.

backend/convert_tex.py starts it with limits for time and memory. It opens no files: every text it can use is in the job."""
from __future__ import annotations

import json
import posixpath
import re
import sys
from pathlib import Path
from typing import Any

if __name__ == "__main__":  # started with -I: the search path has neither this folder nor the current one
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from backend.latex.bibliography import bibliography
from backend.latex.macros import ARGUMENTS, BUILTIN, PROTECTED, Expander, Files
from backend.latex.rewrite import BREAK, Items, Rewriter
from backend.latex.scan import TooComplex
from backend.latex.words import words

TOO_COMPLEX = 3  # exit code
AUTHOR_YEAR = re.compile(r"apa|plainnat|abbrvnat|authoryear|agsm|chicago|harvard|aer|econ|mnras|aasjournal|apj|informs|iclr|icml|acl|natbib|authordate|elsarticle-harv|cas-model2|alph", re.IGNORECASE)


def rewrite(job: dict[str, Any]) -> dict[str, Any]:
    items = Items(job["key"])
    main, texts = job["main"], job["texts"]
    folder = posixpath.dirname(main)
    unwrap = [name for name in job.get("unwrap", []) if name not in BUILTIN and name not in PROTECTED and name not in ARGUMENTS]  # formulas need theirs
    rewriter: Rewriter

    def missing(name: str) -> str:
        return items.inline({"type": "mark", "kind": "file", "text": posixpath.basename(name.strip())[:200]})

    files = Files(texts, folder, missing)
    expander = Expander(files, lambda text, language, block: rewriter.code(text, language, block))
    rewriter = Rewriter(expander, job["pictures"], items)
    expander.macros |= {name: (["m"], "#1") for name in unwrap}
    source = files.joined(main)
    text = expander.expand(source)
    head, begin, body = text.partition("\\begin{document}")
    if not begin:
        head, body = "", text
    body = body.partition("\\end{document}")[0]
    if re.search(r"\\chapter(?![A-Za-z])", body):
        items.seen.add("chapter")
    rewriter.text(head)
    body = rewriter.text(body)
    front, own = rewriter.front, words(expander.language)
    lines = [f"\\{'subtitle' if n else 'title'}{{{title}}}" for n, title in enumerate(front["title"][:1] + front["subtitle"][:1])]
    if front["author"]:
        lines.append("\\author{" + " \\and ".join(front["author"][:200]) + "}")
    about = [*dict.fromkeys(front["affiliation"]), *front["date"][:1]]
    if about:
        lines.append("\\date{" + " \\\\\n".join(re.sub(r"\n\s*\n", "\n", line) for line in about[:200]) + "}")
    start = ("\\begin{abstract}" + BREAK.join(front["abstract"]) + "\\end{abstract}" + BREAK) if front["abstract"] else ""
    if front["keywords"]:
        start += f"\\textbf{{{own['keywords']}:}} " + ", ".join(front["keywords"]) + BREAK

    named = [files.find(s, suffix=".bib") for s in rewriter.sources]
    bibs = [n for n in named if n] or [n for n in texts if n.endswith(".bib")]
    stem = posixpath.splitext(main)[0]
    lists = sorted((n for n in texts if n.endswith(".bbl")), key=lambda n: (n != stem + ".bbl", n))
    names = {key: re.sub(r"[^\w:.+/-]+", "-", key).strip("-.:/") or f"source-{n}" for n, key in enumerate(rewriter.cited)}
    text_of_bibs, known = bibliography(rewriter.cited, names, [texts[n] for n in dict.fromkeys(bibs)], [*rewriter.bibliography, *(texts[n] for n in lists)])
    within = expander.within.get("equation") or ("chapter" if rewriter.has_chapters else "")
    style = rewriter.style or expander.cite_style
    author_year = bool(AUTHOR_YEAR.search(style)) or not style and bool(re.search(r"\\(?:citet|textcite|parencite)(?![A-Za-z])", text))
    return {
        "tex": "\\documentclass{article}\n" + "\n".join(lines) + "\n\\begin{document}\n" + start + body + "\n\\end{document}\n",
        "items": items.list, "issues": items.issues, "alias": rewriter.alias, "numbers": rewriter.numbers, "cites": {v: names.get(k, k) for k, v in items.keys.items()},
        "known": sorted({names[k] for k in known}), "everything": "*" in rewriter.cited and bool(text_of_bibs), "bibliography": text_of_bibs, "style": "apa" if author_year else "ieee", "lang": expander.language, "words": own,
        "within": rewriter._level(within), "chapters": "chapter" in items.seen, "sources": bibs,
    }


def main() -> None:
    sys.setrecursionlimit(4000)
    try:
        json.dump(rewrite(json.load(sys.stdin)), sys.stdout)
    except (TooComplex, RecursionError, MemoryError):
        sys.exit(TOO_COMPLEX)


if __name__ == "__main__":
    main()
