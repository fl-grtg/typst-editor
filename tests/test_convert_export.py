"""Real Word and LaTeX exports with Typst and Pandoc. Skipped without Pandoc; CI installs it (REQUIRE_PANDOC)."""
import io
import re
import shutil
import time
import zipfile

import pytest
from docx_samples import png
from fastapi import HTTPException

from backend import convert_export, pandoc, render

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
    assert time.monotonic() - start < 15


def test_marks_inside_values_cost_no_time():
    evil = b'<div data-x="' + b"<math <svg <sup " * 200_000 + b'">x</div><script>' + b"<math " * 200_000 + b"</script>"
    start = time.monotonic()
    page = convert_export.TAG_RE.sub(convert_export._plain_tag, evil).decode()
    assert convert_export._marked(page, "m").endswith("x</div>") and "<math" not in page
    notes = '<sup role="doc-noteref"><a href="#a">1</a> </sup>' * 20_000
    assert convert_export._marked(notes, "m") == notes
    convert_export._math("<math>" + '<span id="a"></span>' * 50_000 + "</math>", "m")
    assert time.monotonic() - start < 15
