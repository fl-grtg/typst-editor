"""Lists and counters: the numbers must be the ones that LaTeX prints, because the text refers to them."""
from __future__ import annotations

import re
from collections.abc import Callable

from backend.latex.base import Base
from backend.latex.items import BREAK
from backend.latex.scan import Reader

LISTS = {"itemize": "itemize", "compactitem": "itemize", "inparaitem": "itemize", "itemize*": "itemize", "tightitemize": "itemize", "enumerate": "enumerate", "compactenum": "enumerate",
         "inparaenum": "enumerate", "enumerate*": "enumerate", "description": "description", "compactdesc": "description", "description*": "description", "acronym": "description"}
COUNTERS = {"equation": "math.equation", "figure": "figure.where(kind: image)", "table": "figure.where(kind: table)"}
OVERLAY_RE = re.compile(r"<[\d,+.|\s-]{1,40}(?:@\w+)?>")  # \item<2-> in slides
_LEVELS = ("i", "ii", "iii", "iv")
_KINDS = {"arabic": "1", "alph": "a", "Alph": "A", "roman": "i", "Roman": "I"}
_DEFAULT = (("", "1", "."), ("(", "a", ")"), ("", "i", "."), ("", "A", "."))
_SIMPLE = {("", ""), ("", "."), ("", ")"), ("(", ")")}  # what Pandoc and an enum of Typst can write
_COUNTER_RE = re.compile(r"\\(arabic|alph|Alph|roman|Roman)\s*(?:\*|\{\s*enum\w+\s*\})")


