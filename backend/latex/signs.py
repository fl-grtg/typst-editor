"""Numbers with units (siunitx, units), chemistry (mhchem) and signs that Pandoc drops or reads wrong."""
from __future__ import annotations

import re
from collections.abc import Callable

from backend.latex.base import Base
from backend.latex.scan import Reader, glue

SIGNS = {
    "textendash": "\u2013", "textemdash": "\u2014", "checkmark": "\u2713", "Checkmark": "\u2713", "cmark": "\u2713", "xmark": "\u2717", "XSolidBrush": "\u2717", "textpm": "\u00b1", "texttimes": "\u00d7", "textdiv": "\u00f7", "textminus": "\u2212",
    "textrightarrow": "\u2192", "textleftarrow": "\u2190", "textuparrow": "\u2191", "textdownarrow": "\u2193", "permil": "\u2030", "textperthousand": "\u2030", "perthousand": "\u2030", "degree": "\u00b0",
    "textdegree": "\u00b0", "celsius": "\u00b0C", "textcelsius": "\u00b0C", "textonesuperior": "\u00b9", "texttwosuperior": "\u00b2", "textthreesuperior": "\u00b3", "textmugreek": "\u00b5", "textohm": "\u03a9",
    "textnumero": "\u2116", "textestimated": "\u212e", "textreferencemark": "\u203b", "textlangle": "\u27e8", "textrangle": "\u27e9", "textlnot": "\u00ac", "textsurd": "\u221a", "textbigcircle": "\u25cb",
    "textopenbullet": "\u25e6", "Square": "\u25a1", "Box": "\u25a1", "square": "\u25a1", "CheckedBox": "\u2611", "XBox": "\u2612", "blacksquare": "\u25a0", "bigstar": "\u2605", "male": "\u2642", "female": "\u2640",
    "officialeuro": "\u20ac", "geneuro": "\u20ac", "eurologo": "\u20ac", "euro": "\u20ac", "textinterrobang": "\u203d", "textborn": "\u2217", "textdied": "\u2020", "flq": "\u2039", "frq": "\u203a",
}
_DINGS = {37: "\u260e", 42: "\u261b", 43: "\u261e", 72: "\u2605", 108: "\u25cf", 110: "\u25a0", 115: "\u25b2", 116: "\u25bc", 117: "\u25c6", 119: "\u25d7", 168: "\u2663", 169: "\u2666", 170: "\u2665", 171: "\u2660",
          212: "\u2794", 213: "\u2192", 214: "\u2194", 215: "\u2195"}
_PREFIXES = dict(zip("yocto zepto atto femto pico nano micro milli centi deci deca deka hecto kilo mega giga tera peta exa zetta yotta kibi mebi gibi tebi".split(),
                     "y z a f p n \u00b5 m c d da da h k M G T P E Z Y Ki Mi Gi Ti".split(), strict=True))
_UNITS = dict(p.split(":") for p in (
    "metre:m meter:m gram:g second:s ampere:A kelvin:K mole:mol candela:cd becquerel:Bq degreeCelsius:\u00b0C celsius:\u00b0C coulomb:C farad:F gray:Gy hertz:Hz henry:H joule:J lumen:lm lux:lx newton:N ohm:\u03a9 "
    "pascal:Pa radian:rad siemens:S sievert:Sv steradian:sr tesla:T volt:V watt:W weber:Wb katal:kat day:d hour:h minute:min litre:l liter:L hectare:ha tonne:t degree:\u00b0 arcminute:\u2032 arcsecond:\u2033 "
    "percent:% bar:bar mmHg:mmHg angstrom:\u00c5 barn:b knot:kn nauticalmile:M neper:Np bel:B decibel:dB electronvolt:eV dalton:Da atomicmassunit:u astronomicalunit:au bit:bit byte:B euro:\u20ac kilogram:kg").split())
_SHORT = {n: n.replace("u", "\u00b5", 1) if n[0] == "u" else n.replace("ohm", "\u03a9") for n in (
    "fg pg ng ug mg g kg pm nm um mm cm dm m km as fs ps ns us ms s fmol pmol nmol umol mmol mol kmol pA nA uA mA A kA ul ml l hl uL mL L hL mHz Hz kHz MHz GHz THz mN N kN MN Pa kPa MPa GPa mohm kohm Mohm "
    "pV nV uV mV V kV nW uW mW W kW MW GW J uJ mJ kJ eV meV keV MeV GeV TeV kWh F fF pF nF uF H mH uH K dB T mT uT C").split()}
