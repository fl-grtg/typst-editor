"""Real Word and LaTeX exports with Typst and Pandoc. Skipped without Pandoc; CI installs it (REQUIRE_PANDOC)."""
import io
import re
import shutil
import time
import zipfile

import pytest
from docx_samples import png
from fastapi import HTTPException

from backend import convert_check, convert_export, pandoc, render

try:
    pandoc.command()
except HTTPException:
    pytest.skip("needs Pandoc 3.15", allow_module_level=True)
if not shutil.which("typst"):
    pytest.skip("needs Typst", allow_module_level=True)

BIB = b"""@book{kant, title = {Kritik & Vernunft 100%}, author = {Kant, Immanuel}, year = 1781, publisher = {Hartknoch}}
@article{noether, title = {Invariante Variationsprobleme}, author = {Noether, Emmy}, year = 1918, journal = {Nachrichten}}
"""
MAIN = r"""#set document(title: "Wärme & Kälte", author: "Ada Beispiel")
#set text(lang: "de")
#set heading(numbering: "1.1")
#set math.equation(numbering: "(1)")
#align(center)[#title()

Ada Beispiel]
#outline()
= Einleitung <intro>
Ein *fetter*, _kursiver_ Text mit #link("https://example.org/a_b")[Link] und Note.#footnote[In der Note.] Siehe @part, @tab, @fig und @eq.
- Punkt
  + eins
#include "chapters/part.typ"
#bibliography("refs.bib")
"""
PART = r"""= Teil <part>
Nach @kant[S. 3] und #cite(<noether>, form: "prose") gilt \\input{evil} \$x\$ 5 % & \_.
$ a &= b/2 \ &= sqrt(c) $ <eq>
Inline $x^2$.
#figure(table(columns: 2, align: (left, right), table.header([Stoff], [Wert]), table.cell(colspan: 2)[beide], [Al], [12]), caption: [Metalle]) <tab>
#figure(image("../img/a.png", width: 2cm), caption: [Ein Bild]) <fig>
```py
print("a\\b")
```
"""
FILES = [("chapters/part.typ", PART.encode()), ("img/a.png", png()), ("refs.bib", BIB)]


NOTES = """Absatz #footnote[Nabsatz] und#footnote[Nohne#footnote[Ninnen]] weiter.
#table(columns: 2)[Zelle #footnote[Nzelle]][b]
= Kopf #footnote[Nkopf]
- Punkt #footnote[Npunkt]
#quote(block: true)[Zitat #footnote[Nzitat]]
/ Wort #footnote[Nwort]: Sinn #footnote[Nsinn]
#figure([Inhalt], caption: [Unterschrift #footnote[Nbild]])
#grid(columns: 2)[Links #footnote[Nlinks]][Rechts]
*fett #footnote[Nfett]* #box[Kasten #footnote[Nkasten]]
"""
# Every kind of element, also inside each other. No word of it may get lost.
EVERYTHING = r"""#set document(title: "Alles Mögliche", author: "Ada Beispiel")
#set page(numbering: "1", header: context counter(page).display())
#set heading(numbering: "1.A")
#set math.equation(numbering: "(1)")
#title()
#outline()
#outline(target: figure.where(kind: table), title: [Tabellenliste])
""" + NOTES + r"""
== Formel $E = m c^2$ im Titel <formel>
$ overline(x y) + underline(z) &= cancel(a b) quad c \ &= d + "Größe" + ä $ <eq>
Inline $x' x'' prime + alpha + sin beta + mat(1, 2; 3, 4) + RR + upright(d)$ und @eq, @formel, @codebild, @tab, @def, @kant[S. 12], #cite(<noether>, form: "prose").
#figure(```py
def codewort(): pass
```, caption: [Programm]) <codebild>
#figure($ q = r $, caption: [Formelbild $ o = p $])
#figure(box[Kastentext $k$], caption: [Kastenbild])
#figure(grid(columns: 2, ```c
int gitter;
```, image("img/a.png")), caption: [Gitterbild])
#figure([Davor $ s = t $ danach `inlinecode`], caption: [Mischbild])
#figure(table(columns: 2, table.header([Stoff], [Wert]), [Al $u$], ```sh
zellcode
```, table.cell(colspan: 2)[beide #table(columns: 1)[innen]]), caption: [Metalle]) <tab>
/ Begriff: #figure(table[Defzelle], caption: [Deftabelle]) <def>
/ Nochmal: $ v = w $
  - Liste
3. drei
4. vier
#enum.item(9)[neun]
#enum(numbering: "a)")[Buchstabe][Zweitens]
#enum(numbering: "(I)", start: 4)[Römisch][Fünftens]
#enum(numbering: "1.", reversed: true)[Letztes][Erstes]
#enum(numbering: n => [Schritt #n:])[Machen][Prüfen]
#[#set enum(numbering: "1.a)", full: true)
+ Oben
  + Unten]
#[#set enum(numbering: "1.a)")
+ Außen
  + Innen]
#quote(block: true, attribution: [Autorin])[Gesagt]
#underline[unter] #strike[durch] #highlight[gelb] #smallcaps[klein] #super[hoch] #sub[tief] #overline[drüber] _kursiv_ #emph[*beides*] zusammen*gesetzt*es Wort
#rect[Rechteck] #align(center)[Mitte] #columns(2)[Spalte] #stack(dir: ltr)[Eins][Zwei] #rotate(9deg)[Dreh] #pad(1pt)[Rand] #place(top)[Oben] #move(dx: 1pt)[Schub] #block(inset: 1pt)[Block]
≤ ≈ ≠ ∞ ⇒ ₁ ⅓ ′ ℝ ① ẞ x₂y — „Anführung“ 50 % & \input{nichts} a\_b #link("https://example.org/a_b")[Verweis] \
```
\end{verbatim} Ausbruch
  Einzug
```
#bibliography("refs.bib")
"""


