"""Formulas: what Pandoc does not know in them, or would draw differently, becomes something it does."""
from __future__ import annotations

import re

from backend.latex.base import Base
from backend.latex.items import BREAK, Item
from backend.latex.scan import Reader, TooComplex

DEPTH_MAX = 40
MATH = set("equation align gather multline eqnarray flalign alignat displaymath math dmath dgroup IEEEeqnarray empheq mathpar".split())
REFS = {"ref": "number", "eqref": "equation", "pageref": "page", "cref": "full", "Cref": "full", "autoref": "full", "vref": "full", "nameref": "name", "cpageref": "page", "labelcref": "number",
        "subref": "number", "thmref": "full", "figref": "full", "secref": "full", "tabref": "full", "eqnref": "full"}
RELATION_RE = re.compile(r"&\s*(?:\{?([=<>+-]|:=|\\(?:leq?|geq?|leqslant|geqslant|neq?|equiv|approx|sim|simeq|cong|in|to|rightarrow|longrightarrow|Rightarrow|coloneqq|triangleq|propto|ll|gg|mapsto|subset|subseteq|doteq|lesssim|gtrsim|quad))\}?\s*)?&")
SPLIT_RE = re.compile(r"(?<!\\)&(?!\s*\\(?:q?quad|text\{\s))\s*")
BRACE_RE = re.compile(r"\\left\s*\\(?:\{|lbrace)\s*\\begin\{(aligned|gathered|split|matrix|array\}\{\w*)\}((?:(?!\\(?:begin|end)\{(?:aligned|gathered|split|matrix|array)\}).)*)\\end\{(?:aligned|gathered|split|matrix|array)\}\s*\\right\s*\.", re.DOTALL)
TEXT_IN_MATH = re.compile(r"\\(?:rm|bf|it|sf|em|tt|sc|sl|ttfamily|scshape|bfseries|itshape|textrm|textnormal|text|mbox|emph|textit|textbf|textsf|texttt)(?![A-Za-z])\s*|\\(?:quad|qquad|,|;|:)|(?<!\\)[{}~]")
FONTS = {"rm": "mathrm", "bf": "mathbf", "it": "mathit", "cal": "mathcal", "sf": "mathsf", "tt": "mathtt", "mit": "mathit", "bfseries": "mathbf", "itshape": "mathit", "frak": "mathfrak"}
TEXT_FONTS = {"\\emph": "mathit", "\\textit": "mathit", "\\textbf": "mathbf", "\\textsf": "mathsf", "\\texttt": "mathtt", "\\textsc": "mathrm"}
MATH_EMPTY = {"limits", "displaystyle", "textstyle", "scriptstyle", "hfill", "allowbreak", "nobreakspace", "mathstrut", "/", "-", "@", "thinspace", "negthinspace", "!"}
LABEL_RE = re.compile(r"\\label\s*\{([^{}]*)\}")


