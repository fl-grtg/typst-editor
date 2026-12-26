"""Turns the expanded text into LaTeX that Pandoc reads without losing anything.

Whatever Pandoc would drop or misread (formulas, pictures, references, floats, theorems, drawings, code) becomes an
item: the text only keeps a key such as \\texttt{x1f..i12}, and pandoc_filter/latex.lua puts the item back in place."""
from __future__ import annotations

import re
from collections.abc import Callable
from functools import partial

from backend.latex.formulas import BREAK, DEPTH_MAX, LABEL_RE, MATH, REFS, Formulas
from backend.latex.front import Front
from backend.latex.items import Item, Items
from backend.latex.lists import LISTS, OVERLAY_RE, Lists
from backend.latex.macros import LONG_RE, Expander
from backend.latex.pictures import Pictures
from backend.latex.pseudo import pseudo_code
from backend.latex.scan import Reader, TooComplex, glue
from backend.latex.signs import Signs
from backend.latex.tables import TABLES, Tables
from backend.latex.words import words

SECTIONS = ["part", "chapter", "section", "subsection", "subsubsection"]
DRAWINGS = set("tikzpicture tikzcd pgfpicture forest circuitikz pspicture picture asy axis feynman feynmandiagram chronology ganttchart prooftree dot2tex".split())
FLOATS = {"figure": "image", "wrapfigure": "image", "SCfigure": "image", "sidewaysfigure": "image", "marginfigure": "image", "figwindow": "image", "table": "table", "wraptable": "table",
          "SCtable": "table", "sidewaystable": "table", "margintable": "table", "algorithm": "algorithm", "algorithm2e": "algorithm", "listing": "code", "longlisting": "code"}
TITLED = {"tcolorbox", "mdframed", "block", "alertblock", "exampleblock"}
KEPT = {"quote", "quotation", "verse"}  # Pandoc knows them; the content of any other environment stays without it
ENV_ARGS = {"minipage": "ooom", "multicols": "m", "adjustbox": "m", "spacing": "m", "adjustwidth": "mm", "restatable": "", "tcolorbox": "o", "mdframed": "o", "columns": "o", "column": "om", "block": "m", "alertblock": "m", "exampleblock": "m", "addmargin": "om", "addmargin*": "om", "titlepage": "",
            "wrapfigure": "omom", "wraptable": "omom", "SCfigure": "oo", "subfigure": "om", "subtable": "om", "minipage*": "ooom", "textblock": "m", "CJK": "mm", "CJK*": "mm", "otherlanguage": "m",
            "algorithm": "o", "algorithm2e": "o", "figure": "o", "table": "o", "sidewaysfigure": "o", "sidewaystable": "o", "listing": "o"}
DROPPED = {"CCSXML", "filecontents", "pycode", "luacode"}
THEOREMS = {n: n.capitalize() for n in "theorem lemma proposition corollary definition remark example conjecture claim assumption fact observation property problem question note".split()}
CITES = set("cite citep citet citealt citealp citeauthor citeyear citeyearpar parencite textcite autocite footcite supercite smartcite Citet Citep Citeauthor Parencite Textcite Autocite".split())


COMMA = "\ue000"  # in the one label of \\ref{a, b}; \\cref takes several
_ROUND_RE = re.compile(r"\s*\(([^(){}]{0,300})\)")


