"""Pseudo-code of the algorithmic, algpseudocode and algorithm2e packages as indented lines."""
from __future__ import annotations

import re
from collections.abc import Callable

from backend.latex.scan import Reader

OPEN = {"if": "if", "for": "for", "forall": "for all", "foreach": "for each", "while": "while", "loop": "loop", "repeat": "repeat", "function": "function", "procedure": "procedure"}
WORDS = {"require": "Input:", "ensure": "Output:", "input": "Input:", "output": "Output:", "kwin": "Input:", "kwout": "Output:", "kwdata": "Data:", "kwresult": "Result:", "kwinput": "Input:",
         "kwoutput": "Output:", "return": "return", "kwret": "return", "print": "print", "and": "and", "or": "or", "not": "not", "to": "to", "true": "true", "false": "false", "globals": "global"}
GONE = {"setalgolined", "dontprintsemicolon", "linesnumbered", "algsetup", "setalgonoline", "setkwinout", "setkwinput", "setkwfunction", "setkwprog", "setkw", "setkwdata", "setkwcomment", "setkwrepeat",
        "algrenewcommand", "algnewcommand", "algorithmicindent", "setalcapskip", "incmargin", "decmargin", "nllabel", "lnl", "setnlsty", "indm", "indp", "nl", "vline"}
COMMENTS = {"comment", "tcp", "tcc", "tcl", "linecomment"}
DEPTH_MAX = 20
_WORD_RE = re.compile(r"\\(KwTo|KwAnd|KwOr|And|AND|Or|OR|Not|NOT|To|TO|True|TRUE|False|FALSE)(?![A-Za-z])\s*")  # also inside a condition


def pseudo_code(body: str, text: Callable[[str], str]) -> list[tuple[int, str]]:
    """(indent, LaTeX text) of each line. `text` rewrites a piece of normal text."""
    lines: list[tuple[int, str]] = []
    now: list[str] = []

    def end(indent: int) -> None:
        line = re.sub(r"\s+", " ", text("".join(now))).strip()
        now.clear()
        if line:
            lines.append((min(max(indent, 0), DEPTH_MAX), line))

    def read(r: Reader, indent: int, depth: int) -> int:
        while token := r.token():
            name = token[1:].lower() if token[0] == "\\" else ""
            if token in ("\\\\", "\\;"):
                r.opt() if token == "\\\\" else None
                end(indent)
            elif name in GONE:
                r.star()
                while r.peek() == "{":
                    r.arg()
            elif name in ("state", "statex", "lstate"):
                end(indent)
            elif name in COMMENTS:
                r.star()
                r.opt()
                now.append(" $\\triangleright$ " + r.arg())
            elif name in ("else", "elsif", "elseif", "uelse", "uelseif", "lelse"):
                end(indent)
                condition = r.arg() + " " if name not in ("else", "uelse", "lelse") else ""
                now.append("\\textbf{else" + (" if} " if condition else "} ") + condition)
                if r.peek() == "{" and depth >= 0:
                    inner = r.arg()
                    end(indent)
                    read(Reader(inner), indent + 1, depth + 1)
                    end(indent + 1)
                else:
                    end(indent - 1)
            elif name == "eif":
                condition, first, second = r.arg(), r.arg(), r.arg()
                r.push(f"\\If{{{condition}}}{{{first}}}\\Else{{{second}}}")
            elif name == "until":
                end(indent)
                indent -= 1
                now.append("\\textbf{until} " + r.arg())
                end(indent)
            elif re.fullmatch(r"[ul]?(?:" + "|".join(OPEN) + ")", name) and token != "\\for{}":
                end(indent)
                word = OPEN.get(name) or OPEN[name[1:]]
                parts = [r.arg()] if word != "loop" and (r.peek() == "{" or word != "repeat") else []
                if word in ("function", "procedure") and r.peek() == "{":
                    parts.append("(" + r.arg() + ")")
                now.append(f"\\textbf{{{word}}} " + "".join(parts))
                if r.peek() == "{" and depth < DEPTH_MAX and word not in ("function", "procedure"):  # algorithm2e: the block is an argument
                    inner = r.arg()
                    end(indent)
                    read(Reader(inner), indent + 1, depth + 1)
                    end(indent + 1)
                else:
                    r.opt()
                    end(indent)
                    indent += 1
            elif re.fullmatch(r"end(?:if|for|while|loop|function|procedure|forall|foreach)", name):
                end(indent)
                indent -= 1
            elif name == "call":
                now.append(f"\\textsc{{{r.arg()}}}({r.arg()})")
            elif name in WORDS and token not in ("\\to", "\\not"):
                if WORDS[name][0].isupper():
                    end(indent)
                now.append(f"\\textbf{{{WORDS[name]}}} ")
                if r.peek() == "{" and name.startswith("kw"):
                    now.append(r.arg())
                    end(indent)
            else:
                now.append(token)
        end(indent)
        return indent

    read(Reader(_WORD_RE.sub(lambda m: f"\\textbf{{{m[1][2:].lower() if m[1].startswith('Kw') else m[1].lower()}}} ", body)), 0, 0)
    return lines