class Formulas(Base):
    def formula(self, tex: str, display: bool = False, name: str = "", args: str = "") -> str:
        if re.search(r"\\(?:begin\s*\{(?:tikzcd|tikzpicture|CD|picture)\}|xymatrix|tikz)(?![A-Za-z])", tex):
            for label in LABEL_RE.findall(tex):
                self._attach(label)
            return BREAK + self.mark("drawing") + BREAK if display else self.mark("drawing")
        labels = [label.strip() for label in LABEL_RE.findall(tex)]
        if name == "mathpar":
            tex = re.sub(r"\\and(?![A-Za-z])", r"\\quad ", tex)
        tex = LABEL_RE.sub("", tex)
        tags = re.findall(r"\\tag\*?\s*\{((?:[^{}]|\{[^{}]*\})*)\}", tex)
        tex = re.sub(r"\\tag\*?\s*\{(?:[^{}]|\{[^{}]*\})*\}", "", tex)
        tex = self._math(Reader(tex), 0).strip()
        tex = re.sub(r"\\\\\*?(?:\[[^\]\n]*\])?", r"\\\\ ", tex)
        rows = len(re.findall(r"\\\\", re.sub(r"\\begin\{(\w+)\}.*?\\end\{\1\}", "", tex, flags=re.DOTALL))) + 1
        hidden = len(re.findall(r"\\(?:nonumber|notag)(?![A-Za-z])", tex))
        numbered = bool(name) and not name.endswith("*") and name not in ("displaymath", "math", "mathpar") and hidden < (1 if name in ("equation", "multline", "dmath") else rows)
        tex = re.sub(r"\\(?:nonumber|notag)(?![A-Za-z])", "", tex)
        tex = re.sub(r"(?:\s*\\\\\s*)+$", "", re.sub(r"\n\s*\n", "\n", tex))
        if not tex.strip():
            return ""
        if name.rstrip("*") not in ("", "displaymath", "math", "equation", "dmath"):
            env = {"IEEEeqnarray": "eqnarray", "dgroup": "gather", "empheq": "align", "mathpar": "gather"}.get(name.rstrip("*"), name.rstrip("*"))
            tex = RELATION_RE.sub(lambda m: f"& {m[1] or ''} ", tex) if env == "eqnarray" else tex
            tex = f"\\begin{{{env}*}}{args}{tex}\\end{{{env}*}}"
        elif rows > 1:
            tex = f"\\begin{{gathered}}{tex}\\end{{gathered}}"
        tex = self._arrays(tex)
        first = next((label for label in labels if label), "")
        for label in labels:
            if label != first:
                self.alias[label] = first
        item: Item = {"type": "math", "tex": tex, "display": display, "label": first, "numbered": numbered or bool(first), "rows": len(labels) > 1}
        if tags and display:
            item |= {"tag": self._plain(tags[0])}
        # Typst writes one number for the whole formula; `skip` is what the counter still has to move so that later numbers are right
        lines: int = 1 if name in ("", "equation", "multline", "dmath") else rows
        item["count"] = max(0 if tags else 1, lines - hidden - len(tags)) if item["numbered"] else 0
        item["skip"] = item["count"] - 1 if item["numbered"] else 0
        item["rows"] = item["rows"] or item["count"] > 1
        return self.items.inline(item)

    def _arrays(self, tex: str) -> str:
        """Pandoc writes the rows of an array without a frame, which is right only when it is the whole formula."""
        whole = re.fullmatch(r"\\begin\{array\}(\{\w*\})((?:(?!\\(?:begin|end)\{array\}).)*)\\end\{array\}([\s.,;]*)", tex, re.DOTALL)
        if whole:
            return f"\\begin{{array}}{whole[1]}{RELATION_RE.sub(lambda m: f'& {m[1]} ' if m[1] else m[0], whole[2])}{whole[3]}\\end{{array}}"
        tex = BRACE_RE.sub(lambda m: "\\begin{cases}" + self._cases(m[2], m[1] in ("aligned", "split")) + "\\end{cases}", tex)
        tex = re.sub(r"\\begin\{(?:(?:small)?matrix|array\}\{\w*)\}", lambda m: f"\\text{{{self.items.key}m}}\\begin{{pmatrix}}", tex)
        return re.sub(r"\\end\{(?:(?:small)?matrix|array)\}", r"\\end{pmatrix}", tex)

    @staticmethod
    def _cases(rows: str, aligned: bool) -> str:
        """The columns of rows behind a brace. With an empty first column, or with no columns, Pandoc writes no brace that grows."""
        if "\\begin" not in rows:
            rows = re.sub(r"(^|\\\\)\s*&", r"\1 ", rows)
        if not re.search(r"(?<!\\)&", rows):
            return re.sub(r"\\\\(\[[^\]]*\])?", r"& \\\\ ", rows) + " &"
        if "\\begin" in rows:
            return rows
        return re.sub(r"(?<!\\)&\s*&", r"& \\quad ", rows) if aligned else SPLIT_RE.sub(r"&\\quad ", rows)

    def _math(self, r: Reader, depth: int, group: bool = False) -> str:
        """Up to the end of the group: old font switches become commands, other things that Pandoc's reader does not know go."""
        if depth > DEPTH_MAX * 3:
            raise TooComplex
        out: list[str] = []
        font = ""
        while token := r.token():
            if token == "}":
                if group:
                    break
                continue
            if token == "{":
                out.append("{" + self._math(r, depth + 1, True) + "}")
            elif token == "$":
                continue
            elif token[1:] in FONTS and token[0] == "\\":
                out.append(("}" if font else "") + f"\\{FONTS[token[1:]]}{{")
                font = token
            elif token in ("&", "\\\\") and font:
                out.append("}" + token)
                font = ""
            elif token[0] != "\\" or token in ("\\{", "\\}"):
                out.append(token)
            elif token in ("\\S", "\\P"):
                out.append("\\text{\u00a7}" if token == "\\S" else "\\text{\u00b6}")
            elif token[1:] in MATH_EMPTY:
                out.append(" " if token[1:].isalpha() else "")
            elif token in ("\\ensuremath", "\\boldsymbol") and r.peek() == "{":
                r.token()
                out.append(("" if token == "\\ensuremath" else token) + "{" + self._math(r, depth + 1, True) + "}")
            elif token in ("\\text", "\\operatorname"):
                star = "*" if r.star() else ""
                body = r.arg()
                out.append(f"{token}{star}{{{self._math_text(body) if token[1] == 't' else self._math(Reader(body), depth + 1)}}}")
            elif token in TEXT_FONTS:
                body = r.arg()
                math = re.search(r"[\^_]|\\(?!(?:text|emph|it|bf|rm)\w*|[ ,;:%&#$]|\w*[rR]ef\b)", re.sub(r"\$[^$]*\$", "", body))
                out.append(f"\\{TEXT_FONTS[token]}{{{self._math(Reader(body), depth + 1)}}}" if math else f"{'\\textit' if token == '\\emph' else '\\text' if token == '\\textsc' else token}{{{self._math_text(body)}}}")
            elif token == "\\begin":
                out.append(self._math_environment(r, depth))
            elif token == "\\includegraphics":
                r.opt()
                r.arg()
                out.append("\\square ")
            elif token[1:] in REFS:
                out.append(self._math_reference(r.arg(), token == "\\eqref"))
            else:
                out.append(token)
        return "".join(out) + ("}" if font else "")

    def _math_reference(self, label: str, brackets: bool = False) -> str:
        self.items.inline({"type": "ref", "labels": [label.strip()], "form": "number", "in_math": True})
        text = f"\\text{{{self.items.last}}}"
        return f"({text})" if brackets else text

    def _math_text(self, body: str) -> str:
        """Text in a formula. Pandoc's reader for it knows few commands, but formulas between $ signs."""
        out = []
        for n, part in enumerate(re.split(r"(?<!\\)\$", body)):
            if n % 2:
                out.append(f"${self._math(Reader(part), 1)}$")
            else:
                for k, piece in enumerate(re.split(r"\\((?:eq|auto|c)?ref\s*\{[^{}]*)\}", part)):
                    out.append(f"${self._math_reference(piece.partition('{')[2], piece[0] == 'e')}$" if k % 2 else TEXT_IN_MATH.sub(" ", piece).replace("\\textdegree", "\u00b0"))
        return "".join(out)

    def _math_environment(self, r: Reader, depth: int) -> str:
        name = r.arg().strip()
        body = r.environment(name)
        if name in ("minipage", "center", "subequations", "small", "scope"):
            return self._math(Reader(body), depth + 1)
        if name in MATH or name.rstrip("*") in MATH:
            name = "aligned" if name.rstrip("*") not in ("equation", "displaymath", "math") else ""
            return f"\\begin{{{name}}}{self._math(Reader(body), depth + 1)}\\end{{{name}}}" if name else self._math(Reader(body), depth + 1)
        inner = Reader(body)
        args = ""
        if name in ("array", "alignedat", "tabular"):
            inner.opt()
            spec = inner.arg()
            name, args = (name, f"{{{spec}}}") if name == "alignedat" else ("array", "{" + self.columns(spec) + "}")
        elif name in ("aligned", "gathered", "split"):
            inner.opt()
        out = self._math(inner, depth + 1)
        if name.rstrip("*") in ("cases", "dcases", "rcases", "drcases"):
            out = self._cases(out, False)  # Typst leaves no space between the columns
        if name in ("vmatrix", "Vmatrix", "vmatrix*", "Vmatrix*"):
            line = "|" if name[0] == "v" else "\\|"
            return f"\\left{line}\\begin{{matrix}}{out}\\end{{matrix}}\\right{line}"
        name = {"dcases": "cases", "dcases*": "cases", "cases*": "cases", "multlined": "gathered", "pmatrix*": "pmatrix", "bmatrix*": "bmatrix"}.get(name, name)
        return f"\\begin{{{name}}}{args}{out}\\end{{{name}}}"