def export(kind, main, files=()) -> dict:
    return convert_export.convert(kind, main, [("__doc__.typ", main.encode()), *files])


def parts(data) -> dict[str, str]:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        assert z.testzip() is None
        return {n: z.read(n).decode("utf-8", "replace") for n in z.namelist()}


def tex(main, files=()) -> tuple[str, dict]:
    out = export("tex", main, files)
    text = parts(out["data"])["main.tex"] if out["suffix"] == "zip" else out["data"].decode()
    return text.split("\\begin{document}")[1], out


def word(main, files=()) -> tuple[str, dict]:
    out = export("docx", main, files)
    return parts(out["data"])["word/document.xml"], out


def code(main, files=(), kind="docx") -> dict:
    with pytest.raises(HTTPException) as e:
        export(kind, main, files)
    assert e.value.status_code == 422
    detail: dict = e.value.detail  # type: ignore[assignment]
    return detail


def test_latex_report():
    text, out = tex(MAIN, FILES)
    assert out["suffix"] == "zip" and out["issues"] == {}
    files = parts(out["data"])
    assert sorted(files) == ["figures/figure-1.png", "main.tex", "references.bib"]
    assert "pdflang={de}" in files["main.tex"] and "ngerman" in files["main.tex"]
    assert r"Kritik \& Vernunft 100\%" in files["references.bib"]
    for part in [r"\title{Wärme \& Kälte}\author{Ada Beispiel}", r"\@starttoc{toc}", r"\section{Einleitung}\label{intro}", r"\textbf{fetter}", r"\emph{kursiver}",
                 r"\href{https://example.org/a_b}{Link}", r"\footnote{In der Note.}", r"Abschnitt~\ref{part}, Tabelle~\ref{tab}, Abbildung~\ref{fig} und Gleichung~\ref{eq}",
                 r"\autocite[{S. 3}]{kant}", r"\textcite{noether}", r"\begin{equation}\label{eq}", r"\begin{aligned}", r"\frac{b}{2}", r"\sqrt{c}", r"\(x^{2}\)",
                 r"\caption{Metalle}\label{tab}", r"\multicolumn{2}", r"\includegraphics[width=56.69", r"\caption{Ein Bild}\label{fig}", 'print("a\\\\b")', r"\printbibliography[heading=none]"]:
        assert part in text, (part, text)
    assert r"\textbackslash input\{evil\}" in text and r"\$x\$ 5 \% \& \_." in text and "\\input{" not in text