UNITS = {**_UNITS, **_SHORT}
UNIT_WORDS = {*UNITS, *_PREFIXES, "per", "square", "cubic", "squared", "cubed", "tothe", "raiseto", "of", "highlight", "cancel"}  # these belong to siunitx, whatever macros the document has
QUANTITIES = {"num": "n", "SI": "nu", "qty": "nu", "si": "u", "unit": "u", "ang": "n", "tablenum": "n", "complexnum": "n", "numlist": "n", "SIlist": "nu", "qtylist": "nu", "numrange": "nn", "SIrange": "nnu",
              "qtyrange": "nnu", "numproduct": "n", "qtyproduct": "nu"}  # n: number, u: unit
_NUMBER_RE = re.compile(r"\s*(<|>|\\(?:leq?|geq?|approx|sim|ll|gg)(?![a-z]))?\s*([+-]?)\s*([\d.,\s]*?)\s*(?:\((\d+)\))?\s*(?:(?:\\pm|\+-)\s*([\d.,]+))?\s*(?:[eEdD]\s*([+-]?\d+))?\s*")
_WORDS = {"de": ("bis", "und"), "fr": ("\u00e0", "et"), "es": ("a", "y"), "it": ("a", "e"), "nl": ("tot", "en"), "pl": ("do", "i")}
_ARROWS = {"->": r"\rightarrow", "<-": r"\leftarrow", "<->": r"\leftrightarrow", "<=>": r"\rightleftharpoons", "<=>>": r"\rightleftharpoons", "<<=>": r"\rightleftharpoons"}
_CE_RE = re.compile(r"(<=>>?|<<=>|<->|->|<-)(?:\[([^\[\]]*)\])?(?:\[([^\[\]]*)\])?|\^\s*(\{[^{}]*\}|[\d+-]+|.)|_\s*(\{[^{}]*\}|\d+|.)|(\$[^$]*\$)|(\\[A-Za-z]+)|(?<=[A-Za-z)\]}])(\d+)|([A-Z][a-z]?|[a-z]+)"
                    r"|(?<=[A-Za-z\d)\]])([+-])(?=\s|$|[)\]}])|(\s+)|(.)", re.DOTALL)


def _digits(text: str, comma: bool) -> str:
    text = re.sub(r"\s+", "", text).replace(",", ".")
    if text.startswith("."):
        text = "0" + text
    return text.replace(".", "{,}") if comma else text


def number(tex: str, comma: bool = False) -> str:
    """A number of siunitx as TeX for a formula."""
    m = _NUMBER_RE.fullmatch(tex[:200])
    if not m or not (m[3] or m[6]):
        return tex.strip()
    relation, sign, digits, error, deviation, power = m.groups()
    out = f"{relation or ''} {sign}{_digits(digits, comma)}".strip()
    if error:
        out += f"({error})"
    if deviation:
        out += rf" \pm {_digits(deviation, comma)}"
    if power:
        out = (f"({out})" if deviation else out) + (r" \times " if digits else "") + f"10^{{{int(power)}}}"
    return out


def unit(tex: str) -> list[tuple[str, str]]:
    """The units with their powers, in order: \\watt\\per\\metre\\squared -> [("W", ""), ("m", "-2")]"""
    out: list[tuple[str, str]] = []
    r = Reader(tex)
    prefix, power, per = "", "", False
    while token := r.token():
        name = token[1:] if token[0] == "\\" else ""
        if name in _PREFIXES:
            prefix += _PREFIXES[name]
        elif name == "per":
            per = True
        elif name in ("square", "cubic", "raiseto"):
            power = {"square": "2", "cubic": "3"}.get(name) or r.arg()
        elif name in ("squared", "cubed", "tothe") or token == "^":
            value = {"squared": "2", "cubed": "3"}.get(name) or r.arg()
            if out:
                out[-1] = (out[-1][0], ("-" if out[-1][1] == "-1" else "") + value.strip().lstrip("+"))
        elif name == "of" or token == "_":
            text = r.arg()
            if out:
                out[-1] = (f"{out[-1][0]}_{{{text}}}", out[-1][1])
        elif name in UNITS or name.isalpha() and name not in ("text", "mathrm", "highlight", "cancel", "ensuremath", "cdot"):
            out.append((prefix + UNITS.get(name, name), "-" + (power or "1") if per else power))
            prefix, power, per = "", "", False
        elif not name or token in ("\\%", "\\$"):
            for part in re.findall(r"[^\W\d_]+|[%$\u00b0\u20ac\u2032\u2033/()\d]", token.lstrip("\\")):
                if per and part in "()/":
                    continue
                out.append((prefix + part, "-" + (power or "1") if per else power))
                prefix, power, per = "", "", False
    return out


