"""Expands the macros of a document, so that Pandoc and our own rules see plain LaTeX. Bounded in steps and size."""
from __future__ import annotations

import posixpath
import re
from collections.abc import Callable

from backend.latex.commands import BUILTIN, CALLS, PHYSICS, Macro, pair
from backend.latex.scan import Reader, TooComplex, glue, without_comments
from backend.latex.signs import QUANTITIES, expand_units
from backend.latex.words import words

OWN = "ownmeaningof"  # \\let\\old=\\eta keeps what \\eta means now, even when \\eta is defined with \\old afterwards
STEPS_MAX = 300_000  # macros used in one document
CHARS_MAX = 20_000_000  # written by all macros together
TEXT_MAX = 6_000_000  # all joined files
FILES_MAX = 1000
STYLE_MAX = 300_000

# TeX looks at the macro behind these first. Pandoc needs braces around what comes out.
ARGUMENTS = {**dict.fromkeys((
    "hat bar tilde vec dot ddot check acute grave breve widehat widetilde overline underline sqrt mathbf mathrm mathcal mathbb mathsf mathtt mathit mathfrak mathscr "
    "boldsymbol bm pmb overrightarrow overleftarrow underbrace overbrace cancel text textbf textit operatorname mathring").split(), 1), **dict.fromkeys(
    "frac dfrac tfrac cfrac binom dbinom tbinom overset underset stackrel".split(), 2)}
# The structure of the document belongs to rewrite.py. A document or its style may not redefine it.
PROTECTED = set((
    "begin end document documentclass usepackage part chapter section subsection subsubsection paragraph subparagraph caption label ref eqref pageref cref Cref autoref nameref item "
    "footnote footnotetext captionof printbibliography title author date abstract keywords and thanks bibliography includegraphics input include appendix url href text left right middle frac sqrt "
    "tableofcontents hline toprule midrule bottomrule cline cmidrule multicolumn multirow emph textbf textit texttt verb newcommand def let affiliation address email institute "
    "IEEEauthorblockN IEEEauthorblockA TITLE AUTHOR AFF ABSTRACT KEYWORDS text mbox textrm textnormal textsf textsc proof endproof").split())
RAW = re.compile(r"\w*cite\w*|\w*[rR]ef|label|url|href|path|nolinkurl|includegraphics|input|include|bibliography|addbibresource|graphicspath|epsfig|newlabel")
_GLOSSARY_RE = re.compile(r"[gG]ls(?:pl|name|desc|text|first|symbol|entry(?:short|long|text|name|desc|full|first|symbol)?|reset|resetall|unset|add)?(?:pl|plural)?|[iI]?[aA]c(?:[slf]?p?|r(?:short|long|full)(?:pl)?|used|resetall)")
_END_RE = re.compile(r"\\endinput(?![A-Za-z@])")
IF_RE = re.compile(r"\\(?:if(?!f\b|thenelse)[A-Za-z@]*)")
LONG_RE = re.compile(r"book|report|rprt|thesis|scrrep|memoir")  # classes with chapters
GERMAN = {'"`': "\u201e", "\"'": "\u201c", '"=': "-", '"-': "", '""': "", '"~': "-", '"|': "", **{f'"{a}': b for a, b in zip("aouAOUs", "äöüÄÖÜß", strict=True)}}
_GERMAN_RE = re.compile('"[`\'=\\-"~|aouAOUs]')
CODE = {"c++": "cpp", "tex": "latex", "[latex]tex": "latex", "sh": "bash", "octave": "matlab", "csharp": "cs", "text": "", "ansi": ""}  # names of lstlisting and minted -> of Typst
LANGUAGES = {"german": "de", "ngerman": "de", "austrian": "de", "naustrian": "de", "english": "en", "american": "en", "USenglish": "en", "british": "en", "UKenglish": "en",
             "french": "fr", "francais": "fr", "spanish": "es", "italian": "it", "dutch": "nl", "polish": "pl", "portuguese": "pt", "brazilian": "pt", "brazil": "pt", "swedish": "sv",
             "danish": "da", "norsk": "nb", "finnish": "fi", "czech": "cs", "russian": "ru", "ukrainian": "uk", "turkish": "tr", "hungarian": "hu", "catalan": "ca"}


