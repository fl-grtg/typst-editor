"""What the parts of rewrite.py share. Each part is a class; Rewriter puts them together."""
from __future__ import annotations

import re
from typing import TYPE_CHECKING

from backend.latex.items import Item, Items

if TYPE_CHECKING:
    from backend.latex.macros import Expander


class Base:
    def __init__(self, expander: Expander, pictures: dict[str, bool], items: Items) -> None:
        self.x, self.items = expander, items
        self.pictures = {p.casefold(): (p, usable) for p, usable in pictures.items()}
        self.folders = [""]
        self.front: dict[str, list[str]] = {"title": [], "subtitle": [], "author": [], "affiliation": [], "date": [], "abstract": [], "keywords": []}
        self.anchors: list[Item] = [{}]  # what a \\label belongs to: a section, a float, a theorem, a list entry
        self.alias: dict[str, str] = {}  # second labels of the same thing
        self.enums: list[str] = []  # numbers of the open lists
        self.counts = [0, 0, 0, 0]  # of the lists in lists
        self.simple = True
        self.section_depth: int | None = None  # secnumdepth
        self.depth = self.cells = 0

    def text(self, tex: str) -> str:
        raise NotImplementedError

    def columns(self, spec: str) -> str:
        raise NotImplementedError

    def _plain(self, tex: str) -> str:
        return re.sub(r"\\[A-Za-z]+\s*|[\\{}$]", "", tex).strip()

    def _anchored(self, item: Item, body: str) -> str:
        """The text of `body`; a \\label in it belongs to `item`."""
        self.anchors.append(item)
        try:
            return self.text(body)
        finally:
            self.anchors.pop()

    def _level(self, name: str) -> int:
        raise NotImplementedError

    def _attach(self, label: str, anchor: Item | None = None) -> None:
        raise NotImplementedError

    def mark(self, kind: str, text: str = "") -> str:
        return self.items.inline({"type": "mark", "kind": kind, "text": text[:2000]})