def _as_tex(parts: list[tuple[str, str]]) -> str:
    out = ""
    for name, power in parts:
        sub = re.fullmatch(r"(.*)_\{(.*)\}", name, re.DOTALL)
        shown = name if name in "/()" else f"\\text{{{(sub[1] if sub else name).replace('%', chr(92) + '%')}}}" + (f"_{{\\text{{{sub[2]}}}}}" if sub else "")
        out += ("" if not out or name in "/)" or out[-1] in "/(" else r"\,") + shown + (f"^{{{power}}}" if power else "")
    return out


def chemistry(tex: str) -> str:
    """\\ce{SO4^2- + H2O -> x} as TeX for a formula."""
    out: list[str] = []
    for m in _CE_RE.finditer(tex[:20_000]):
        arrow, above, below, up, down, formula, command, count, element, charge, space, other = m.groups()
        if arrow:
            out.append(rf" \xrightarrow[{chemistry(below)}]{{{chemistry(above or '')}}} " if (above or below) and arrow == "->" and "\\ce" not in tex else f" {_ARROWS[arrow]} ")
        elif up or down:
            out.append(("^" if up else "_") + "{" + (up or down).strip("{}") + "}")
        elif formula:
            out.append(formula[1:-1])
        elif command:
            out.append(command + " ")
        elif count:
            out.append(f"_{{{count}}}")
        elif element:
            out.append(f"\\text{{{element}}}")
        elif charge:
            out.append(f"^{{{charge}}}")
        elif space:
            out.append(r"\,")
        elif other not in "{}":
            out.append({"*": r"\cdot ", "+": "+", "-": "-", "=": "="}.get(other, other))
    return re.sub(r"\\,\s*([+=]|\\(?:right|left|x)[a-z]+)|([+=])\s*\\,", lambda n: f" {n[1] or n[2]} ", "".join(out))