def _shown(n: int, kind: str) -> str:
    if n < 1 or kind == "1":
        return str(n)
    if kind in "aA":
        text = chr(97 + (n - 1) % 26) * ((n - 1) // 26 + 1)
    else:
        text = ""
        for value, sign in ((1000, "m"), (900, "cm"), (500, "d"), (400, "cd"), (100, "c"), (90, "xc"), (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")):
            while n >= value:
                text, n = text + sign, n - value
    return text.upper() if kind in "AI" else text


class Lists(Base):
    def _label_style(self, options: str) -> tuple[tuple[str, str, str], bool] | None:
        """(before, kind, after) of label=(\\roman*) or [a)], and whether a reference shows all of it."""
        found = re.search(r"label\s*=\s*(\{(?:[^{}]|\{[^{}]*\})*\}|[^,]*)", options)
        if found:
            text = found[1]
            m = _COUNTER_RE.search(text)
            if not m:
                return (self._bare(text), "", ""), True
            return (self._bare(text[:m.start()]), _KINDS[m[1]], self._bare(text[m.end():])), True
        short = re.sub(r"\{[^{}]*\}", lambda m: "\x00" * len(m[0]), options)
        m = re.search(r"(?<![A-Za-z\\])[1aAiI](?![A-Za-z=])", short)
        if not m or "=" in options.partition(",")[0]:
            return None
        end = options.find(",", m.end())
        after = options[m.end():end if end >= 0 else None]
        return (self._bare(options[:m.start()]), m[0], self._bare(after)), "enumitem" in self.x.loaded

    @staticmethod
    def _bare(tex: str) -> str:
        tex = re.sub(r"\\[A-Za-z]+\*?|[{}$]", "", tex.replace("~", " "))
        return re.sub(r"\\(.)", r"\1", tex).lstrip()

    def _list(self, name: str, r: Reader, end: str = "") -> str:
        options = r.opt() or ""
        body = Reader(r.environment(end or name))
        kind = LISTS[name]
        if kind == "description" and not body.space() and body.peek() == "[":
            body.opt()
        if kind != "enumerate":
            return self._items(kind, body, None)
        level = min(len(self.enums), 3)
        given = self._label_style(options)
        (before, sign, after), full = given or (_DEFAULT[level], False)
        start = re.search(r"start\s*=\s*(-?\d{1,6})", options)
        self.counts[level] = int(start[1]) - 1 if start else self.counts[level] if re.search(r"(?<![a-z])resume", options) else 0
        first = self.counts[level]
        outer = "".join(self.enums[1:2] and [self.enums[0], f"({self.enums[1]})", *self.enums[2:]] or self.enums)

        def label() -> tuple[str, str]:
            self.counts[level] += 1
            number = _shown(self.counts[level], sign) if sign else ""
            return f"{before}{number}{after}", f"{before}{number}{after}".strip() if full else outer + number
        simple = (before, after) in _SIMPLE and bool(sign)
        marker = f"[{before}{sign}{after or '.'}]" if (before, sign, after or ".") != _DEFAULT[0] else ""
        self.simple = simple
        return self._items("enumerate", body, label, marker, first)

    def _items(self, kind: str, body: Reader, label: Callable[[], tuple[str, str]] | None, marker: str = "", first: int = 0) -> str:
        """Every \\item with its text. `label` counts: (what stands before the text, what a reference shows)."""
        simple, level = not label or self.simple, len(self.enums)
        entries: list[tuple[str | None, str, str]] = []  # own title, label, text
        lead, parts = "", []  # type: str, list[str]
        title: str | None = None
        now = ("", "")
        opened = False

        def close() -> None:
            nonlocal lead
            source = "".join(parts)
            parts.clear()
            if not opened:
                lead = self.text(source) if source.strip() else ""
                return
            self.enums.append(now[1]) if label else None
            try:
                text = self._anchored({"number": re.sub(r"[()\s]", "", self._plain(title)) if title else now[1] or str(len(entries) + 1)}, source)
            finally:
                del self.enums[level:]
            if title is not None and not title.strip() and label and entries:  # \item[] goes on with the item before it
                entries[-1] = (*entries[-1][:2], entries[-1][2] + BREAK + text)
            else:
                entries.append((title, now[0], text))
        while token := body.token():
            if token == "\\begin":
                inner = body.arg()
                parts.append(f"\\begin{{{inner}}}{body.environment(inner)}\\end{{{inner}}}")
            elif token in ("\\setcounter", "\\addtocounter") and label:
                counter, value = body.arg().strip(), body.arg().strip()
                if counter.startswith("enum") and re.fullmatch(r"-?\d{1,6}", value) and counter[4:] in _LEVELS:
                    at = _LEVELS.index(counter[4:])
                    simple = simple and not opened
                    self.counts[at] = int(value) + (self.counts[at] if token[1] == "a" else 0)
                    first = self.counts[min(level, 3)] if not opened else first
            elif token == "\\item":
                close()
                opened = True
                if body.peek() == "<" and (m := OVERLAY_RE.match(body._top()[0], body._top()[1])):
                    body._top()[1] = m.end()
                title = body.opt()
                now = label() if label and title is None else ("", "")
                simple = simple and not (label and title is not None)
            else:
                parts.append(token)
        close()
        if not entries:
            return BREAK + lead + BREAK
        if kind == "enumerate" and not simple:  # numbers that Typst cannot count: they are written
            kind = "description"
            entries = [(given if given is not None else shown.strip(), "", text) for given, shown, text in entries]
        out = lead
        for given, _, text in entries:
            shown = self.text(given) if given else ""
            out += f"\n\\item[{{{shown}}}] {text}" if kind == "description" else f"\n\\item {{}}{shown + ' ' if shown else ''}{text}"
        begin = marker + (f"\\setcounter{{enumi}}{{{first}}}" if first else "") if kind == "enumerate" else ""
        return f"{BREAK}\\begin{{{kind}}}{begin}{out}\n\\end{{{kind}}}{BREAK}" if not lead else f"{BREAK}{lead}{BREAK}\\begin{{{kind}}}{begin}{out[len(lead):]}\n\\end{{{kind}}}{BREAK}"

    def _counter(self, add: bool, r: Reader) -> str:
        name, value = r.arg().strip(), r.arg().strip()
        if not re.fullmatch(r"-?\d{1,6}", value):
            return ""
        if name == "secnumdepth":
            self.section_depth = int(value)
            return ""
        if name.startswith("enum") and name[4:] in _LEVELS:
            at = _LEVELS.index(name[4:])
            self.counts[at] = int(value) + (self.counts[at] if add else 0)
        level = self._level(name) or (1 if name == "chapter" else 0)
        if not level and name not in COUNTERS:
            return ""
        return self.items.block({"type": "counter", "counter": COUNTERS.get(name, ""), "level": level, "value": int(value), "add": add})
