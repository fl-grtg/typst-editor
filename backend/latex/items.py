"""The items: parts of the document that Pandoc must not touch. The text only keeps their keys."""
from __future__ import annotations

from typing import Any

from backend.latex.scan import TooComplex

Item = dict[str, Any]
BREAK = "\n\n"


class Items:
    def __init__(self, key: str) -> None:
        self.key, self.list, self.issues, self.seen, self.last = key, [], {}, set(), ""  # type: str, list[Item], dict[str, int], set[str], str
        self.keys: dict[str, str] = {}  # citation keys: Pandoc sees only ours

    def _new(self, item: Item) -> str:
        if len(self.list) > 200_000:
            raise TooComplex
        self.list.append(item)
        self.last = f"{self.key}{len(self.list)}"
        return self.last

    def count(self, code: str) -> None:
        self.issues[code] = self.issues.get(code, 0) + 1

    def inline(self, item: Item) -> str:
        return f"\\texttt{{{self._new(item)}}}"

    def block(self, item: Item) -> str:
        return f"{BREAK}\\texttt{{{self._new(item)}}}{BREAK}"

    def environment(self, item: Item, body: str, title: str = "") -> str:
        name = self._new(item)
        head = f"\\begin{{{self.key}t}}{title}\\end{{{self.key}t}}" if title.strip() else ""
        return f"{BREAK}\\begin{{{name}}}{head}{BREAK}{body}{BREAK}\\end{{{name}}}{BREAK}"

    def key_of(self, cite: str) -> str:
        return self.keys.setdefault(cite, f"{self.key}k{len(self.keys) + 1}")