class Signs(Base):
    def _options(self, given: str | None) -> tuple[bool, str]:
        """(a comma in numbers, the words between two numbers)"""
        options = self.x.unit_options + "," + (given or "")
        marker = re.findall(r"output-decimal-marker\s*=\s*\{?\s*([.,])|locale\s*=\s*(\w+)", options)
        phrase = re.findall(r"range-phrase\s*=\s*(\{(?:[^{}]|\{[^{}]*\})*\}|[^,]*)", options)
        words = re.sub(r"\\(?:text|,|;| |mbox)|[{}~]", " ", phrase[-1]) if phrase else f" {_WORDS.get(self.x.language, ('to', ''))[0]} "
        return bool(marker) and (marker[-1][0] == "," or marker[-1][1] in ("DE", "FR", "ZA")), words

    def quantity(self, name: str, r: Reader) -> tuple[str, str]:
        """A command of siunitx: (as TeX for a formula, as normal text if that is enough)"""
        given = r.opt()
        if name == "unit" and given and "=" not in given:  # \unit[5]{kg} of the package units
            return self._quantity([number(given)], unit(r.arg()), " ")
        kinds, numbers, units = QUANTITIES[name], [], []  # type: str, list[str], list[tuple[str, str]]
        comma, phrase = self._options(given)
        for kind in kinds:
            if kind == "u":
                r.opt()  # \SI{5}[\$]{}
                units = unit(r.arg())
            else:
                numbers.append(r.arg())
        if name == "ang":
            parts = [p.strip() for p in numbers[0].split(";")]
            shown = "".join(_digits(p, comma) + sign for p, sign in zip(parts, "\u00b0\u2032\u2033", strict=False) if p)
            return re.sub("[\u00b0\u2032\u2033]", lambda m: f"\\text{{{m[0]}}}", shown), shown.replace("{,}", ",").replace("-", "\u2212")
        if name.endswith("list"):
            numbers, phrase = numbers[0].split(";")[:200], ", "
        elif name.endswith("product"):
            numbers, phrase = re.split(r"\s*(?:x|\\times)\s*", numbers[0])[:20], " \u00d7 "
        return self._quantity([number(n, comma) for n in numbers], units, phrase, _WORDS.get(self.x.language, ("", "and"))[1] if name.endswith("list") else "")

    @staticmethod
    def _quantity(numbers: list[str], units: list[tuple[str, str]], phrase: str, last: str = "") -> tuple[str, str]:
        shown = _as_tex(units)
        tight = bool(units) and units[0][0] in "\u00b0\u2032\u2033"
        each = [n + ("" if tight or not (n and shown) else r"\,") + shown for n in numbers] if numbers else [shown]
        simple = not any(power or "_" in name for name, power in units) and not re.search(r"[\\^_$]", "".join(numbers))
        plain = "\\,".join(name.replace("%", "\\%") for name, _ in units)
        texts = [n.replace("{,}", ",").replace("-", "\u2212") + ("" if tight or not (n and plain) else "~") + plain for n in numbers] if numbers else [plain]
        between = [phrase] * (len(each) - 2) + [f" {last} " if last else phrase]
        tex = each[0] + "".join((r"\text{" + b + "}" if b.strip() else r"\,") + e for b, e in zip(between, each[1:], strict=False))
        text = texts[0] + "".join(b + e for b, e in zip(between, texts[1:], strict=False))
        return tex, text if simple else ""

    def sign(self, name: str, r: Reader, math: bool) -> str | None:
        """What stands for a command of these packages, None if it is not one. In a formula that is TeX for a formula."""
        if name in QUANTITIES:
            tex, text = self.quantity(name, r)
            return tex if math else text or self.items.inline({"type": "math", "tex": tex, "display": False})
        if name in ("ce", "ch", "cf", "bond"):
            tex = chemistry(r.arg()) if name != "bond" else "-"
            return tex if math else self.items.inline({"type": "math", "tex": tex, "display": False})
        if name in ("unitfrac", "unitfracs"):
            amount, above, below = r.opt(), r.arg(), r.arg()
            tex = (number(amount) + r"\," if amount else "") + rf"\frac{{{_as_tex(unit(above))}}}{{{_as_tex(unit(below))}}}"
            return tex if math else self.items.inline({"type": "math", "tex": tex, "display": False})
        if name == "EUR":
            amount = r.arg().strip() if r.peek() == "{" else ""
            text = f"{amount}~\u20ac" if amount else "\u20ac"
        elif name == "ding":
            code = r.arg().strip()
            n = int(code) if code.isdigit() and len(code) < 4 else 0
            text = _DINGS.get(n) or (chr(0x2700 + n - 32) if 33 <= n <= 126 else chr(0x2761 + n - 161) if 161 <= n <= 167 else chr(0x2460 + n - 172) if 172 <= n <= 181 else chr(0x2776 + n - 182)
                                     if 182 <= n <= 211 else chr(0x2798 + n - 216) if 216 <= n <= 254 else "?")
        elif name in SIGNS and not (math and name in ("checkmark", "square", "Box", "bigstar", "blacksquare")):
            text = SIGNS[name]
        else:
            return None
        if name in SIGNS or not text.startswith(tuple("0123456789")) and name == "EUR":
            r.space()  # as after every command without an argument
        return f"\\text{{{text}}}" if math else text


def expand_units(tex: str, own: dict[str, str], macros: Callable[[str], str], depth: int = 0) -> str:
    """The argument with units: names that siunitx knows stay, own units and macros are put in."""
    r, out = Reader(tex), []
    while token := r.token():
        name = token[1:] if token[0] == "\\" else ""
        if name in own and depth < 5:
            out.append(expand_units(own[name], own, macros, depth + 1))
        elif name in UNIT_WORDS or not name.isalpha():
            out.append(token)
        else:
            out.append(macros(token))
    return glue(out)