def test_word_report():
    text, out = word(MAIN, FILES)
    assert out["suffix"] == "docx" and out["issues"] == {}
    plain = re.sub(r"<[^>]+>", "", re.sub(r"</w:p>", "\n", text)).replace("\u00a0", " ")
    for part in ["Wärme &amp; Kälte", "Ada Beispiel", "1 Einleitung", "2 Teil", "Abschnitt 2, Tabelle 1, Abbildung 1 und Gleichung 1", "[1, S. 3]", "Tabelle 1: Metalle", "Abbildung 1: Ein Bild", "\\input{evil}",
                 "Kritik &amp; Vernunft 100%", "(1)"]:
        assert part in plain, (part, plain)
    assert text.count("<m:oMath>") >= 2 and "<m:f>" in text and "<m:rad>" in text and "<m:m>" in text and "<m:eqArr>" not in text  # equations that Word can edit
    assert '<w:pStyle w:val="Heading1"' in text and '<w:gridSpan w:val="2"' in text and "TOC \\o" in text and "<w:footnoteReference" in text and "<a:blip" in text
    anchors = set(re.findall(r'<w:hyperlink w:anchor="([^"]+)"', text))
    assert anchors and anchors <= set(re.findall(r'<w:bookmarkStart [^>]*w:name="([^"]+)"', text))
    files = parts(out["data"])
    assert "In der Note." in files["word/footnotes.xml"] and 'w:val="de"' in files["word/styles.xml"] + files["word/settings.xml"]
    assert "<dc:title>Wärme &amp; Kälte</dc:title>" in files["docProps/core.xml"] and "<dc:creator>Ada Beispiel</dc:creator>" in files["docProps/core.xml"]


def test_numbers_are_the_ones_of_typst():
    text, _ = tex("""#set heading(numbering: "A.1")
#set math.equation(numbering: "(1.a)")
#counter(figure.where(kind: table)).update(4)
= Eins <a>
#figure(table[x], caption: [T], supplement: [Tafel]) <t>
#counter(math.equation).update(6)
$ x $ <e>
@a, @t, @e""")
    assert r"\renewcommand{\thesection}{A}" in text and r"\renewcommand{\thetable}{5}" in text and r"\tag{7}" in text
    assert r"\renewcommand{\tablename}{Tafel}" in text and r"\ref{a}, Tafel~\ref{t}, Equation~\ref{e}" in text


def test_numbers_that_depend_on_the_chapter():
    main = """#set heading(numbering: "1.1")
#let by-chapter(n) = numbering("1.1", counter(heading).get().first(), n)
#set math.equation(numbering: n => [(#by-chapter(n))])
#set figure(numbering: by-chapter)
= Eins
$ x $ <e>
#figure(table[x], caption: [T]) <t>
= Zwei
$ y $
@e, @t"""
    text, _ = tex(main)
    assert r"\tag{1.1}\label{e}" in text and r"\tag{2.2}" in text and r"\renewcommand{\thetable}{1.1}" in text and r"\caption{T}" in text
    text, _ = word(main)
    assert "(1.1)" in text and "(2.2)" in text


def test_language_and_layout_inside_a_template():
    template = b"""#let paper(body) = { set text(lang: "fr"); set page(columns: 2)
  layout(size => block(width: size.width / 2)[Dans la mise en page])
  align(center)[Premi\xc3\xa8re]
  align(center)[Deuxi\xc3\xa8me]
  place(top, rect(width: 1cm, height: 1cm, fill: red))
  grid(columns: 2, [Gauche], [Droite])
  body }"""
    main = '#import "t.typ": paper\n#show: paper\n= Titre\nTexte.\n\nEncore.'
    text, out = tex(main, [("t.typ", template)])
    assert out["issues"] == {} and out["suffix"] == "tex" and "pdflang={fr}" in out["data"].decode()
    assert re.search(r"Dans la mise en page\s+Première\n\nDeuxième\n\nGauche\n\nDroite", text), text


def test_drawings_become_pictures_and_are_reported():
    main = '#figure(box(width: 3cm, height: 1cm, { place(line(end: (3cm, 1cm))); place(dx: 1cm)[Kasten] }), caption: [Skizze])\n#circle(radius: 5mm)'
    text, out = tex(main)
    assert out["issues"] == {"picture": 1} and text.count("\\includegraphics") == 2  # the circle has no text to lose
    assert parts(out["data"])["figures/figure-1.pdf"].startswith("%PDF-") and "Skizze" in text
    text, out = word(main)
    assert out["issues"] == {"picture": 1} and text.count("<a:blip") == 2


