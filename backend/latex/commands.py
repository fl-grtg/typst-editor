"""Commands of common packages that Pandoc does not know, written with commands it knows."""
from __future__ import annotations

import re
from collections.abc import Callable

# Arguments: m = mandatory, o = optional, s = a star, O<text> = optional with a default. The text can use #1, #2, ...
Macro = tuple[list[str], "str | Callable[[list[str]], str]"]


def _table(text: str) -> dict[str, Macro]:
    out: dict[str, Macro] = {}
    for line in text.strip().splitlines():
        names, spec, body = (part.strip(" ") for part in line.split("|", 2))
        for name in names.split():
            out[name] = (list(spec), body.replace("<gap>", " ").replace("<par>", "\n\n"))
    return out


# Commands of common packages that Pandoc does not know, and layout that must not leave its arguments in the text.
BUILTIN = _table(r"""
resizebox | smmm | #4
scalebox rotatebox adjustbox foreignlanguage texorpdfstring | mm | #2
includestandalone | om | \tikz{};
textcolor colorbox | omm | #3
parbox | ooomm | #5
raisebox | moom | #4
smash | om | #2
fcolorbox | ommm | #4
framebox makebox | oom | #3
mathclap mathllap mathrlap | m | {#1}
mbox hbox textnormal textup textrm textmd | m | \text{#1}
centerline leftline rightline textsf hl fbox | m | #1
fontsize setlength addtolength settowidth markboth setkomafont addtokomafont DeclareGraphicsRule newglossarystyle | mm |
definecolor colorlet addcontentsline | mmm |
hypersetup geometry lstset tikzset usetikzlibrary pgfplotsset pgfplotstableset pagestyle thispagestyle markright pagenumbering hyphenation bstctlcite index | m |
shorttitle shortauthors shortauthor titlerunning authorrunning journalname tocauthor toctitle linespread selectlanguage fontfamily fontseries fontshape setstretch stepcounter | m |
setcopyright copyrightyear acmYear acmDOI acmBooktitle acmISBN acmJournal acmVolume acmNumber acmArticle acmMonth acmPrice acmConference settopmatter citestyle setcitestyle | om |
received revised accepted editor pacs preprint IEEEpubid ihead ohead chead ifoot ofoot orcidlink orcid orcidID IEEEmembership crefalias | m |
lhead chead rhead lfoot cfoot rfoot fancyhf fancyhead fancyfoot captionsetup rowcolor cellcolor columncolor ccsdesc pdfbookmark color | om |
rowcolors | ommm |
titlespacing | smmmm |
titleformat | smommmm |
rule | omm |
vrule hrule | w |
surd | | \text{√}
RMrm | | \rm
vspace enlargethispage | sm |
hspace | sm | <gap>
phantom hphantom vphantom | m |
pagebreak nopagebreak linebreak nolinebreak displaybreak footnotemark allowdisplaybreaks printbibheading balance | o |
clearpage cleardoublepage newpage par bigskip medskip smallskip bigbreak endgraf vfill vfil vss | | <par>
hfill hfil hss dotfill hrulefill | | <gap>
noindent indent centering raggedright raggedleft raggedbottom flushbottom onecolumn null protect sloppy fussy singlespacing onehalfspacing | |
doublespacing small footnotesize scriptsize tiny normalsize large Large LARGE huge Huge makeatletter makeatother listofalgorithms printindex makeindex linenumbers | |
flushcolsend unskip ignorespaces relax leavevmode normalfont rmfamily sffamily mdseries upshape boldmath unboldmath IEEEpeerreviewmaketitle IEEEoverridecommandlockouts FloatBarrier | |
arraybackslash strut mathstrut displaylimits nolinenumbers goodbreak break nobreak ignorespacesafterend global long expandafter noexpand maketitle nolimits makeglossaries | |
hskip vskip kern mkern mskip | d | <gap>
parskip parindent itemsep topsep parsep partopsep tabcolsep textfloatsep floatsep intextsep hfuzz vfuzz emergencystretch baselineskip lineskip tolerance hbadness vbadness widowpenalty clubpenalty | d |
abovedisplayskip belowdisplayskip abovecaptionskip belowcaptionskip arraycolsep hoffset voffset textheight oddsidemargin evensidemargin topmargin headheight headsep columnsep | d |
tabularnewline | o | \\
notag | | \nonumber
nicefrac sfrac flatfrac | mm | \frac{#1}{#2}
mathbbm mathds mathbbold | m | \mathbb{#1}
Hat | m | \hat{#1}
Bar | m | \bar{#1}
Tilde | m | \tilde{#1}
Vec | m | \vec{#1}
Dot | m | \dot{#1}
ket | m | \left|#1\right\rangle
bra | m | \left\langle #1\right|
abs | sm | \left|#2\right|
norm | sm | \left\|#2\right\|
dd | om | \mathrm{d}^{#1}#2
vb | sm | \mathbf{#2}
vu | sm | \hat{\mathbf{#2}}
Tr | | \operatorname{Tr}
bmod | | \operatorname{mod}
slashed | m | \cancel{#1}
intertext shortintertext | m | \text{#1}\\
subsubsubsection | sm | \paragraph{#2}
onlinecite citenum citeonline | m | \cite{#1}
subcaptionbox | smom | \subfloat[#2]{#4}
IEEEPARstart | mm | #1#2
lettrine | omm | #2#3
printbibliography | o | \bibliography[#1]{}
TABLE | mmm | \caption{#1}#2<par>#3
FIGURE | mmm | #1\caption{#2}<par>#3
mathinner mathopen mathclose mathpunct lefteqn rlap llap indices | m | #1
mathchoice | mmmm | #1
prescript | mmm | {}^{#1}_{#2}#3
tensor | omm | #2#3
xmapsto | om | \overset{#2}{\mapsto}
xhookrightarrow | om | \overset{#2}{\hookrightarrow}
xleftrightarrow | om | \overset{#2}{\leftrightarrow}
accentset | mm | \overset{#1}{#2}
underaccent | mm | \underset{#1}{#2}
widecheck | m | \check{#1}
hdotsfor | om | \dots
trianglelefteqslant | | \trianglelefteq
thicksim | | \sim
thickapprox | | \approx
varlimsup | | \limsup
injlim varinjlim | | \operatorname*{lim}
mathellipsis | | \ldots
idotsint | | \int\cdots\int
rightarrowfill | | \longrightarrow
leftarrowfill | | \longleftarrow
dashedrightarrow | | \dashrightarrow
bigm | | \big
Bigm | | \Big
biggm | | \bigg
Biggm | | \Bigg
lower raise | d |
""")


