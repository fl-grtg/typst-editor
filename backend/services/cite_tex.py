"""TeX formulas of paper titles as Unicode text: Typst prints TeX in a .bib field literally."""
from __future__ import annotations

import re
import unicodedata

SUP = str.maketrans("0123456789+-=()ni", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ")
SUB = str.maketrans("0123456789+-=()aeox", "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₒₓ")
_SYMBOLS = {
    "to": "→", "rightarrow": "→", "longrightarrow": "→", "leftarrow": "←", "leftrightarrow": "↔", "Rightarrow": "⇒", "Leftrightarrow": "⇔", "mapsto": "↦",
    "times": "×", "cdot": "·", "pm": "±", "mp": "∓", "div": "÷", "ast": "∗", "star": "⋆", "circ": "∘", "bullet": "•", "otimes": "⊗", "oplus": "⊕",
    "leq": "≤", "le": "≤", "leqslant": "≤", "geq": "≥", "ge": "≥", "geqslant": "≥", "lt": "<", "gt": ">", "ll": "≪", "gg": "≫", "neq": "≠", "ne": "≠",
    "approx": "≈", "sim": "∼", "simeq": "≃", "cong": "≅", "equiv": "≡", "propto": "∝", "lesssim": "≲", "gtrsim": "≳", "perp": "⊥", "parallel": "∥",
    "in": "∈", "notin": "∉", "subset": "⊂", "subseteq": "⊆", "supset": "⊃", "cup": "∪", "cap": "∩", "setminus": "∖", "emptyset": "∅",
    "wedge": "∧", "vee": "∨", "forall": "∀", "exists": "∃", "mid": "|", "vert": "|", "Vert": "‖", "ldots": "…", "dots": "…", "cdots": "⋯",
    "quad": " ", "qquad": " ", "backslash": "\\"}
_LETTERS = {  # a space after them only ends the command
    "infty": "∞", "partial": "∂", "nabla": "∇", "sum": "∑", "prod": "∏", "int": "∫", "ell": "ℓ", "hbar": "ℏ", "prime": "′", "dagger": "†", "dag": "†", "ddagger": "‡",
    "langle": "⟨", "rangle": "⟩", "lbrace": "{", "rbrace": "}", "aleph": "ℵ", "Re": "ℜ", "Im": "ℑ", "degree": "°", "imath": "ı", "jmath": "ȷ",
    "varepsilon": "ε", "varphi": "φ", "vartheta": "ϑ", "varrho": "ϱ", "varsigma": "ς", "varpi": "ϖ", "varkappa": "ϰ"}
_FUNCTIONS = {"sin", "cos", "tan", "cot", "sinh", "cosh", "tanh", "log", "ln", "exp", "lim", "sup", "inf", "max", "min", "det", "dim", "ker", "deg", "gcd", "arg", "Pr", "mod", "bmod"}
_STYLES = {"mathcal", "mathbb", "mathrm", "mathbf", "mathit", "mathsf", "mathtt", "mathfrak", "mathscr", "boldsymbol", "pmb", "bm", "mbox", "hbox", "text", "textit", "textbf",
           "textrm", "textsf", "operatorname", "ensuremath", "rm", "cal", "bf", "it", "sf", "displaystyle", "textstyle", "scriptstyle", "limits", "nolimits",
           "left", "right", "big", "Big", "bigl", "bigr", "Bigl", "Bigr", "bigg", "Bigg"}
_ACCENTS = {"bar": "\u0304", "overline": "\u0304", "hat": "\u0302", "widehat": "\u0302", "tilde": "\u0303", "widetilde": "\u0303", "vec": "\u20d7", "dot": "\u0307", "ddot": "\u0308", "not": "\u0338"}
_SPACES = {",": " ", ";": " ", ":": " ", " ": " ", "\\": " ", "!": "", "|": "‖"}
_TOKEN = re.compile(r"\\[A-Za-z]+|\\.|\s+|.", re.DOTALL)
_DEPTH = 20
_HIDE = str.maketrans("\\{}", "\ue000\ue001\ue002")
_SHOW = str.maketrans("\ue000\ue001\ue002", "\\{}")
# $$...$$, then $...$: with TeX inside as it comes, else only without inner spaces, so prices stay prices.
_FORMULA = re.compile(r"(?<!\\)(?:\$\$([^$]{1,500})\$\$|\$(?=[^$]*[\\^_{])([^$]{1,500})(?<!\\)\$|\$(?=\S)([^$]{1,300}?)(?<=\S)\$(?!\d))")


class _Unknown(ValueError):
    """Nothing this module can write as plain text without changing what it says."""


def script(text: str, table: dict[int, int], mark: str) -> str:
    """Unicode super- or subscript, or the text behind `mark` when a character has none."""
    text = text.replace("\u2212", "-")
    if all(ord(c) in table for c in text):
        return text.translate(table)
    if mark == "^" and set(text) <= set("′†‡*∗∘°"):  # raised already
        return text.replace("∘", "°")
    return mark + (text if not mark or re.fullmatch(r"[+-]?[^\W_]+|.", text) else f"({text})")


def fraction(over: str, under: str) -> str:
    return "/".join(x if re.fullmatch(r"[\w.√′]+", x) else f"({x})" for x in (over.strip(), under.strip()))


class _Reader:
    def __init__(self, src: str) -> None:
        self.tokens = _TOKEN.findall(src)[::-1]

    def skip_space(self) -> bool:
        spaced = False
        while self.tokens and self.tokens[-1].isspace():
            self.tokens.pop()
            spaced = True
        return spaced

    def group(self, depth: int) -> str:
        """Text up to the closing brace, or up to the end at depth 0."""
        if depth > _DEPTH:
            raise _Unknown
        out = ""
        while self.tokens:
            token = self.tokens.pop()
            if token == "}":
                if not depth:
                    raise _Unknown
                return out
            if token in "^_":
                out = out.rstrip() + script(self.argument(depth), SUP if token == "^" else SUB, token)
            elif token in (r"\frac", r"\tfrac", r"\dfrac"):
                text = fraction(self.argument(depth), self.argument(depth))
                self.skip_space()
                follows = bool(self.tokens) and (self.tokens[-1].isalnum() or self.tokens[-1][0] in "\\{")
                out += (" " if out[-1:].isalnum() else "") + text + (" " if follows else "")
            else:
                tight = token[1:] in _SYMBOLS and out[-1:].strip()  # f\circ g: the space only ends the command
                out += self.atom(token, depth)
                if tight:
                    self.skip_space()
        if depth:
            raise _Unknown
        return out

    def argument(self, depth: int) -> str:
        self.skip_space()
        while self.tokens:
            token = self.tokens.pop()
            if token in ("}", "^", "_", r"\frac"):
                break
            if text := self.atom(token, depth).strip():
                return text
            if token == "{":
                return ""
        raise _Unknown

    def atom(self, token: str, depth: int) -> str:
        if token == "{":
            return self.group(depth + 1)
        if token.isspace() or token == "~":
            return " "
        if token == "'":
            return "′"
        if token[0] != "\\" or len(token) == 1:
            return token
        name = token[1:]
        if not name.isalpha() or not name.isascii():
            if name in _SPACES:
                return _SPACES[name]
            if name in "{}$%&#_":
                return name
            raise _Unknown
        if name in _SYMBOLS:
            return _SYMBOLS[name]
        if name in _FUNCTIONS:
            following = self.tokens[-1][0] if self.tokens else ""
            return name + (" " if following == "\\" else "")
        spaced = self.skip_space()
        following = self.tokens[-1] if self.tokens else ""
        end = " " if spaced and following and (following in "=<>+-" or following[1:] in _SYMBOLS) else ""
        if name in _STYLES:
            if name in ("left", "right") and self.tokens and self.tokens[-1] == ".":
                self.tokens.pop()
            return ""
        if name in _LETTERS:
            return _LETTERS[name] + end
        if name in _ACCENTS:
            text = self.argument(depth)
            if len(text) != 1 and not (name in ("bar", "overline") and text.isalpha()):
                raise _Unknown
            return unicodedata.normalize("NFC", "".join(c + _ACCENTS[name] for c in text)) + end
        if name == "sqrt":
            if self.tokens and self.tokens[-1] == "[":
                raise _Unknown
            text = self.argument(depth)
            return "√" + (text if re.fullmatch(r"[^\W_]+", text) else f"({text})")
        letter = name[3:] if re.match(r"var[A-Z]", name) else name
        try:  # Unicode spells it lamda
            return unicodedata.lookup(f"GREEK {'CAPITAL' if letter[0].isupper() else 'SMALL'} LETTER {letter.upper().replace('LAMBDA', 'LAMDA')}") + end
        except KeyError:
            pass
        raise _Unknown


def _text(m: re.Match[str]) -> str:
    src = next(g for g in m.groups() if g is not None)
    try:
        return " ".join(_Reader(src).group(0).split())
    except _Unknown:  # better the TeX as deposited than a title that says something else
        return m[0].translate(_HIDE)


def formulas(text: str) -> str:
    """Formulas resolved. One without a plain form stays as TeX, hidden from later clean-up until show()."""
    return _FORMULA.sub(_text, re.sub("[\ue000-\ue002]", "", text))


def show(text: str) -> str:
    return text.translate(_SHOW)