def test_what_cannot_be_converted_is_marked():
    main = '#html.elem("img", attrs: (src: "C:/Windows/win.ini"))\n#html.elem("img", attrs: (src: "/etc/passwd"))\n#html.elem("img", attrs: (src: "http://127.0.0.1/x.png"))\n😀'
    text, out = tex(f"#context if target() == \"html\" [{main}]")
    assert out["issues"] == {"image": 3, "script": 1} and text.count("Picture could not be converted") == 3 and "win.ini" not in text


@pytest.mark.parametrize("evil", [
    r"\input{/etc/passwd}", r"\write18{id}", "^^5cinput{x}", r"\end{document}", "%\n\\input{x}", r"$\input{x}$", "`\\input{x}`", "```tex\n\\end{verbatim}\\input{x}\n```"])
def test_text_is_no_latex(evil):
    content = f'#let s = {render.json.dumps(evil)}\n'
    text, _ = tex(content + '#set document(title: s, author: s)\n#title()\n= #s\n#s #raw(s) #link("https://a.b/" + s)[x] #footnote(s) $#s "a" upright(#s)$\n#raw(s, block: true, lang: s)\n#figure(table(s), caption: s, supplement: s)\n#html.elem("div", attrs: (id: s, class: s))[x]')
    outside = re.sub(r"\\begin\{verbatim\}.*?\\end\{verbatim\}", "", text, flags=re.DOTALL)
    assert not re.search(r"(?<!\\textbackslash )\\(input|write)\b", outside), outside
    assert outside.count("\\end{document}") == 1 and "^^" not in outside


def test_raw_latex_and_html_of_the_input_do_nothing():
    text, out = tex(r"""#html.elem("script", attrs: (type: "math/tex"))[]
#html.script("\\input{evil} <math")
$x$ #html.elem("math", html.elem("semantics", html.elem("mi")[x] + html.elem("annotation", attrs: (encoding: "application/x-tex"))[\\input{evil}]))
#html.elem("div", attrs: (data-x: "<svg viewBox=\"0 0 1 1\"><script><math"))[bleibt]
#link("file:///C:/x.exe")[lokal] #link("javascript:alert(1)")[code]""")
    assert "\\input" not in text.replace("\\textbackslash", "") and "bleibt" in text and "lokal" in text and "file:" not in text and "javascript" not in text


@pytest.mark.parametrize("evil", [
    'html.elem("sCript", attrs: (type: "math/tex"))[CODE]', 'html.elem("math", html.elem("semantics", html.elem("mi")[x] + html.elem("aNNotation", attrs: (encoding: "application/x-tex"))[CODE]))',
    'html.elem("mAth", html.elem("Annotation", attrs: (encoding: "application/x-tex"))[CODE])', 'html.elem("textarea", "<script type=\\"math/tex\\">CODE</script>")',
    'html.elem("span", attrs: (class: "math inline"))[CODE]', 'html.elem("math", html.elem("mtext")[CODE] + html.elem("mi")[CODE] + html.elem("mo", attrs: (form: "CODE"))[CODE])',
    'html.elem("math", html.elem("semantics", html.elem("svg", html.elem("annotation", attrs: (encoding: "application/x-tex"))[CODE])))',
    'html.elem("SVG", attrs: (viewBox: "0 0 1 1"), html.elem("math", html.elem("semantics", html.elem("annotation", attrs: (encoding: "application/x-tex"))[CODE])))',
    'html.elem("math", html.elem("math")[a] + html.elem("svg", html.elem("script", attrs: (type: "math/tex"))[CODE]))',
    'html.elem("pre", attrs: (class: "latex"))[CODE]', 'html.elem("div", attrs: (data-x: "<annotation encoding=\\"application/x-tex\\">", id: "CODE"))[CODE]'])
def test_no_tag_carries_latex(evil):
    text, _ = tex(f'#context if target() == "html" {{ {evil.replace("CODE", chr(92) * 2 + "input{x}")} }}')
    assert "\\input" not in text.replace("\\textbackslash", "") and not re.search(r"(?<!textbackslash )input\{x", text)