class Files:
    """The text files of the project by path. Only a path in this list can be read."""

    def __init__(self, texts: dict[str, str], folder: str, missing: Callable[[str], str]) -> None:
        self.texts, self.folder, self.missing, self.size, self.count = texts, folder, missing, 0, 0

    def find(self, name: str, *folders: str, suffix: str = ".tex") -> str | None:
        name = name.strip().strip('"').strip()
        for folder in (self.folder, *folders):
            path = posixpath.normpath(posixpath.join(folder, name))
            for candidate in (path, path + suffix):
                if candidate in self.texts:
                    return candidate
        return None

    def joined(self, path: str, depth: int = 0, folder: str = "") -> str:
        """The text of a file with its \\input files in place."""
        text = _END_RE.split(without_comments(self.texts[path]), maxsplit=1)[0]
        self.count += 1
        self.size += len(text)
        if self.size > TEXT_MAX or self.count > FILES_MAX:
            raise TooComplex

        def put(m: re.Match[str]) -> str:
            inner = posixpath.join(folder, m[2] or "")
            name = m[3] if m[3] is not None else m[4]
            found = self.find(posixpath.join(inner, name.strip())) or self.find(name, posixpath.dirname(path))
            if not found or depth > 10:
                return "" if m[1] == "InputIfFileExists" or name.endswith((".bbl", ".sty", ".cls")) else self.missing(name)
            if not found.endswith((".tex", ".ltx", ".tikz", ".pgf", ".def", ".txt")) and "." in posixpath.basename(found):
                return ""
            part = self.joined(found, depth + 1, inner)
            body = re.search(r"\\begin\{document\}(.*?)\\end\{document\}", part, re.DOTALL)
            return "\n" + (body[1] if body else part) + "\n"
        return re.sub(r"\\(input|include|subfile|subfileinclude|InputIfFileExists|import|subimport)(?![A-Za-z])\s*(?:(?<=import)\s*\{([^{}\n]*)\}\s*)?(?:\{([^{}\n]+)\}|([^\s{}\\]+))",
                      put, text)


