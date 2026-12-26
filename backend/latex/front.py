"""Title, authors and what else stands at the top of a paper."""
from __future__ import annotations

import re

from backend.latex.base import Base
from backend.latex.scan import Reader


class Front(Base):
    def _thanks(self, r: Reader) -> str:
        self.front["affiliation"].append(self.text(r.arg()))
        return ""

    def _front(self, name: str, r: Reader) -> str:
        mark = r.opt() or ""
        r.space()
        if r.peek() != "{":
            return ""
        text = self.text(r.arg())
        if name in ("author", "affiliation") and re.fullmatch(r"(?:\d+|[a-z*+,\s]|\\(?:dag|ddag)(?:ger)?|\$)+", mark):  # \author[1,2] and \affil[1]
            number = "\\textsuperscript{" + self.text(mark) + "}"
            text = text + number if name == "author" else number + text
        parts = re.split(r"\\(?:and|And|AND)(?![A-Za-z])", text) if name == "author" else [text]
        for part in parts:
            part = re.sub(r"\n\s*\n", "\n", part).strip()
            if name == "author":
                part, _, rest = part.partition("\\\\")
                part = re.sub(r"[\s~]{2,}", " ", part)
                rest = re.sub(r"^\s*\[[^\]]*\]", "", rest)
                self.front["affiliation"] += [line for line in (x.strip(" ,\n") for x in re.split(r"\\\\(?:\s*\[[^\]]*\])?", rest)) if line]
            elif name in ("title", "affiliation"):
                part = re.sub(r"\s*\\\\(\[[^\]]*\])?\s*", " " if name == "title" else ", ", part)
            part = re.sub(r"(?:,\s*)+$|(?<=,)(?:\s*,)+", "", part.strip())
            if part and not re.fullmatch(r"[\s{}]*", part):
                self.front[name].append(part)
        return ""