def test_code_in_the_finished_file_stops_the_export(monkeypatch):
    # As if the first layer let it through: Pandoc takes the TeX code of an annotation.
    real = convert_export._marked
    for source in (r"^^5cinput{x}", r"\InputIfFileExists{x}{}{}", r"x\\\input{x}", r"} \write18{x} {", "50 % 1", "a & b", r"\begin{verbatim}", "a_#1"):
        evil = f'<math><semantics><svg><annotation encoding="application/x-tex">{source.replace("&", "&amp;")}</annotation></svg></semantics></math>'
        monkeypatch.setattr(convert_export, "_marked", lambda text, mark, evil=evil: re.sub("<math.*?</math>", lambda _: evil, real(text, mark)))
        text, out = tex("Eins $q$")
        assert out["issues"]["formula"] == 1 and "\\(" not in text, text
    for body in ("^^5c", r"\\\input{x}", r"\InputIfFileExists{x}{}{}", r"\def\x{}", "x \\begin{verbatim}\n\\input{x}\n\\end{verbatim}", r"\makeatletter"):
        assert convert_export._runs_code(body), body
    for body in ("\\begin{verbatim}\n\\input{x} ^^5c\n\\end{verbatim}", r"\\input", r"\textbackslash input\{x\} \^{}\^{}", r"\def\labelenumi{a}", r"\includegraphics{figures/a}"):
        assert not convert_export._runs_code(body), body


def test_unsafe_sources_stay_text():
    bib = b'@book{kant, title = {\\input{evil} Kritik}, author = {Kant, I.}, year = 1781}'
    text, out = tex('Nach @kant.\n#bibliography("refs.bib")', [("refs.bib", bib)])
    assert out["issues"] == {"bibliography": 1} and out["suffix"] == "tex" and "\\autocite" not in text and "Kant" in text and "\\input" not in text


def test_errors_name_the_document_and_no_folder():
    detail = code('= Hi\n#include "a/part.typ"', [("a/part.typ", b"x\n#nope")])
    assert detail == {"message": "compile error: unknown variable: nope (a/part.typ:2)", "diagnostics": [{"file": "a/part.typ", "line": 2, "col": 1, "message": "unknown variable: nope"}]}
    for main in ['#read("/etc/passwd")', '#image("../../secret.png")', '#read("missing.txt")']:
        detail = code(main)
        assert "export-doc-" not in str(detail) and detail["diagnostics"], detail
    detail = code('#context if target() == "html" { panic("only pages") }')
    assert detail["code"] == "not_convertible" and "only pages" in detail["message"]


def test_time_is_limited(monkeypatch):
    monkeypatch.setattr(convert_export, "BUDGET_S", 3.0)
    start = time.monotonic()
    assert code("#for i in range(9999) { for j in range(9999) { let x = str(i * j) } }")["code"] == "conversion_timeout"
    assert time.monotonic() - start < 6  # and no second try


def test_marks_inside_values_cost_no_time():
    evil = b'<div data-x="' + b"<math <svg <sup " * 200_000 + b'">x</div><script>' + b"<math " * 200_000 + b"</script>"
    start = time.monotonic()
    page = convert_export.TAG_RE.sub(convert_export._plain_tag, evil).decode()
    assert convert_export._marked(page, "m").endswith("x</div>") and "<math" not in page
    convert_export._marked('<sup role="doc-noteref">' * 50_000 + '<sup role="doc-backlink">' * 50_000, "m")
    convert_export._math("<math>" + '<span id="a"></span>' * 50_000 + "</math>", "m")
    assert time.monotonic() - start < 15


@pytest.mark.parametrize("kind", ["docx", "tex"])
def test_nothing_is_lost(kind):
    out = export(kind, EVERYTHING, FILES)
    assert out["missing"] == [] and set(out["issues"]) == ({"nested"} if kind == "tex" else set())
    # The check must not depend on what the filter says about itself: words of the source, looked up in the file.
    source = re.sub(r"#\w+|\w+:|image\(.*?\)|@\w+|<\w+>", " ", EVERYTHING.split("#outline(target")[1])
    text = convert_check.of_docx(out["data"]) if kind == "docx" else convert_check.of_tex(parts(out["data"])["main.tex"])
    there = "".join(re.findall(r"\w+", " ".join(text)))
    own = {"target", "figure", "where", "table", "kind", "title", "header", "cell", "colspan", "columns", "caption", "numbering", "enum", "image", "full", "true", "center", "block", "grid",
           "overline", "underline", "cancel", "quad", "alpha", "beta", "prime", "upright", "prose", "form", "noether", "item", "example", "https", "refs", "input"}
    assert [w for w in dict.fromkeys(re.findall(r"[^\W\d_]{4,}", source)) if w not in there and w.lower() not in own] == []


