"""Pictures and drawings."""
from __future__ import annotations

import posixpath
import re

from backend.latex.base import Base
from backend.latex.scan import Reader

PICTURE_SUFFIXES = (".pdf", ".png", ".jpg", ".jpeg", ".svg", ".gif", ".webp")


class Pictures(Base):
    def _folders(self, r: Reader) -> str:
        self.folders += [f for f in re.findall(r"\{([^{}]*)\}", r.arg()) if f][:20]
        return ""

    def _picture(self, r: Reader) -> str:
        options = [o for o in (r.opt(), r.opt()) if o is not None]
        return self._show(r.arg(), options[0] if options else "")

    def _epsfig(self, r: Reader) -> str:
        options = r.arg()
        name = re.search(r"(?:file|figure)\s*=\s*([^,]+)", options)
        return self._show(name[1] if name else "", options)

    def _show(self, name: str, options: str) -> str:
        name = re.sub(r'\\detokenize|[{}"]', "", name).strip()
        stem, suffix = posixpath.splitext(name)
        seen = False
        for folder in self.folders:
            path = posixpath.normpath(posixpath.join(self.x.files.folder, folder, name))
            other = posixpath.normpath(posixpath.join(self.x.files.folder, folder, stem))
            for candidate in [path, *(path + s for s in PICTURE_SUFFIXES), *(other + s for s in ((*PICTURE_SUFFIXES, "-eps-converted-to.pdf") if suffix else ())), path + "-eps-converted-to.pdf"]:
                found = self.pictures.get(candidate.casefold())
                if found and found[1]:
                    return self.items.inline({"type": "image", "path": found[0], "width": self._width(options)})
                seen = seen or bool(found)
        return self.mark("format" if seen else "picture", posixpath.basename(name) or name)

    def _width(self, options: str) -> str:
        m = re.search(r"width\s*=\s*([\d.]*)\s*(\\(?:text|line|column|h|paper)\s*(?:width|size)|cm|mm|in|pt)", options)
        if not m:
            return ""
        if m[2][0] != "\\":
            return m[1] + m[2] if m[1] else ""
        try:
            share = float(m[1] or 1)
        except ValueError:
            return ""
        half = "column" in m[2] and re.search(r"twocolumn|IEEEtran|ieeeconf|revtex|acmart|sigconf|mnras|aastex", self.x.options + self.x.document_class)
        return f"{max(5, min(100, round(share * (65 if half else 100))))}%"

    def _tikz(self, r: Reader) -> str:
        r.opt()
        r.space()
        if r.peek() == "{":
            r.arg()
        else:
            depth = 0
            while token := r.token():
                depth += {"{": 1, "}": -1}.get(token, 0)
                if ";" in token and depth <= 0:
                    r.push(token.partition(";")[2])
                    break
        return self.mark("drawing")

    def _drawing_arg(self, r: Reader) -> str:
        r.opt()
        r.arg()
        return self.mark("drawing")