class Expander:
    def __init__(self, files: Files, code: Callable[[str, str, bool], str]) -> None:
        self.files, self.code = files, code  # code(text, language, block) keeps verbatim text out of all further steps
        self.macros: dict[str, Macro] = {**BUILTIN, **CALLS}
        self.environments: dict[str, tuple[list[str], str, str]] = {}
        self.theorems: dict[str, dict[str, str]] = {}
        self.within: dict[str, str] = {}
        self.switches: dict[str, bool] = {"iftrue": True, "iffalse": False}
        self.acronyms: dict[str, dict[str, str]] = {}  # short, long, shorts, longs
        self.units: dict[str, str] = {}
        self.unit_options = ""  # \\sisetup
        self.columns: dict[str, tuple[list[str], str]] = {}  # \\newcolumntype
        self.settings = ""  # what a style file sets in the document
        self.listed = False
        self.used: set[str] = set()
        self.loaded: set[str] = set()
        self.document_class, self.options, self.language, self.cite_style = "", "", "", ""
        self.steps = self.chars = 0
        self.style = 0  # inside a style file: only its simple macros count

    # Definitions --------------------------------------------------------------------------------

    def define(self, name: str, spec: list[str], body: str | Callable[[list[str]], str], keep: bool = False) -> None:
        name = name.strip().lstrip("\\")
        if name in PROTECTED or RAW.fullmatch(name) or keep and name in self.macros:
            return
        if self.style and (name in BUILTIN or name in ARGUMENTS or isinstance(body, str) and re.search(r"@|\\(?:[gex]?def|csname|begingroup|futurelet|catcode|hbox|vbox|setbox)", body)):
            return
        if spec == [] and isinstance(body, str) and body.strip() == "\\" + name:
            return
        self.macros[name] = (spec, body)

    def _count(self, r: Reader) -> list[str]:
        number, default = r.opt() or "0", None
        if number != "0":
            default = r.opt()
        n = min(int(number), 9) if number.strip().isdigit() else 0
        return ([f"O{default}"] if default is not None else ["m"] if n else []) + ["m"] * (n - 1)

    def _definition(self, name: str, r: Reader) -> bool:
        """Read one definition. False: `name` does not define anything."""
        if name in ("newcommand", "renewcommand", "providecommand", "DeclareRobustCommand", "newrobustcmd"):
            r.star()
            target = r.arg()
            spec = self._count(r)
            self.define(target, spec, r.arg(), keep=name == "providecommand")
        elif name in ("def", "gdef", "edef", "xdef"):
            r.space()
            target = r.token()
            if target == "\\csname":
                target = "\\" + self.expand(self._until(r, "\\endcsname"))
            params = ""
            while r.peek() not in ("{", ""):
                params += r.token()
            body = r.arg()
            if re.fullmatch(r"\s*(?:#\d\s*)*", params):
                self.define(target, ["m"] * params.count("#"), body)
        elif name == "let":
            r.space()
            target = r.token()
            r.space()
            if r.peek() == "=":
                r.push(r.token()[1:])
            r.space()
            source = r.token() if r.peek() in "\\{}$&^_~" else ""
            if source[1:] in self.macros:
                self.define(target, *self.macros[source[1:]])
            elif source.startswith("\\"):
                self.define(target, [], f"\\{OWN}{source[1:]}" if source[1:].isalpha() else source)
        elif name in ("DeclareMathOperator", "DeclareMathOperatorX"):
            star = "*" if r.star() else ""
            self.define(r.arg(), [], "\\operatorname%s{%s}" % (star, r.arg()))
        elif name in ("DeclarePairedDelimiter", "DeclarePairedDelimiterX"):
            target = r.arg()
            left, right = r.arg(), r.arg()
            self.define(target, ["s", "o", "m"], pair(left, right))
        elif name in ("NewDocumentCommand", "RenewDocumentCommand", "DeclareDocumentCommand", "ProvideDocumentCommand"):
            target, spec_text, body = r.arg(), r.arg(), r.arg()
            spec = [f"O{m[1]}" if m[1] is not None else m[0] for m in re.finditer(r"O\s*\{([^{}]*)\}|[mos]", spec_text)]
            if not re.search(r"\\(?:IfNoValue|IfBoolean|IfValue)", body):
                self.define(target, spec, body)
        elif name in ("newenvironment", "renewenvironment"):
            r.star()
            target = r.arg().strip()
            spec = self._count(r)
            begin, end = r.arg(), r.arg()
            if not (self.style and "@" in begin + end):
                self.environments[target] = (spec, begin, end)
        elif name in ("newtheorem", "spnewtheorem"):
            bare = r.star()
            target, shared = r.arg().strip(), r.opt()
            title, inside = r.arg(), r.opt()
            if name == "spnewtheorem":
                r.arg(), r.arg()
            self._theorem(target, title, "" if bare else shared or target, inside)
        elif name == "declaretheorem":
            options = dict(re.findall(r"([\w-]+)\s*=\s*(\{[^{}]*\}|[^,]*)", r.opt() or ""))
            values = {k: v.strip().strip("{}") for k, v in options.items()}
            for target in r.arg().split(","):
                shared = values.get("sibling") or values.get("numberlike") or values.get("sharenumber")
                self._theorem(target.strip(), values.get("name") or values.get("title") or target.strip().capitalize(),
                              "" if values.get("numbered") in ("no", "false") else shared or target.strip(), values.get("numberwithin") or values.get("within") or values.get("parent"))
        elif name in ("numberwithin", "counterwithin"):
            r.star()
            inner, outer = r.arg().strip(), r.arg().strip()
            self.within[inner] = outer
        elif name == "newif":
            switch = r.arg().lstrip("\\")
            self.switches[switch] = False
        elif name in ("newacronym", "newglossaryentry", "DeclareAcronym", "acrodef", "newacro", "acro", "acroplural", "newacroplural"):
            self._acronym(name, r)
        elif name == "DeclareSIUnit":
            r.opt()
            target = r.arg().strip().lstrip("\\")
            self.units[target] = r.arg()
        elif name == "sisetup":
            self.unit_options += "," + r.arg()
        elif name == "newcolumntype":
            target, spec = r.arg().strip(), self._count(r)
            self.columns[target] = (spec, r.arg())
        elif name in ("newtcolorbox", "DeclareTColorBox", "NewTColorBox", "newmdenv", "newtcbtheorem"):
            before = r.opt()
            target = r.arg().strip()
            spec = self._count(r)
            box = "mdframed" if name == "newmdenv" else "tcolorbox"
            look = before or "" if name == "newmdenv" else r.arg()
            self.environments[target] = (spec, f"\\begin{{{box}}}[{look}]", f"\\end{{{box}}}")
        elif re.fullmatch(r"SetKw(?:InOut|Input|Data|Function|InParam)?", name):  # algorithm2e
            target, word = r.arg(), r.arg()
            self.define(target, ["g"] if name != "SetKw" else [], lambda a: f"\\pseudoword{{{name[5:]}}}{{{word}}}{{{a[0] if a else ''}}}")
        elif name in ("newcounter", "newlength", "newsavebox", "newtoks", "newdimen", "newcount", "newskip", "newwrite", "newsubfloat", "newfloat", "crefname", "Crefname", "theoremstyle",
                      "DeclareCaptionFormat", "DeclareCaptionLabelFormat", "DeclareUnicodeCharacter", "ProvidesPackage", "NeedsTeXFormat", "ProvidesClass", "RequirePackageWithOptions",                       "AtBeginDocument", "AtEndDocument", "DeclareOption", "PassOptionsToPackage", "ExecuteOptions", "ProcessOptions", "swapnumbers"):
            for _ in range({"crefname": 3, "Crefname": 3, "newfloat": 3, "theoremstyle": 1, "AtBeginDocument": 1, "AtEndDocument": 1, "ProcessOptions": 0, "swapnumbers": 0,
                            "DeclareOption": 2, "PassOptionsToPackage": 2, "DeclareCaptionFormat": 2, "DeclareCaptionLabelFormat": 2, "DeclareUnicodeCharacter": 2}.get(name, 1)):
                r.arg()
            r.opt()
        else:
            return False
        return True

    def _theorem(self, name: str, title: str, counter: str, within: str | None) -> None:
        if self.style and name in self.theorems or not name:
            return
        self.theorems[name] = {"name": title.strip(), "counter": self.theorems.get(counter, {}).get("counter") or counter if counter else "", "within": (within or "").strip()}

    def _acronym(self, kind: str, r: Reader) -> None:
        if kind in ("newglossaryentry", "DeclareAcronym"):
            key, given = r.arg().strip(), r.arg()
            values: dict[str, str] = {m[1]: (m[2] if m[2] is not None else m[3]).strip() for m in re.finditer(r"([\w-]+)\s*=\s*(?:\{((?:[^{}]|\{[^{}]*\})*)\}|([^,{}]*))", given)}
            names = ("name", "description", "plural", "") if kind[0] == "n" else ("short", "long", "short-plural-form", "long-plural-form")
            short, long, shorts, longs = (values.get(n, "") for n in names)
            entry: dict[str, str] = {"short": short or key, "shorts": shorts, "longs": longs, "description" if kind[0] == "n" else "long": long}
        elif kind.endswith("plural"):
            key, plural = r.arg().strip(), r.opt()
            self.acronyms.setdefault(key, {"short": key})
            self.acronyms[key] |= {"shorts": plural or "", "longs": r.arg()}
            return
        elif kind == "newacronym":
            options = r.opt() or ""
            key = r.arg().strip()
            entry = {"short": r.arg(), "long": r.arg()}
            for m in re.finditer(r"(short|long)plural\s*=\s*\{?([^,{}]*)", options):
                entry[m[1] + "s"] = m[2].strip()
        else:
            before, key = r.opt(), r.arg().strip()
            entry = {"short": r.opt() or before or key, "long": r.arg()}
            if kind == "acro":  # the line of a list
                r.push(f"\\item[{entry['short']}] {entry['long']}\n")
                self.listed = True
        self.acronyms[key] = self.acronyms.get(key, {}) | {k: v for k, v in entry.items() if v}

    def learn_acronyms(self, source: str) -> None:
        """The list of the package acronym often stands behind the text that uses it."""
        for m in list(re.finditer(r"\\acro(?:plural)?(?=\s*\{)", source))[:3000]:
            r = Reader(source[m.end():m.end() + 2000])
            self._acronym(m[0][1:], r)
        self.listed = False

    # Use ----------------------------------------------------------------------------------------

    def _glossary(self, name: str, r: Reader) -> str:
        kind = name.lower()
        if kind.endswith("resetall"):
            self.used.clear()
            return ""
        r.star()
        r.opt()
        key = r.arg().strip()
        if kind in ("acused", "glsunset", "glsadd", "glsreset"):
            self.used.add(key) if kind in ("acused", "glsunset") else self.used.discard(key) if kind == "glsreset" else None
            return ""
        entry = self.acronyms.get(key, {"short": key})
        many = bool(re.search(r"pl$|plural$|^i?ac[slf]?p$", kind))
        kind = re.sub(r"pl$|plural$|(?<=^ac)p$|(?<=^ac[slf])p$", "", kind)
        end = "s" if many else ""
        short, long = entry["short"], entry.get("long", "")
        shorts, longs = (entry.get(n + "s") or value + "s" if many else value for n, value in (("short", short), ("long", long)))
        full = f"{longs} ({shorts})" if long else shorts
        if kind.endswith("desc"):
            text = entry.get("description") or long or short
        elif kind.endswith("long") or kind == "acl":
            text = longs if long else shorts
        elif re.search(r"short$|name$|text$|symbol$|^acs$|^glsentry$", kind) or kind not in ("acf", "acrfull", "glsentryfull", "glsfirst", "glsentryfirst") and key in self.used:
            text = shorts
        else:
            text = full
            self.used.add(key)
        return text[:1].upper() + text[1:] if name[0] in "GA" and end + text else text

    def _list_of_acronyms(self, options: str) -> str:
        rows = "".join(f"\\item[{e['short']}] {e.get('long') or e.get('description')}\n" for e in sorted(self.acronyms.values(), key=lambda e: e["short"].lower()) if e.get("long") or e.get("description"))
        if not rows or self.listed:
            return ""
        self.listed = True
        title = re.search(r"title\s*=\s*\{?([^,{}]+)", options)
        level = "chapter" if LONG_RE.search(self.document_class) else "section"
        return f"\\{level}*{{{title[1] if title else words(self.language)['acronyms']}}}\n\\begin{{description}}\n{rows}\\end{{description}}\n"

    def _style_file(self, names: str, suffix: str) -> None:
        for name in names.split(","):
            path = self.files.find(name, suffix=suffix)
            if path and path not in self.loaded and len(self.files.texts[path]) < STYLE_MAX and len(self.loaded) < 50:
                self.loaded.add(path)
                self.style += 1
                try:
                    done = self.expand(_END_RE.split(without_comments(self.files.texts[path]), maxsplit=1)[0])
                    self.settings += "".join(re.findall(r"\\setcounter\{secnumdepth\}\{-?\d\}", done))
                finally:
                    self.style -= 1

    @staticmethod
    def _until(r: Reader, end: str) -> str:
        out = []
        while (token := r.token()) and token != end:
            out.append(token)
        return glue(out)

    def _branch(self, name: str, r: Reader) -> str:
        """The part of \\if... \\else ... \\fi that counts. For a question we cannot answer that is \\else."""
        parts, depth = [[], []], 0  # type: tuple[list[list[str]], int]
        part = 0
        while token := r.token():
            if IF_RE.fullmatch(token):
                depth += 1
            elif token == "\\fi":
                if not depth:
                    break
                depth -= 1
            elif token == "\\else" and not depth:
                part = 1
                continue
            parts[part].append(token)
            self.chars += 20 + len(token)
            if self.chars > CHARS_MAX:  # conditions in conditions
                raise TooComplex
        return glue(parts[0 if self.switches.get(name, False) else 1])

    def _args(self, spec: list[str], r: Reader) -> list[str]:
        out = []
        for kind in spec:
            if kind == "s":
                out.append("*" if r.star() else "")
            elif kind == "m":
                out.append(r.arg())
            elif kind == "g":  # an argument in braces that can be missing
                out.append(r.arg() if r.peek() == "{" else "")
            elif kind == "d":  # a length without braces: \vskip 3pt plus 1fil
                top = r._top()
                m = re.compile(r"\s*=?\s*-?[\d.]*\s*(?:\\[A-Za-z]+|(?:true)?\s*[a-z]{2,4})?(?:\s*(?:plus|minus)\s*-?[\d.]+\s*[a-z]{2,4})*").match(top[0], top[1])
                top[1] = m.end() if m else top[1]
            elif kind == "w":  # \vrule width 0pt height 2ex
                while r.word("width", "height", "depth"):
                    self._args(["d"], r)
                out.append("")
            else:
                found = r.opt()
                out.append(found if found is not None else kind[1:])
        return out

    def _filled(self, body: str | Callable[[list[str]], str], args: list[str]) -> str:
        if not isinstance(body, str):
            return body(args)
        parts = re.split(r"#(#|\d)", body)
        return glue("#" if n % 2 and part == "#" else ("".join(args[int(part) - 1:int(part)]) if part != "0" else "") if n % 2 else part for n, part in enumerate(parts))

    def _call(self, name: str, r: Reader) -> None:
        """Put the text of a macro in front of what follows."""
        spec, body = self.macros[name]
        gap = "" if spec else r.space()
        text = self._filled(body, self._args(spec, r))
        self.steps += 1
        self.chars += len(text)
        if self.steps > STEPS_MAX or self.chars > CHARS_MAX:
            raise TooComplex
        if text.endswith("\\xspace"):
            text = text[:-7] + (" " if gap and re.match(r"[\w(\\$]", r.peek()) else "")
        r.push(text)

    def _unit(self, r: Reader) -> str:
        """The next argument for a script or an accent, complete with what a macro in it takes."""
        r.space()
        if r.peek() != "\\":
            return r.arg()
        token = r.token()
        body = self.macros.get(token[1:], ([], ""))[1]
        if isinstance(body, str) and body.startswith("\\" + OWN):
            token = body
        name = token[1:].removeprefix(OWN)
        if name in self.macros and name == token[1:]:
            spec = self.macros[name][0]
        elif name in ARGUMENTS:
            spec = ["m"] * ARGUMENTS[name]
        else:
            return token
        parts = [token]
        for kind in spec:
            if kind == "s":
                parts.append("*" if r.star() else "")
            elif kind == "m":
                parts.append("{" + r.arg() + "}")
            elif kind == "g":
                parts.append("{" + r.arg() + "}" if r.peek() == "{" else "")
            elif (found := r.opt()) is not None:
                parts.append(f"[{found}]")
        return "".join(parts)

    def expand(self, text: str, depth: int = 0) -> str:
        if depth > 60:
            raise TooComplex
        r, out = Reader(text), []  # type: Reader, list[str]
        while token := r.token():
            if token in "^_":
                space = r.space()
                if r.peek() == "\\":
                    unit = self._unit(r)
                    out.append(f"{token}{{{self.expand(unit, depth + 1)}}}" if unit[1:2].isalpha() else token + unit)
                else:
                    out += [token, space]
                continue
            if token[0] != "\\":
                out.append(_GERMAN_RE.sub(lambda m: GERMAN[m[0]], token) if self.language == "de" and '"' in token else token)
                continue
            name = token[1:]
            own = name.startswith(OWN)
            if own:
                name = name[len(OWN):]
                token = "\\" + name
            if name == "begin" or name == "end":
                out.append(self._environment(name, r))
            elif name in self.macros and not own:
                self._call(name, r)
            elif self._definition(name, r):
                pass
            elif name in ARGUMENTS:
                before = r.opt() if name == "sqrt" else None
                out.append(token + (f"[{self.expand(before, depth + 1)}]" if before is not None else "*" if r.star() else ""))
                for _ in range(ARGUMENTS[name]):
                    out.append("{" + self.expand(self._unit(r), depth + 1) + "}")
            elif RAW.fullmatch(name):
                out.append(token + ("*" if r.star() else ""))
                while (option := r.opt()) is not None:
                    out.append(f"[{option}]")
                r.space()
                if r.peek() == "{":
                    out.append("{" + r.arg() + "}")
            elif IF_RE.fullmatch(token):
                r.push(self._branch(name, r))
            elif re.sub(r"(?:true|false)$", "", "if" + name) in self.switches and name.endswith(("true", "false")):
                self.switches[re.sub(r"(?:true|false)$", "", "if" + name)] = name.endswith("true")
            elif name in ("usepackage", "RequirePackage", "documentclass", "LoadClass"):
                self._load(name, r)
            elif name in ("setdefaultlanguage", "setmainlanguage"):
                r.opt()
                self.language = LANGUAGES.get(r.arg().strip(), self.language)
            elif name == "csname":
                r.push("\\" + re.sub(r"[^A-Za-z@]", "", self.expand(self._until(r, "\\endcsname"), depth + 1)) + " ")
            elif name in ("verb", "lstinline", "mintinline"):
                out.append(self._verb(name, r))
            elif name in ("lstinputlisting", "inputminted", "verbatiminput", "VerbatimInput"):
                options = r.opt() or ""
                language = r.arg() if name == "inputminted" else ""
                path = r.arg()
                found = self.files.find(path, suffix="")
                out.append(self._listing(options, language, self.files.texts[found]) if found else "\n\n" + self.files.missing(path) + "\n\n")
            elif name in ("qty", "quantity") and "physics" in self.loaded and r.peek() in ("(", "[", "|", "\\"):
                r.push(self._in_brackets(r))
            elif name in QUANTITIES:
                option = r.opt()
                out.append(token + (f"[{option}]" if option is not None else ""))
                for kind in QUANTITIES[name]:
                    if kind == "u":
                        r.opt()
                        out.append("{" + expand_units(r.arg(), self.units, lambda x: self.expand(x, depth + 1)) + "}")
                    else:
                        out.append("{" + self.expand(r.arg(), depth + 1) + "}")
            elif self.acronyms and _GLOSSARY_RE.fullmatch(name):
                r.push(self._glossary(name, r))
            elif name in ("printglossary", "printglossaries", "printacronyms", "printnoidxglossary"):
                r.push(self._list_of_acronyms(r.opt() or ""))
            elif name == "xspace":
                out.append(" " if re.match(r"\w", r.peek()) else "")
            elif name not in ("else", "fi"):
                out.append(token)
        return glue(out)

    @staticmethod
    def _in_brackets(r: Reader) -> str:
        """\\qty(...) of the package physics: brackets that grow."""
        token = r.token() if r.peek() == "\\" else ""
        start = r.peek()
        end = {"(": ")", "[": "]", "|": "|"}.get(start)
        if not end:
            return token
        top, depth, at = r._top(), 0, 0
        text, begin = top
        for m in re.compile(r"\\.|[()\[\]|{}]", re.DOTALL).finditer(text, begin + 1):
            if m[0] == end and not depth:
                at = m.start()
                break
            depth += 1 if m[0] in ("{", start) else -1 if m[0] in ("}", end) else 0
            if depth < 0:
                break
        if not at:
            return token
        top[1] = at + 1
        return rf"\left{start} {text[begin + 1:at]} \right{end}"

    def _load(self, name: str, r: Reader) -> None:
        options, names = r.opt() or "", r.arg()
        self.loaded |= {n.strip() for n in names.split(",")}
        if "physics" in self.loaded:
            self.macros |= {k: v for k, v in PHYSICS.items() if k not in self.macros}
        if name == "documentclass":
            self.document_class, self.options = names.strip(), options
        if "biblatex" in names:
            self.cite_style = "".join(re.findall(r"style\s*=\s*([\w-]+)", options)[:1])
        found = [LANGUAGES[o] for o in re.findall(r"(?:main\s*=\s*)?([A-Za-z]+)(?=\s*(?:,|$))", options) if o in LANGUAGES] if name == "documentclass" or "babel" in names else []
        main = re.search(r"main\s*=\s*([A-Za-z]+)", options)
        if found:
            self.language = LANGUAGES.get(main[1], found[-1]) if main else found[-1]
        elif "ngerman" in names or names.strip() == "german":
            self.language = "de"
        self._style_file(names, ".cls" if name in ("documentclass", "LoadClass") else ".sty")

    def _verb(self, name: str, r: Reader) -> str:
        r.star()
        language = ""
        if name != "verb":
            r.opt()
            language = r.arg() if name == "mintinline" else ""
        language = CODE.get(language.lower(), language.lower())
        if r.peek() == "{":
            return self.code(re.sub(r"\$[^$]*\$", lambda m: re.sub(r"[$_^{}\\]", "", m[0]), r.arg()), language, False)
        top = r._top()
        mark = top[0][top[1]:top[1] + 1]
        end = top[0].find(mark, top[1] + 1) if mark else -1
        if end < 0:
            return ""
        text, top[1] = top[0][top[1] + 1:end], end + 1
        return self.code(text, language, False)

    def _listing(self, options: str, language: str, text: str) -> str:
        found = re.search(r"language\s*=\s*\{?(?:\[[^\]]*\])?\s*([\w+#-]+)", options)
        language = (language or (found[1] if found else "")).lower()
        first, last = (re.search(rf"{key}line\s*=\s*(\d{{1,6}})", options) for key in ("first", "last"))
        if first or last:
            text = "\n".join(text.split("\n")[max(0, int(first[1]) - 1) if first else 0:int(last[1]) if last else None])
        caption = re.search(r"(?<![a-z])(?:caption|title)\s*=\s*(\{(?:[^{}]|\{[^{}]*\})*\}|[^,]*)", options)
        label = re.search(r"label\s*=\s*\{?([^,{}]+)", options)
        code = self.code(text.strip("\n"), CODE.get(language, language), True)
        if not caption:
            return code
        return "\\begin{listing}" + code + "\\caption{" + caption[1].removeprefix("{").removesuffix("}") + "}" + (f"\\label{{{label[1].strip()}}}" if label else "") + "\\end{listing}"

    def _environment(self, kind: str, r: Reader) -> str:
        name = r.arg().strip()
        if kind == "begin" and re.fullmatch(r"(?:verbatim|Verbatim|lstlisting|minted|alltt|BVerbatim|spverbatim)\*?", name):
            options = r.opt() or ""
            return self._listing(options, r.arg() if name.startswith("minted") else "", r.environment(name))
        if name not in self.environments:
            return f"\\{kind}{{{name}}}"
        spec, begin, end = self.environments[name]
        self.steps += 1
        self.chars += len(begin) + len(end)
        if self.steps > STEPS_MAX or self.chars > CHARS_MAX:
            raise TooComplex
        r.push(self._filled(begin, self._args(spec, r)) if kind == "begin" else self._filled(end, []))
        return ""