@pytest.mark.parametrize("kind", ["docx", "tex"])
def test_notes_everywhere(kind):
    data = export(kind, NOTES)["data"]
    words = ["Nabsatz", "Nohne", "Ninnen", "Nzelle", "Nkopf", "Npunkt", "Nzitat", "Nwort", "Nsinn", "Nbild", "Nlinks", "Nfett", "Nkasten"]
    if kind == "docx":
        notes = re.sub(r"<[^>]+>", "", parts(data)["word/footnotes.xml"])
    else:
        notes = " ".join(re.findall(r"footnote(?:text\{\d+\})?\{(.*?)\}", data.decode(), re.DOTALL))
    assert [w for w in words if notes.count(w) != 1 and w != "Ninnen"] == [] and data.decode("utf-8", "replace").count("Ninnen") == (0 if kind == "docx" else 1)
    assert "Ninnen" in notes or kind == "tex"


def test_notes_with_a_picture_at_the_number():  # some templates mark their links with one
    text, out = tex('#show link: it => it + super(box(rect(width: 2pt, height: 2pt)))\n#show footnote: it => it + super(box(rect(width: 2pt, height: 2pt)))\nText#footnote[Innen]')
    assert "\\footnote{Innen}" in text and out["missing"] == []


def test_lost_words_are_reported(monkeypatch):
    real = convert_export._marked
    monkeypatch.setattr(convert_export, "_marked", lambda text, mark: real(text.replace("zwei drei", "").replace("<mi>𝑞</mi>", ""), mark))
    for kind in ("docx", "tex"):
        out = export(kind, "Eins zwei drei vier. $q + r$")
        assert out["missing"] == ["zwei drei", "formula: q"] and out["issues"] == {"text": 2}


def test_lists_keep_their_numbers():
    main = "3. c\n4. d\n\nx\n#enum(numbering: \"a)\", start: 2)[e][f]\n#enum(numbering: \"(I)\")[g]\n#enum(numbering: \"1.\", reversed: true)[h][i]\n#enum(numbering: n => [Step #n])[j]\n#[#set enum(numbering: \"1.a)\")\n+ k\n  + l]"
    text, _ = tex(main)
    for part in [r"\setcounter{enumi}{2}", r"\def\labelenumi{\alph{enumi})}", r"\def\labelenumi{(\Roman{enumi})}", "[{2.}]h", "[{1.}]i", "[{Step 1}]j", r"\def\labelenumi{\arabic{enumi})}", r"\def\labelenumii{\alph{enumii})}"]:
        assert part in text, (part, text)
    out = export("docx", main)
    numbers = parts(out["data"])["word/numbering.xml"]
    assert 'w:val="lowerLetter"' in numbers and 'w:val="(%1)"' in numbers and '<w:startOverride w:val="3"' in numbers.replace(" />", '"') + numbers
    assert "2. h\n1. i\nStep 1 j" in convert_check.of_docx(out["data"])[0]


def test_formulas_with_lines_spaces_and_letters():
    # Every command Pandoc writes for a formula has to be in the list of main.lua, and what the fonts for text do not have needs the font for formulas.
    text, out = tex("""#for (name, s) in dictionary(sym) { if type(s) == symbol [$a #s b$ ] }
$ mat(1, 2; 3, 4) cases(a "wenn" b, c & d) vec(a, b) binom(n, k) sqrt(x) root(3, x) lr([a, b/c)) limits(sum)_a^b attach(a, tl: 1, br: 2) hat(x y) arrow(x) dot.triple(x) $
$ underbrace(a, "b") overbrace(a, b) underbracket(a) op("Hom")_x lim_(x -> 0) stretch(->)^"a" # % & \\$ \\_ {a} "\\ ^ ~ # % & $ _ {" f'_1^2 prime^2 a prime^T frak(a) cal(B) sans(c) mono(d) bb(E) $
$Delta bold(alpha) bold("Wort") "μm"$""".replace(" # % & ", " \\# % \\& "))
    assert "formula" not in out["issues"] and out["missing"] == []
    for part in [r"{\Delta}", r"\boldsymbol{\alpha}", r"\mathbf{W}\mathbf{o}", r"\mu\text{m}", r"f_{1}^{\prime 2}", r"a{}^{\prime T}"]:
        assert part in text, (part, text[-2500:])
    main = "$overline(x) + underline(y) + cancel(z) quad a + ä + x' x'' prime$"
    text, out = tex(main)
    assert out["issues"] == {} and "usepackage{cancel}" in out["data"].decode()
    for part in [r"\overline{x}", r"\underline{y}", r"\cancel{z}\quad a", r"\text{ä}", r"x^{\prime\prime}"]:
        assert part in text, (part, text)
    text, out = word(main)
    assert text.count("<m:bar>") == 2 and "<m:borderBox>" in text and out["issues"] == {}


