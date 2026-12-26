"""Tables: what Pandoc needs to read every cell."""
from __future__ import annotations

import re

from backend.latex.base import Base
from backend.latex.items import BREAK, Item
from backend.latex.scan import TOKEN, Reader, TooComplex

TABLES = {"tabular": "os", "tabular*": "mos", "tabularx": "mos", "tabulary": "mos", "longtable": "os", "tabu": "s", "longtabu": "s", "supertabular": "s", "xltabular": "mos", "NiceTabular": "s", "tblr": "os"}

_RULE_RE = re.compile(r"\\(?:vrule|hskip|kern|rule|color|raise)")  # lines and space between columns


class Tables(Base):
    def columns(self, spec: str) -> str:
        """Only l, c and r: Pandoc loses the table when it does not know a column type."""
        r, out = Reader(re.sub(r"\[[^\[\]]*\]", "", spec)), ""  # S[table-format=2.1]
        while (token := r.token()) and len(out) < 200:
            for c in token if token[0] not in "\\{" else "":
                if c in "lcrLCR":
                    out += c.lower()
                elif c in "pmbXYZSDJPMBQWw":
                    out += {"S": "r", "D": "r"}.get(c, "l")
            if token[0] == "{":
                r.group()
            elif token.endswith("*") and r.peek() == "{":
                times, inner = r.arg(), self.columns(r.arg())
                out += inner * (min(int(times), 100) if times.strip().isdigit() else 1)
        return out[:200] or "l"

    @staticmethod
    def _around(spec: str) -> list[tuple[str, str]]:
        """What >{...}, <{...} and @{...} write into every cell of a column: (before, after)."""
        r, out, before = Reader(re.sub(r"\[[^\[\]]*\]", "", spec)), [], ""  # type: ignore[var-annotated]
        while (token := r.token()) and len(out) < 200:
            for c in token if token[0] not in "\\{" else "":
                if c in "lcrLCRpmbXYZSDJPMBQWw":
                    out.append((before, ""))
                    before = ""
            if token[-1] == "*" and r.peek() == "{":
                times, inner = r.arg(), Tables._around(r.arg())
                out += inner * (min(int(times), 100) if times.strip().isdigit() else 1)
            elif token[-1] in "><@!" and r.peek() == "{":
                text = r.arg()
                if token[-1] == ">":
                    before = "".join(re.findall(r"\$|\\(?:bfseries|itshape|ttfamily|scshape)(?![A-Za-z])", text))
                elif out and (token[-1] == "<" and "$" in text or not _RULE_RE.search(text) and re.search(r"[^\W_]|%|/|:|\u00b0|\u2013|--", re.sub(r"\\[A-Za-z]+\s*(?:\{[^{}]*\})?", "", text))):
                    out[-1] = (out[-1][0], out[-1][1] + text)
            elif token[0] == "{":
                r.group()
        return out

    @staticmethod
    def _decorated(body: str, around: list[tuple[str, str]]) -> str:
        out, cell, column, depth = [], "", 0, 0

        def close() -> str:
            before, after = around[column] if column < len(around) else ("", "")
            head = re.match(r"(?:\s|\\(?:hline|toprule|midrule|bottomrule|addlinespace|cline\s*\{[^{}]*\}|cmidrule\s*(?:\([^()]*\))?\s*\{[^{}]*\})(?:\[[^\]]*\])?)*", cell)
            lines, text = cell[:head.end()], cell[head.end():].strip()  # type: ignore[union-attr]
            if not text or not (before or after) or re.match(r"\\(?:multicolumn|caption|label|end)", text):
                return cell
            return f"{lines}{before}{' ' if before[-1:].isalpha() else ''}{text}{after} "

        for m in TOKEN.finditer(body):
            token = m[0]
            depth += {"{": 1, "}": -1, "\\begin": 1, "\\end": -1}.get(token, 0)
            if depth == 0 and token in ("&", "\\\\"):
                out += [close(), token]
                cell, column = "", column + 1 if token == "&" else 0
            else:
                cell += token
        return "".join([*out, close()])

    def _table(self, name: str, r: Reader) -> str:
        if name.startswith(("tabu", "longtabu")) and not name.startswith("tabul") and r.peek(3) in (" to", " sp", "to ", "to\\"):
            while r.peek() not in ("{", ""):
                r.token()
        args = self.x._args([{"s": "m"}.get(c, c) for c in TABLES[name]], r)
        body = r.environment(name)
        if self.cells > 3:
            raise TooComplex
        if name == "tblr" and "=" in args[-1]:  # \\begin{tblr}{colspec={ll}, hlines}
            m = re.search(r"colspec\s*=\s*(\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}|[A-Za-z|]+)", args[-1])
            args[-1] = re.sub(r"^\{(.*)\}$", r"\1", m[1], flags=re.DOTALL) if m else ""
        around = self._around(args[-1])
        if any(a != ("", "") for a in around):
            body = self._decorated(body, around)
        if name == "tblr" and "&" in args[-1]:
            return self.mark("table", body)
        if self.cells:  # a table in a cell: only its text
            self.cells += 1
            inner = self.text(body)
            self.cells -= 1
            return re.sub(r"(?<!\\)&", " ", re.sub(r"\\\\(\s*\[[^\]]*\])?", r"\\newline ", re.sub(r"\\(?:hline|toprule|midrule|bottomrule)\b", "", inner)))
        float_: Item | None = None
        if re.search(r"\\caption", body) and not any("captions" in a for a in self.anchors):
            float_ = {"captions": []}
            self.anchors.append(float_)
        for part in ("\\endfirsthead", "\\endhead", "\\endfoot", "\\endlastfoot"):  # keep the first head and the rows
            head, found, rest = body.partition(part)
            if found:
                body = rest if part in ("\\endfoot", "\\endlastfoot") else head + "\\hline " + rest.partition("\\endhead")[2 if "\\endhead" in rest else 0]
                if part in ("\\endfoot", "\\endlastfoot"):
                    body = self._without_foot(head) + rest
        self.cells += 1
        text = self.text(body)
        self.cells -= 1
        text = re.sub(r"\x00\d+\x00\s*(?:\\\\)?", lambda m: "" if float_ else m[0], text)
        text = re.sub(r"\n\s*\n", "\n", text)
        text = re.sub(r"\\\\\s*\[[^\]\n]*\]", r"\\\\", text)
        spec = self.columns(args[-1])
        width, count, most, depth = len(spec), 1, 1, 0
        for m in TOKEN.finditer(text):
            depth += {"{": 1, "}": -1}.get(m[0], 0)
            if depth == 0 and m[0] == "&":
                count += 1
            elif m[0] == "\\\\":
                most, count = max(most, count), 1
        spec += "l" * min(max(most, count) - width, 200)
        out = f"{BREAK}\\begin{{tabular}}{{{spec}}}\n{text.strip()}\n\\end{{tabular}}{BREAK}"
        if float_:
            self.anchors.pop()
            caption = float_["captions"][0]
            return self.items.environment({"type": "float", "kind": "table", "label": caption["label"], "numbered": caption["numbered"]}, out, caption["text"])
        return out

    @staticmethod
    def _without_foot(head: str) -> str:
        """The rows before \\endfoot belong to it, up to the head that ends with a line we added."""
        start = head.rfind("\\hline ")
        return head[:start + 7] if start >= 0 else ""

    def _cell(self, r: Reader) -> str:
        r.opt()
        return re.sub(r"\\\\(\s*\[[^\]]*\])?", r"\\newline ", self.text(r.arg()))

    def _multirow(self, r: Reader) -> str:
        r.opt()
        number = r.arg().strip()
        r.opt()
        r.arg()
        r.opt()
        text = self._cell(r)
        return f"\\multirow{{{number}}}{{*}}{{{text}}}" if number.isdigit() and 1 < int(number) < 1000 else text

    def _multicolumn(self, r: Reader) -> str:
        number, spec, text = r.arg().strip(), r.arg(), self._cell(r)
        return f"\\multicolumn{{{number}}}{{{self.columns(spec)[:1]}}}{{{text}}}" if number.isdigit() and 0 < int(number) < 200 else text

    @staticmethod
    def _cmidrule(r: Reader) -> str:
        r.opt()
        if r.peek() == "(":
            while r.peek() not in ("", "{"):
                r.token()
        r.opt()
        r.arg()
        return ""