def _derivative(d: str) -> Callable[[list[str]], str]:
    """\\dv{x}, \\dv[2]{f}{x} and \\pdv{f}{x}{y} of physics and derivative."""
    def show(a: list[str]) -> str:
        by = [x.strip() for x in a[3].split(",")] if a[3] else []
        if a[4]:
            by.append(a[4])
        order = a[1] or (str(len(by)) if len(by) > 1 else "")
        power = f"^{{{order}}}" if order else ""
        below = f" {d} ".join(by) if len(by) > 1 else (by[0] if by else a[2]) + power
        return rf"\frac{{{d}{power} {a[2] if by else ''}}}{{{d} {below}}}"
    return show


def _brackets(a: list[str]) -> str:
    return rf"\left\langle {a[0]} \middle| {a[1]} \right\rangle" if a[1] else rf"\left\langle {a[0]} \right\rangle"


def pair(left: str, right: str) -> Callable[[list[str]], str]:
    return lambda a: rf"\left{left} {a[2]} \right{right}" if a[0] or a[1] else f"{left} {a[2]} {right}"


def _rule(a: list[str]) -> str:
    """\\inferrule[Name]{premises}{conclusion}"""
    over, under = (re.sub(r"\\\\(?:\[[^\]]*\])?|\\and(?![A-Za-z])", r"\\quad ", part) for part in a[2:])
    label = re.sub(r"\\(?:color|vspace|hspace)\s*\{[^{}]*\}|\\[A-Za-z]+|[{}$]", "", a[1])
    name = re.search(r"(?:^(?!\s*\w+\s*=)|(?:Left|Right|Lab|left|right|lab)\s*=)([^,=]+)", label)
    return rf"\frac{{{over or ' '}}}{{{under or ' '}}}" + (rf"\;\text{{({name[1].strip()})}}" if name and name[1].strip() else "")


CALLS: dict[str, Macro] = {
    "inferrule": (["s", "o", "m", "m"], _rule),
    **dict.fromkeys(("dv", "odv", "derivative"), (list("somgg"), _derivative("d"))), **dict.fromkeys(("pdv", "partialderivative"), (list("somgg"), _derivative(r"\partial"))),
    "braket": (list("mg"), _brackets), "ip": (list("mg"), _brackets), "innerproduct": (list("mg"), _brackets),
    "expval": (list("smg"), lambda a: rf"\left\langle {a[2]} \middle| {a[1]} \middle| {a[2]} \right\rangle" if a[2] else rf"\left\langle {a[1]} \right\rangle"),
    **dict.fromkeys(("ketbra", "op", "outerproduct", "dyad"), (list("mg"), lambda a: rf"\left|{a[0]}\right\rangle\left\langle {a[1] or a[0]}\right|")),
}
PHYSICS = _table(r"""
div divergence | | \nabla\cdot
grad gradient | | \nabla
curl | | \nabla\times
laplacian | | \nabla^{2}
vdot | | \cdot
cross crossproduct cp | | \times
mel matrixel matrixelement | smmm | \left\langle #2 \middle| #3 \middle| #4 \right\rangle
comm commutator | smm | \left[ #2, #3 \right]
acomm anticommutator pb poissonbracket | smm | \left\{ #2, #3 \right\}
order | sm | \mathcal{O}\left(#2\right)
va | sm | \vec{\mathbf{#2}}
eval evaluated | sm | \left. #2 \right|
qq | sm | \quad\text{#2}\quad{}
qand | | \quad\text{and}\quad{}
qif | | \quad\text{if}\quad{}
tr trace | | \operatorname{tr}
rank | | \operatorname{rank}
""")