def test_signs_that_the_font_of_latex_does_not_have():
    text, out = tex("≤ ℝ x₂ ⅓ ₁ α `code`")
    assert out["issues"] == {} and all(part in text for part in [r"\(\leq\)", r"\(\alpha\)", r"\(\mathbb{R}\)", r"x\({}_{\text{2}}\)", r"\(\tfrac{1}{3}\)"])
    for main in ("ʃ", "漢", "`≤`", "Widerspruch ↯", "$a pitchfork b$".replace("pitchfork", "\u22d4")):
        assert tex(main)[1]["issues"] == {"script": 1}


def test_titles_and_lines_that_latex_can_read():
    text, out = tex("""#set heading(numbering: "1")
#set math.equation(numbering: "(1)")
#outline()
= Nummer $underbrace(a, "b")$
#heading(numbering: none)[Kopf ≤ $->$ #underline[H#sub[2]O #strike[@e]] #footnote[Nkopf]]
#heading(outlined: false)[Versteckt#footnote[Naußen#footnote[Ninnen]]]
$ x $ <e>
#set enum(numbering: n => [Ein langer Text als Nummer #n])
+ Punkt
/ #link("https://a.b")[Begriff [1]]: Sinn
#figure(table[a], caption: [Matrix $mat(1; 2) limits(a)^"b"$])
#figure(place(center, [Platz]), caption: [Bild])
B#footnote[Nzwei]<z> und @z. """ + "Wort#footnote[Siehe dort.] " * 9)
    assert out["missing"] == [] and out["issues"] == {} and "[normalem]{ulem}" in out["data"].decode()
    for part in [r"\addcontentsline{toc}{section}{\texorpdfstring{Kopf \(\leq\) \(\rightarrow\) \uline{H{\textsubscript{2}}O", "}{Kopf ≤ → H2O", r"{2 Versteckt\footnote{", r"\protect\underset",
                 "[]Ein langer Text als Nummer 1 Punkt", r"\item[{\href{", r"{\(\begin{pmatrix}", r"1 \cr 2", "Platz\n\\caption{Bild}", r"und \textsuperscript{3}"]:
        assert part in text, (part, text)
    assert "{Versteckt" not in text and r"\ul{" not in text


def test_headings_of_a_template_keep_every_letter():
    main = """#set heading(numbering: "1.")
#show heading: it => block(it.body)
= Über~uns
= Grundlagen z.~B. Wasser
== Tiefe~Ebene
"""
    text, out = tex(main)
    assert out["issues"] == {} and all(part in text for part in [r"\section{Über~uns}", r"\section{Grundlagen z.~B. Wasser}", r"\subsection{Tiefe~Ebene}"])
    text, out = word(main)
    assert out["issues"] == {} and "Über\u00a0uns" in convert_check.of_docx(out["data"])[0]
    assert word('#set heading(numbering: n => "§\\u{a0}" + str(n))\n= Titel')[0].count("§") == 1


def test_signs_in_headings_with_a_note():
    text, out = tex("""#set heading(numbering: "1.")
#outline()
= Die $beta$-Strahlung und ≤#footnote[Fußnote $alpha$]
""")
    assert r"\section[Die \texorpdfstring{\(\beta\)}{β}-Strahlung und \texorpdfstring{\(\leq\)}{≤}]{" in text and out["issues"] == {} and r"\footnote{Fußnote \(\alpha\)}" in text
    text, out = tex("= Summe $sum_(i=0)^n x_i$")  # as text for the bookmark it is no lost formula
    assert out["issues"] == {}