class Rewriter(Formulas, Lists, Tables, Pictures, Signs, Front):
    def __init__(self, expander: Expander, pictures: dict[str, bool], items: Items) -> None:
        super().__init__(expander, pictures, items)
        self.cited: list[str] = []
        self.sources: list[str] = []
        self.bibliography: list[str] = []  # content of thebibliography
        self.style = ""
        self.numbers: dict[str, str] = {}  # labels of list entries: their number
        self.unnumbered = False  # between \\frontmatter and \\mainmatter
        self.commands: dict[str, Callable[[Reader], str]] = {
            "label": self._label, "caption": self._caption, "includegraphics": self._picture, "epsfig": self._epsfig, "epsfbox": self._picture, "includesvg": self._picture, "includepdf": self._picture,
            "graphicspath": self._folders, "item": lambda r: "\\item ", "ensuremath": lambda r: self.formula(r.arg()), "appendix": lambda r: self._appendix(), "appendices": lambda r: self._appendix(),
            "tableofcontents": lambda r: self.items.block({"type": "outline", "of": ""}), "listoffigures": lambda r: self.items.block({"type": "outline", "of": "image"}),
            "listoftables": lambda r: self.items.block({"type": "outline", "of": "table"}), "tikz": self._tikz, "xymatrix": self._drawing_arg, "chemfig": self._drawing_arg, "schemestart": lambda r: self.mark("drawing"),
            "subfloat": self._subfloat, "subfigure": self._subfloat, "subtable": self._subfloat, "hyperref": self._hyperref, "footnotetext": self._footnotetext, "today": lambda r: "",
            "bibliography": self._bibliography, "addbibresource": self._sources, "bibliographystyle": self._bib_style, "nocite": self._nocite, "thanks": self._thanks,
            "paragraph": self._run_in, "subparagraph": self._run_in, "minisec": self._run_in, "makecell": self._cell, "shortstack": self._cell, "thead": self._cell, "multirow": self._multirow, "multicolumn": self._multicolumn,
            "cline": lambda r: r.arg() and "", "cmidrule": self._cmidrule, "specialrule": lambda r: (r.arg(), r.arg(), r.arg()) and "", "addlinespace": lambda r: (r.opt(), "")[1], "morecmidrules": lambda r: "",
            "url": lambda r: "\\url{" + r.arg() + "}", "nolinkurl": lambda r: "\\url{" + r.arg() + "}", "path": lambda r: self.code(r.arg(), "", False), "href": self._href,
            "twocolumn": lambda r: self.text(r.opt() or ""), "frametitle": lambda r: "\\subsection*{" + self.text(r.arg()) + "}", "acknowledgments": self._thanks_section, "acknowledgements": self._thanks_section,
            "acks": self._thanks_section, "proof": self._proof, "endproof": lambda r: BREAK, "text": lambda r: self.text(r.arg()), "acknowledgment": self._thanks_section, "nonumber": lambda r: "", "frontmatter": lambda r: self._matter(True), "mainmatter": lambda r: self._matter(False), "backmatter": lambda r: self._matter(True),
            "setcounter": partial(self._counter, False), "addtocounter": partial(self._counter, True), "stepcounter": lambda r: r.arg() and "", "frac": lambda r: self.formula(f"\\frac{{{r.arg()}}}{{{r.arg()}}}"),
            "addchap": partial(self._own_section, "chapter"), "addsec": partial(self._own_section, "section"), "addpart": partial(self._own_section, "part"), "captionof": self._captionof,
            "quad": lambda r: " ", "qquad": lambda r: " ", "enspace": lambda r: " ", "thinspace": lambda r: " ", "todo": self._note, "marginpar": self._margin, "marginnote": self._margin,
            "missingfigure": self._missing_figure, "column": lambda r: r.arg() and BREAK, "pause": lambda r: "", "diagbox": self._diagbox, "backslashbox": self._diagbox, "slashbox": self._diagbox, "limits": lambda r: "", "hline": lambda r: "\\hline ", "maketitle": lambda r: "",
        }
        self.commands |= {name: partial(self._section, name) for name in SECTIONS}
        self.commands |= dict.fromkeys(("title", "icmltitle", "Title", "TITLE"), partial(self._front, "title"))
        self.commands |= {name: partial(self._front, name) for name in ("subtitle", "author", "date", "abstract", "keywords")}
        self.commands |= {"icmlkeywords": lambda r: self._front("keywords", r), "Abstract": lambda r: self._front("abstract", r), "icmlauthor": lambda r: (self._front("author", r), r.arg())[0],
                          "IEEEauthorblockN": lambda r: self.text(r.arg()), "publishers": lambda r: self._front("affiliation", r), "Author": lambda r: self._front("author", r),
                          "AUTHOR": lambda r: self._front("author", r), "ABSTRACT": lambda r: self._front("abstract", r), "KEYWORDS": lambda r: self._front("keywords", r)}
        for name in ("affiliation", "affil", "address", "institute", "email", "ead", "IEEEauthorblockA", "curraddr", "institution", "icmlaffiliation", "icmlcorrespondingauthor", "altaffiliation", "authornote",
                     "corref", "cortext", "fntext", "collaboration", "homepage", "emailAdd", "subject", "authorinfo", "titlehead", "AFF", "EMAIL"):
            self.commands[name] = lambda r: self._front("affiliation", r)
        for name in ("department", "orgdiv", "orgname", "orgaddress", "city", "state", "country", "postcode", "streetaddress", "street", "position", "inst"):
            self.commands[name] = lambda r: self.text(r.arg()) + ", "
        self.commands["inst"] = self.commands["fnmark"] = lambda r: "\\textsuperscript{" + self.text(r.arg()) + "}"
        self.commands["authorrefmark"] = self.commands["IEEEauthorrefmark"] = self.commands["inst"]

    # Text ----------------------------------------------------------------------------------------

    def text(self, tex: str) -> str:
        self.depth += 1
        if self.depth > DEPTH_MAX:
            raise TooComplex
        r, out = Reader(tex), []
        while token := r.token():
            if token == "$":
                double = r.peek() == "$"
                if double:
                    r.token()
                out.append(self.formula(r.until("$$" if double else "$"), display=double))
            elif token[0] != "\\":
                out.append(token)
            else:
                out.append(self._command(token[1:], r))
        self.depth -= 1
        return glue(out)

    def _proof(self, r: Reader) -> str:
        """\\proof{Proof of the lemma.}, as the classes of some publishers have it."""
        r.space()
        title = self.text(r.arg()) if r.peek() == "{" else (words(self.x.language)["proof"] or "Proof") + "."
        return f"{BREAK}\\textit{{{title}}} "

    def _command(self, name: str, r: Reader) -> str:
        if name in "([" and name:
            end = {"(": "\\)", "[": "\\]"}[name]
            body = Expander._until(r, end)
            return self.formula(body, display=name == "[")
        if name == "begin":
            return self._environment(r.arg().strip(), r)
        if name == "end":
            r.arg()
            return ""
        if name in REFS:
            r.star()
            r.opt()
            label = r.arg()
            return self._reference(label if "cref" in name.lower() or name in ("vref", "cpageref") else label.replace(",", COMMA), REFS[name])
        if name in ("crefrange", "Crefrange"):
            return self._reference(r.arg(), "full") + "\u2013" + self._reference(r.arg(), "number")
        if re.fullmatch(r"(?!nocite)[A-Za-z]*[cC]ite[A-Za-z]*", name):
            return self._cite(name, r)
        if self.x.document_class == "beamer" and r.peek() == "<" and (m := OVERLAY_RE.match(r._top()[0], r._top()[1])):
            r._top()[1] = m.end()
        if name in self.commands:
            star = r.star()
            if star and (name in SECTIONS or name in ("caption", "captionof")):
                r.push("*")
            return self.commands[name](r)
        found = self.sign(name, r, False)
        return "\\" + name if found is None else found

    def code(self, text: str, language: str, block: bool) -> str:
        item = {"type": "code", "text": text, "language": language if re.fullmatch(r"[\w+#-]{1,20}", language) else ""}
        return self.items.block(item) if block else self.items.inline(item)

    # Environments --------------------------------------------------------------------------------

    def _environment(self, name: str, r: Reader) -> str:
        plain = name.rstrip("*")
        if name in MATH or plain in MATH:
            args = ""
            if plain == "alignat":
                args = "{" + r.arg() + "}"
            elif plain in ("IEEEeqnarray", "empheq"):
                r.opt()
                args = r.arg() and ""
            return self.formula(r.environment(name), display=plain != "math", name="equation*" if name == "math" else name, args=args)
        if name in ("document", "frontmatter"):
            return ""
        if plain in DRAWINGS:
            r.environment(name)
            return self.mark("drawing")
        if name in TABLES:
            return self._table(name, r)
        if plain in FLOATS and not self.cells:
            return self._float(plain, name, r)
        if name in LISTS:
            return self._list(name, r)
        if plain in ("algorithmic", "algorithmicx", "algpseudocode"):
            r.opt()
            return self._pseudo(r.environment(name))
        if name in ("subfigure", "subtable"):
            self.x._args(["o", "m"], r)
            return self._sub(r.environment(name), "")
        if name in self.x.theorems or plain in self.x.theorems or plain in THEOREMS or name in ("restatable", "thmrestate"):
            return self._theorem(name, r)
        if name == "abstract":
            r.opt()
            self.front["abstract"].append(self.text(r.environment(name)))
            return ""
        if name in ("keyword", "keywords", "IEEEkeywords"):
            self.front["keywords"].append(self.text(r.environment(name).replace("\\sep", ",")))
            return ""
        if name in ("appendix", "appendices"):
            return self._appendix()
        if name == "thebibliography":
            self.bibliography.append(r.environment(name))
            return self.items.block({"type": "bibliography"})
        if name == "subequations":
            return self._subequations(r.environment(name))
        if name in DROPPED:
            r.environment(name)
            return ""
        if name == "frame":
            r.opt()
            title = r.arg() if r.space() is not None and r.peek() == "{" else ""
            return BREAK + (f"\\subsection*{{{self.text(title)}}}" if title else "") + self.text(r.environment(name)) + BREAK
        if (found := OVERLAY_RE.match(r._top()[0], r._top()[1])) and self.x.document_class == "beamer":
            r._top()[1] = found.end()
        given = self.x._args(list(ENV_ARGS.get(name, "o")), r)
        body = r.environment(name)
        if name in TITLED:  # a box with a title
            title = given[0] if name.endswith("block") else "".join(re.findall(r"title\s*=\s*(\{(?:[^{}]|\{[^{}]*\})*\}|[^,]*)", given[0])[:1])
            body = (f"\\paragraph{{{title}}}" + BREAK if title.strip("{} ") else "") + body
        if re.search(r"\\captionof(?![A-Za-z])", body) and not any("captions" in a for a in self.anchors):
            kind = re.search(r"\\captionof\*?\s*\{(\w+)\}", body)
            return self._captioned({"figure": "image", "table": "table"}.get(kind[1] if kind else "", "image"), body)
        if name == "proof":
            inner = Reader(body)
            name_ = inner.opt()
            title = self.text(name_) if name_ else words(self.x.language)["proof"]
            rest = inner._top()
            return f"{BREAK}\\begin{{proof}}{f'[{title}]' if title else ''}{self.text(rest[0][rest[1]:])}\\end{{proof}}{BREAK}"
        if name in ("acknowledgments", "acknowledgements", "acknowledgement", "acks", "ack", "acknowledgment"):
            return self._thanks_section() + self.text(body)
        if name in KEPT:
            return f"{BREAK}\\begin{{{name}}}{self.text(body)}\\end{{{name}}}{BREAK}"
        if "\\item" in body and (kind := re.search(r"itemi|enum|descr|list", name.lower())):  # an own list
            r.push(body + f"\\end{{{name}}}")
            return self._list({"enum": "enumerate", "descr": "description"}.get(kind[0], "itemize"), r, name)
        return BREAK + self.text(body) + BREAK

    def _pseudo(self, body: str) -> str:
        self.items.count("pseudo_code")
        lines = pseudo_code(body, self.text)
        return BREAK + " \\\\\n".join("\u2003" * indent + line for indent, line in lines) + BREAK

    def _subequations(self, body: str) -> str:
        """Its equations are 1a, 1b, ... and a label of all of them stands for the first."""
        before = len(self.items.list)
        labels = []
        while m := re.match(r"\s*\\label\s*\{([^{}]*)\}", body):
            labels.append(m[1].strip())
            body = body[m.end():]
        text = self.text(body)
        found = [i for i in self.items.list[before:] if i["type"] == "math" and i["display"] and i["count"] > 0]
        letter = 1
        for item in found:
            item["letter"], item["skip"] = chr(96 + min(letter, 26)), 0 if item is found[-1] else -1
            letter += item["count"]
        for label in labels:
            if not found:
                self._attach(label)
            elif found[0]["label"]:
                self.alias[label] = found[0]["label"]
            else:
                found[0]["label"] = label
        return text

    def _float(self, plain: str, name: str, r: Reader) -> str:
        self.x._args(list(ENV_ARGS.get(plain, "o")), r)
        return self._captioned(FLOATS[plain], r.environment(name))

    def _captionof(self, r: Reader) -> str:
        star = r.star()
        kind = {"figure": "image", "table": "table"}.get(r.arg().strip(), "image")
        r.push("*" if star else "")
        if any("captions" in a for a in self.anchors):
            return self._caption(r)
        short = r.opt()  # it stands alone, not in a group with the picture
        caption = "\\caption" + ("*" if star else "") + (f"[{short}]" if short is not None else "") + "{" + r.arg() + "}"
        r.space()
        if r.peek(6) == "\\label":
            r.token()
            caption += "\\label{" + r.arg() + "}"
        return self._captioned(kind, caption)

    def _captioned(self, kind: str, body: str) -> str:
        anchor: Item = {"captions": []}
        if kind == "algorithm" and not re.search(r"\\begin\{alg", body):
            head = "".join(re.findall(r"\\caption\s*\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}|\\label\s*\{[^{}]*\}", body))
            rest = re.sub(r"\\caption\s*\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}|\\label\s*\{[^{}]*\}", "", body)
            text = self._anchored(anchor, head) + self._pseudo(rest)
        else:
            text = self._anchored(anchor, body)
        captions = anchor["captions"]
        if not captions:
            if anchor.get("label"):
                self._attach(anchor["label"])
            return BREAK + text + BREAK
        parts = re.split(r"\x00\d+\x00", text)
        if len(captions) == 1:
            bodies = ["".join(parts)]
        elif re.search(r"\\texttt|\\begin", parts[0]):  # captions below
            bodies = parts[:-2] + [parts[-2] + parts[-1]]
        else:
            bodies = [parts[0] + parts[1], *parts[2:]]
        out = []
        for caption, content in zip(captions, bodies, strict=True):
            out.append(self.items.environment({"type": "float", "kind": kind, "label": caption["label"], "numbered": caption["numbered"]}, content, caption["text"]))
        return "".join(out)

    def _note(self, r: Reader) -> str:
        """\\todo: a note of the author that is no part of the text."""
        r.opt()
        r.arg()
        self.items.count("comment")
        return ""

    def _margin(self, r: Reader) -> str:
        r.opt()
        return "\\footnote{" + self.text(r.arg()) + "}"

    def _missing_figure(self, r: Reader) -> str:
        r.opt()
        return self.mark("picture", self._plain(r.arg()))

    def _diagbox(self, r: Reader) -> str:
        r.opt()
        return f"{self.text(r.arg())} / {self.text(r.arg())}"

    def _matter(self, unnumbered: bool) -> str:
        self.unnumbered = unnumbered
        return BREAK

    def _own_section(self, name: str, r: Reader) -> str:
        r.push("*")
        return self._section(name, r)

    def _caption(self, r: Reader) -> str:
        numbered = not r.star()
        r.opt()
        body = r.arg()
        labels = LABEL_RE.findall(body)
        text = self.text(LABEL_RE.sub("", body))
        anchor = next((a for a in reversed(self.anchors) if "captions" in a), None)
        if anchor is None:
            return f"{BREAK}{text}{BREAK}"
        anchor["captions"].append({"text": re.sub(r"\n\s*\n", "\n", text), "label": "", "numbered": numbered})
        for label in [*anchor.pop("early", []), *labels]:
            self._attach(label, anchor)
        return f"\x00{len(anchor['captions'])}\x00"

    def _label(self, r: Reader) -> str:
        self._attach(r.arg().strip())
        return ""

    def _attach(self, label: str, anchor: Item | None = None) -> None:
        anchor = anchor if anchor is not None else self.anchors[-1]
        label = label.strip()
        if not label:
            return
        if "captions" in anchor:
            if not anchor["captions"]:
                anchor.setdefault("early", []).append(label)
                return
            anchor = anchor["captions"][-1]
        if "number" in anchor:
            self.numbers[label] = anchor["number"]
        elif anchor.get("label"):
            self.alias[label] = anchor["label"]
        else:
            anchor["label"] = label

    def _sub(self, body: str, caption: str) -> str:
        anchor: Item = {"captions": []}
        text = self._anchored(anchor, body + (f"\\caption{{{caption}}}" if caption else ""))
        text = re.sub(r"\x00\d+\x00", "", text)
        found = anchor["captions"][0] if anchor["captions"] else {"text": "", "label": ""}
        for label in anchor.get("early", []):
            self._attach(label, found)
        return self.items.environment({"type": "sub", "label": found["label"]}, text, found["text"])

    def _subfloat(self, r: Reader) -> str:
        first = r.opt()
        second = r.opt()
        return self._sub(r.arg(), second or first or "")

    def _theorem(self, name: str, r: Reader) -> str:
        title = r.opt()
        kind = name.rstrip("*")
        if name in ("restatable", "thmrestate"):
            kind = r.arg().strip()
            r.arg()
        starred = self.x.theorems.get(name)  # \newtheorem*{thm*}{Theorem}
        known = starred or self.x.theorems.get(kind) or {"name": THEOREMS.get(kind, kind.capitalize()), "counter": kind, "within": ""}
        owner = self.x.theorems.get(known["counter"], known)
        counter = known["counter"] if starred or name in (kind, "restatable") else ""
        item = {"type": "theorem", "name": self.text(known["name"]), "kind": re.sub(r"[^A-Za-z0-9]", "", counter), "within": self._level(owner["within"]), "label": ""}
        body = self._anchored(item, r.environment(name))
        return self.items.environment(item, body, self.text(title) if title else "")

    def _level(self, name: str) -> int:
        """How many numbers of the heading stand before an own number."""
        if name not in SECTIONS or name == "part":
            return 0
        return SECTIONS.index(name) - SECTIONS.index("chapter" if self.has_chapters else "section") + 1

    @property
    def has_chapters(self) -> bool:
        return bool(LONG_RE.search(self.x.document_class)) or "chapter" in self.items.seen

    # Sections, references, citations -------------------------------------------------------------

    def _section(self, name: str, r: Reader) -> str:
        star = r.star()
        r.opt()
        body = r.arg()
        self.items.seen.add(name)
        item: Item = {"type": "section", "label": "", "numbered": not (star or self.unnumbered) and name != "part" and self._numbered(name), "level": SECTIONS.index(name)}
        del self.anchors[1:]
        self.anchors[0] = item
        for label in LABEL_RE.findall(body):
            self._attach(label)
        text = re.sub(r"\s*\\\\(\[[^\]]*\])?\s*|\n+", " ", self.text(LABEL_RE.sub("", body))).strip()
        return f"{BREAK}\\section{{{text}{self.items.inline(item)}}}{BREAK}"

    def _numbered(self, name: str) -> bool:
        depth = self.section_depth if self.section_depth is not None else 2 if self.has_chapters else 3
        return SECTIONS.index(name) - 1 <= depth

    def _run_in(self, r: Reader) -> str:
        r.opt()
        title = self.text(r.arg()).strip()
        return f"{BREAK}\\textbf{{{title}}} " if title else BREAK

    def _thanks_section(self, r: Reader | None = None) -> str:
        if r is not None and r.peek() == "{":
            r.push("\\section*{Acknowledgments}" + r.arg())
            return ""
        return self.text("\\section*{%s}" % {"de": "Danksagung", "fr": "Remerciements", "es": "Agradecimientos", "it": "Ringraziamenti"}.get(self.x.language, "Acknowledgments"))

    def _appendix(self) -> str:
        if "appendix" in self.items.seen:
            return ""
        self.items.seen.add("appendix")
        return self.items.block({"type": "appendix"})

    def _reference(self, labels: str, form: str) -> str:
        names = [label.strip().replace(COMMA, ",") for label in labels.split(",") if label.strip() and label.strip() not in ("firstpage", "lastpage", "LastPage")][:50]
        return self.items.inline({"type": "ref", "labels": names, "form": form}) if names else ""

    def _hyperref(self, r: Reader) -> str:
        label = r.opt()
        if label is None:
            return ""
        self.items.inline({"type": "ref", "labels": [label.strip()], "form": "text"})
        return f"\\hyperref[{self.items.last}]{{{self.text(r.arg())}}}"

    @staticmethod
    def _address(address: str) -> str:
        return re.sub(r"\\([#%&_~])", r"\1", address.strip())

    def _href(self, r: Reader) -> str:
        r.opt()
        address = self._address(r.arg())
        text = self.text(r.arg())
        return f"\\href{{{address}}}{{{text}}}" if re.match(r"(?:https?|ftp|mailto):", address) and not re.search(r"[{}\s]", address) else text

    def _cite(self, name: str, r: Reader) -> str:
        r.star()
        if name in ("citestyle", "citetext", "defcitealias"):
            return self.text(r.arg())
        before, after = r.opt(), r.opt()
        if name.endswith("cites"):
            return self._cites(name, before, after, r)
        keys = r.arg()
        found = [k for k in (re.sub(r"\s+", " ", key).strip() for key in keys.split(",")) if k][:200]
        self.cited += found
        if not found:
            return ""
        options = "".join(f"[{self.text(o)}]" for o in (before, after) if o is not None)
        name = name if name in CITES else "citet" if name in ("textcites", "citetalias", "shortcite") else "citep" if options.count("[") > 1 else "cite"
        keys = ",".join(self.items.key_of(k) for k in found)
        return f"\\{name[0].lower() + name[1:]}{options}{{{keys}}}"

    def _cites(self, name: str, before: str | None, after: str | None, r: Reader) -> str:
        """\\parencites[1]{a}[2]{b}: each source has its own page."""
        out = ""
        around: list[str] = []  # \\parencites(see)(and others)[1]{a}[2]{b}
        while before is after is None and len(around) < 2 and (m := _ROUND_RE.match(*r._top())):
            r._top()[1] = m.end()
            around.append(self.text(m[1]).strip())
        if around:
            before, after = r.opt(), r.opt()
        start, end = (around + ["", ""])[:2]
        while True:
            keys = [k.strip() for k in r.arg().split(",") if k.strip()][:200]
            self.cited += keys
            out += "".join(f"[{self.text(o)}]" for o in (before, after) if o is not None) + "{" + ",".join(self.items.key_of(k) for k in keys) + "}"
            before, after = r.opt(), r.opt()
            if r.peek() != "{":
                break
        r.push("".join(f"[{o}]" for o in (before, after) if o is not None))
        return (f"{start} " if start else "") + f"\\{'textcites' if name.lower() == 'textcites' else 'footcites' if name.lower() == 'footcites' else 'autocites'}{out}" + (f", {end}" if end else "")

    def _nocite(self, r: Reader) -> str:
        self.cited += [k.strip() for k in r.arg().split(",") if k.strip()]
        return ""

    def _sources(self, r: Reader) -> str:
        r.opt()
        self.sources += [s.strip() for s in r.arg().split(",") if s.strip()]
        return ""

    def _bibliography(self, r: Reader) -> str:
        heading = re.search(r"heading\s*=\s*none", (r.opt() or ""))
        self._sources(r)
        return self.items.block({"type": "bibliography", "bare": bool(heading)})

    def _bib_style(self, r: Reader) -> str:
        self.style = r.arg().strip()
        return ""

    def _footnotetext(self, r: Reader) -> str:
        r.opt()
        return "\\footnote{" + self.text(r.arg()) + "}"