def test_links_in_merged_cells():
    text, out = tex("""#table(columns: 2, table.cell(colspan: 2)[#link("https://a.b/?a=1&b=2#x_y")[W]], [c], [d])
#link("HTTPS://example.org/a")[Groß] #link("run:a.exe")[Nein]
""")
    assert r"\href{https://a.b/?a=1\&b=2\#x\_y}{W}" in text and r"\href{HTTPS://example.org/a}{Groß}" in text and "run:" not in text


def test_shapes_in_a_placed_figure_become_a_picture():
    text, _ = tex("#figure(place(center, rect(width: 4cm)[Worte]), caption: [Bild])")
    assert float(re.search(r"width=([\d.]+)pt", text)[1]) > 100  # type: ignore[index]
    text, out = tex('#set document(title: "Mein Titel")\n#title[Mein #highlight[Titel]]\nText')
    assert r"\title{Mein Titel}" in text


def test_page_numbers_are_reported():
    main = '#set page(numbering: "1", footer: context counter(page).display())\n#set heading(numbering: "1")\n= A <a>\n'
    assert word(main)[1]["issues"] == {}
    text, out = word(main + '#ref(<a>, form: "page")')
    assert out["issues"] == {"page": 1} and "Section\u00a01" in convert_check.of_docx(out["data"])[0]
    assert word(main + "#context counter(page).display()")[1]["issues"] == {"page": 1}


CSL = b"""<?xml version="1.0" encoding="utf-8"?><style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0"><info><title>Own</title><id>own</id>
<category citation-format="author-date"/><updated>2026-01-01T00:00:00+00:00</updated></info><citation><layout><text variable="title"/></layout></citation><bibliography><layout><text variable="title"/></layout></bibliography></style>"""


def test_styles_for_citations():
    files = [("refs.bib", BIB)]
    text, out = tex('A @kant[S. 4]. #footnote[B @noether]\n#bibliography("refs.bib", style: "chicago-notes")', files)
    assert "style=verbose" in parts(out["data"])["main.tex"] and r"A\footnote{\cite[{S. 4}]{kant}.}." in text and r"\footnote{B \cite{noether}}" in text and out["issues"] == {}
    text, out = tex('#figure([x], caption: [Bild @kant])\n#bibliography("refs.bib", style: "chicago-notes")', files)
    assert r"\caption[Bild]{Bild\pandocfootnotemark{1}}" in text and r"\pandocfootnotetext{1}{\cite{kant}.}" in text
    for style, known in {"apa": "authoryear", "ieee": "numeric-comp,sorting=none", "mla": "authoryear", "own.csl": "authoryear"}.items():
        text, out = tex(f'#cite(<kant>, form: "year")\n#bibliography("refs.bib", style: "{style}")', [("refs.bib", BIB), ("own.csl", CSL)])
        assert f"style={known}]" in parts(out["data"])["main.tex"], style
    text, out = word('A @kant[S. 4]. #footnote[B @noether]\n#bibliography("refs.bib", style: "chicago-notes")', files)
    assert "Hartknoch" in parts(out["data"])["word/footnotes.xml"] and out["issues"] == {}


def test_contents_without_notes():
    _, out = word("#outline()\n= Titel #footnote[Fußnote]")
    contents = re.findall(r'<w:pStyle w:val="TOC1" />.*?</w:p>', parts(out["data"])["word/document.xml"], re.DOTALL)
    assert len(contents) == 1 and "Titel" in contents[0] and "Fußnote" not in contents[0]


@pytest.mark.parametrize("kind", ["docx", "tex"])
def test_contents_with_citations_as_notes(kind):
    main = """#set heading(numbering: "1.")
#outline()
#outline(target: figure)
= Titel @kant <t>
== Wie in @t und _kursiv @kant[]_ #footnote[Note mit @kant] Schluss
#figure([Inhalt], caption: [Bild *fett @kant[]* siehe @t #highlight[gelb @noether]])
#bibliography("refs.bib", style: "STYLE")
"""
    for style in ("chicago-notes", "apa"):
        out = export(kind, main.replace("STYLE", style), [("refs.bib", BIB)])
        assert out["issues"] == {} and out["missing"] == [], style
