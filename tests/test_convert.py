"""Real conversions with Pandoc and Typst. Skipped without Pandoc; CI installs it (REQUIRE_PANDOC).

Each test converts one file that covers many features, because starting the programs takes most of the time."""
import base64
import json
import re
import shutil
import subprocess
import threading
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from io import BytesIO

import pytest
from conftest import register_user
from docx_samples import NS, bookmark, docx, field, math, mr, p, picture, png, t, table
from fastapi import HTTPException
from pypdf import PdfReader

from backend import convert, pandoc, render

try:
    pandoc.command()
except HTTPException:
    pytest.skip("needs Pandoc 3.15", allow_module_level=True)

SVG = b'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>'
EMF = b"\x01\0\0\0" + b"\0" * 60


def run(kind, data, tmp_path, files=(), compiles=True, **info) -> tuple[str, dict]:
    files = dict(files)
    given = {"folder": "", "files": {n: not n.endswith(".bmp") for n in files}, "keys": {}, "bibliography": "", "bib_name": "references.bib", **info}
    out = convert.convert(kind, data, given)
    if compiles and shutil.which("typst"):
        written = files | dict(out["images"]) | ({"references.bib": out["bibliography"].encode()} if out["bibliography"] else {})
        for name, content in {**written, "main.typ": out["text"].encode()}.items():
            target = tmp_path / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
        done = subprocess.run(["typst", "compile", "--root", ".", "main.typ"], cwd=tmp_path, capture_output=True, text=True, encoding="utf-8",
                              timeout=30, preexec_fn=render._subprocess_preexec())  # some documents make Typst fill the memory
        assert done.returncode == 0, done.stderr + out["text"]
    return out["text"], out


def pdf_words(tmp_path) -> str:
    """The text of the PDF without spaces. A document that compiles can still have lost half of it in a comment."""
    return re.sub(r"\s", "", "".join(page.extract_text() for page in PdfReader(tmp_path / "main.pdf").pages))


def failure(kind, data, tmp_path) -> str:
    with pytest.raises(HTTPException) as e:
        run(kind, data, tmp_path)
    detail: dict = e.value.detail  # type: ignore[assignment]
    return detail["code"]


def test_word_report(tmp_path):
    zotero = json.dumps({"citationItems": [{"id": "http://zotero.org/users/1/items/AB", "itemData": {
        "id": 7, "type": "book", "title": "Films", "author": [{"family": "Weber", "given": "A."}], "issued": {"date-parts": [["2020"]]}}}]})
    contents = ('<w:sdt><w:sdtContent>' + p("Inhalt", style="TOCHeading") + p(field('TOC \\o "1-3"', "Einleitung 1"), style="TOC1") + "</w:sdtContent></w:sdt>")
    frac = f"<m:f><m:num>{mr('ΔT')}</m:num><m:den>{mr('q')}</m:den></m:f>"
    body = "".join([
        p("Wärme in Schichten", style="Title"), p("Ada Beispiel", style="Author"), contents,
        p("1 Einleitung", style="Heading1"),
        p("Der ", t("Fluss", "<w:b/>"), " in ", t("Schichten", "<w:i/>"), ' ist "klein" (it\'s) wie ', field("REF _R1 \\h", "Tabelle 1"), " und ",
          field("REF _R2 \\h", "Abbildung 1"), " zeigen ", field("ADDIN ZOTERO_ITEM CSL_CITATION " + zotero, "(Weber 2020)"), ".",
          '<w:r><w:footnoteReference w:id="1"/></w:r>'),
        p("1.1 Teil", style="Heading2"), p("eins", num=(1, 0)), p("darunter", num=(1, 1)), p("zwei", num=(1, 0)), p("Punkt", num=(2, 0)),
        p("2 Ergebnis", style="Heading1"),
        p(math(mr("R=") + frac, block=True)), p(math(mr("a=b")), t(" (1)")),
        p(bookmark("_R1", t("Tabelle ") + field("SEQ Tabelle", "1")), ": Werte", style="Caption"), table([["Probe", "Wert"], ["Al", "12"]]),
        table([["ohne", "Titel"], ["x", "y"]]),
        p(picture("image1")), p(bookmark("_R2", t("Abbildung ") + field("SEQ Abbildung", "1"), 2), ". Ein Bild", style="Caption"),
        p('<w:hyperlink r:id="link1">' + t("Seite") + "</w:hyperlink>"),
        p("Literatur", style="Heading1"), p(field("ADDIN ZOTERO_BIBL {} CSL_BIBLIOGRAPHY", "Weber, A. (2020). Films."))])
    text, out = run("docx", docx(body, media={"image1.png": png()}, footnotes="Nur fest.", lang="de-DE", external={"link1": "https://example.org"}), tmp_path)
    assert out["issues"] == {}
    assert text.replace("\r\n", "\n") == """\
#set document(title: [Wärme in Schichten], author: "Ada Beispiel")
#set text(lang: "de", region: "DE")
#set heading(numbering: "1.1")
#set math.equation(numbering: "(1)")
#set enum(numbering: "1a.")

#align(center)[
  #title()

  Ada Beispiel
]

#outline()

= Einleitung
Der *Fluss* in _Schichten_ ist "klein" (it's) wie @tbl-1 und @fig-1 zeigen @weber2020.#footnote[Nur fest.]

== Teil
+ eins
  + darunter
+ zwei

- Punkt

= Ergebnis
#math.equation(block: true, numbering: none, $ R = frac(Delta T, q) $)

$ a = b $

#figure(
  table(
    columns: 2,
    table.header([Probe], [Wert]),
    [Al], [12],
  ),
  caption: [Werte],
) <tbl-1>

#table(
  columns: 2,
  table.header([ohne], [Titel]),
  [x], [y],
)

#figure(
  image("images/image1.png", width: 50%),
  caption: [Ein Bild],
) <fig-1>

#link("https://example.org")[Seite]

#heading(level: 1, numbering: none)[Literatur]

#bibliography("references.bib", title: none, style: "apa")
"""
    assert out["bibliography"].startswith("@book{weber2020,")
    assert [name for name, _ in out["images"]] == ["images/image1.png"]


def test_markup_next_to_a_slash_hides_no_text(tmp_path):
    lines = ["und/**oder**", "**Name**/Vorname", "**/usr/bin**", "**a/**", "*a*/*b*", "a/[/b]{.x}", "a/<b>b</b>/<i>c</i>", "a/[**b**]{.x}/c", "[a/]{.x}\\*b", "a/[**b**](#gone)/c", "a[**b**](#gone)c", "$a/*b$", "$a//b$ c", "// d", "/* e"]
    run("markdown", "\n\n".join(f"Q{line}E{i}" if line[0] != "/" else f"{line} E{i}" for i, line in enumerate(lines)).encode(), tmp_path)
    words = pdf_words(tmp_path)
    for i, wanted in enumerate(["Qund/oder", "QName/Vorname", "Q/usr/bin", "Qa/", "Qa/b", "Qa//b", "Qa/b/c", "Qa/b/c", "Qa/*b", "Qa/b/c", "Qabc"]):
        assert f"{wanted}E{i}" in words
    assert all(f"E{i}" in words for i in range(len(lines))) and "//dE13" in words and "/*eE14" in words
    run("docx", docx(p("und/", t("oder", "<w:b/>"), " x") + p("a/", t("/b", "<w:i/>")) + p("w/", '<w:ins w:id="1" w:author="x">' + t("/z") + "</w:ins>") + p("END")), tmp_path)
    assert pdf_words(tmp_path) == "und/oderxa//bw//zEND"


def test_front_matter_goes_through_the_same_steps_as_the_text(tmp_path):
    source = '---\ntitle: "On `x` and ![logo](l.svg) [here](#gone)"\nsubtitle: "a/**b**"\nauthor: "@octocat"\ndate: "@now <b>x</b>"\nabstract: "We show/**it**."\n---\nEND'
    text, out = run("markdown", source.encode(), tmp_path)
    assert out["issues"] == {"image_missing": 1, "link_target": 1} and 'author: "@octocat"' in text
    words = pdf_words(tmp_path)
    assert words.endswith("a/b@octocat@nowxAbstractWeshow/it.END"), words
    run("markdown", b"---\nabstract: |\n  One.\n\n  Two.\n---\nEND", tmp_path)
    assert pdf_words(tmp_path) == "AbstractOne.Two.END"


def test_text_at_the_edges_of_our_brackets(tmp_path):
    """A line break before a closing bracket, and characters that begin a list, a term or a heading in Typst."""
    source = """---
title: "T1<br>"
author: [{given: Ada, family: "Bee<br>"}, {name: "/ Cee"}]
date: "= D1"
---

| a1<br> | b1 |
|---|---|
| c1<br> | <br> |

: / C2<br>

x1^[/ n: m1<br>] ==- h1<br>== [= l1<br>](https://e.org) **/ s: t1**

- / a2: b2
- = 5 Euro
- \\+ p2
- 1\\. o2

term / t2<br>
:   / d: e2

END"""
    text, out = run("markdown", source.encode(), tmp_path)
    words = pdf_words(tmp_path)
    for wanted in ("T1", "AdaBee,/Cee", "=D1", "a1b1", "c1", "Table1:/C2", "/n:m1", "-h1", "=l1", "/s:t1", "/a2:b2", "=5Euro", "+p2", "1.o2", "term/t2", "/d:e2", "END"):
        assert wanted in words, (wanted, words, text)
    assert out["issues"] == {} and 'author: ("Ada Bee", "/ Cee")' in text
    run("docx", docx(p("One", t("", "") + "<w:r><w:br/></w:r>", style="Title") + p("/ a: b", num=(2, 0)) + p("= c", num=(2, 0)) + p("END")), tmp_path)
    assert "/a:b" in pdf_words(tmp_path) and "=c" in pdf_words(tmp_path)


def test_content_of_captions_and_cells_gets_the_same_care(tmp_path):
    source = """![C1 ![in](gone.png) ![web](https://x.org/a.png) ![p](/etc/passwd) ![ok](a.svg)](a.svg)

<table><tr><td><table id="t"><caption>Inner C2</caption><tr><td>i1</td></tr></table></td><td><h2 id="h">One</h2></td><td><h2 id="h">Two</h2></td></tr></table>

[@t]{.x}bar @t; [go](#t) [head](#h) [a^[f1]](https://e.org) <kbd>K1^[f2]</kbd> END
"""
    text, out = run("markdown", source.encode(), tmp_path, {"a.svg": SVG})
    assert out["issues"] == {"image_missing": 2, "image_remote": 1, "duplicate_label": 1}
    assert "gone.png\"" not in text and "passwd\"" not in text
    words = pdf_words(tmp_path)
    assert "Table1:InnerC2" in words and "Table1bar" in words and "f1" in words and "f2" in words and words.count("One") == 1


def test_a_heading_used_as_the_text_of_a_reference(tmp_path):
    text, out = run("markdown", b"# A [d](#gone) x[@nokey] n^[foot] {#h}\n\n# @h B {#k}\n\nsee @h and @k.\n", tmp_path)
    assert pdf_words(tmp_path).count("foot") == 1 and "#link(<h>)[A d x" in text and out["issues"] == {"link_target": 1, "citation": 1}


def test_a_label_in_a_header_that_is_repeated_on_the_next_page(tmp_path):
    rows = "".join(f"<tr><td>r{i}q</td></tr>" for i in range(90))
    source = f'<table><thead><tr><th><table id="t"><caption>In</caption><tr><td>x</td></tr></table></th></tr></thead><tbody>{rows}</tbody></table>\n\n[go](#t)\n'
    run("markdown", source.encode(), tmp_path)
    assert "r89q" in pdf_words(tmp_path)


def test_long_tables_lose_no_rows(tmp_path):
    """Typst cuts off a figure and a header at the end of the page. A tall header with a footnote took all memory."""
    rows = "\n".join(f"| r{i}q | y |" for i in range(120))
    text, _ = run("markdown", f"| a | b |\n|---|---|\n{rows}\n\n: Long\n".encode(), tmp_path)
    words = pdf_words(tmp_path)
    assert all(f"r{i}q" in words for i in range(120)) and "table.header" in text
    for note in ("", t("n") + '<w:r><w:footnoteReference w:id="1"/></w:r>'):
        tall = f"<w:tc>{p(note)}{''.join(p(f'z{i}q') for i in range(80))}</w:tc>"
        text, _ = run("docx", docx(table([[tall, "b"], ["c", "d"]]) + p("END"), footnotes="F1" if note else ""), tmp_path)
        words = pdf_words(tmp_path)
        assert all(f"z{i}q" in words for i in range(80)) and "table.header" not in text and ("F1" in words) == bool(note)
    assert "breakable" not in run("markdown", b"| a |\n|---|\n| b |\n\n: Short\n", tmp_path)[0]


def test_code_fences_that_are_none(tmp_path):
    keep = ["    ```js not a=b\n    x\n    ```", "```js a b\nx", ">     ```js a b", "> ```js a b\n> x\n\n~~~\ny\n~~~"]
    for source in keep:
        assert convert._plain_fences(f"text\n\n{source}\n".encode()).decode() == f"text\n\n{source}\n"
    assert convert._plain_fences(b"> ```js a b\n> x\n\n~~~py c d\ny\n~~~\n") == b"> ```js a b\n> x\n\n~~~py\ny\n~~~\n"
    assert convert._plain_fences(b"- a\n\n    ```js t=1\n    x\n    ```\n") == b"- a\n\n    ```js\n    x\n    ```\n"


def test_code_blocks_keep_their_lines(tmp_path):
    source = '```js title="a.js" {1,3}\na\nb\n```\n\n````md\n```js title="keep"\n````\n\n1. x\n\n   ~~~py {2}\n   c\n   d\n   ~~~\n\n```{.python #id}\ne\n```\n'
    text, _ = run("markdown", source.encode(), tmp_path)
    assert "```js\na\nb\n```" in text and '```js title="keep"' in text and "```py\n  c\n  d\n  ```" in text and "```python\ne\n```" in text


def test_many_cells_headings_and_formulas_keep_their_order(tmp_path):
    source = "".join(f"## H{i} *x*\n\n| a {i} | $x_{{{i}}}$ | **b** {i} |\n|---|---|---|\n| c {i} | d/**e** | |\n\n" for i in range(300))
    text, _ = run("markdown", source.encode(), tmp_path)
    found = re.findall(r"== H(\d+) _x_\n#table\(.*?\[a (\d+)\], \[\$x_(\d+)\$\], \[\*b\* (\d+)\]\),\n  \[c (\d+)\], \[d/#strong\[e\]\], \[\],\n\)", text, re.S)
    assert found == [(str(i),) * 5 for i in range(300)], text[:600]


def test_only_a_table_longer_than_a_page_is_split(tmp_path):
    picture = "![" + "A long caption. " * 30 + "](a.svg)\n\n"
    def rows(n): return "| a | b |\n|---|---|\n" + "".join(f"| row{i}x | b |\n" for i in range(n)) + "\n: Caption\n"
    text, _ = run("markdown", (picture + rows(30)).encode(), tmp_path, {"a.svg": SVG})
    words = pdf_words(tmp_path)
    assert "breakable" not in text and all(f"row{i}x" in words for i in range(30))
    text, _ = run("markdown", (picture + rows(33)).encode(), tmp_path, {"a.svg": SVG})
    words = pdf_words(tmp_path)
    assert "#show figure.where(kind: table): set block(breakable: true)" in text and all(f"row{i}x" in words for i in range(33))


def test_a_reference_to_a_heading_shows_its_text(tmp_path):
    source = b"# My *first* part {#sec:a}\n\nSee @sec:a and [@sec:a].\n\n| a |\n|---|\n| in @sec:a |\n"
    text, _ = run("markdown", source, tmp_path)
    assert text.count("#link(<sec:a>)[My _first_ part]") == 3, text


def test_word_reports_what_it_cannot_keep(tmp_path):
    chart = '<w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="c"><c:chart r:id="ch"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
    body = "".join([
        p("Results without heading styles", style=""), p(t("Bold line", "<w:b/>")), p(chart, "after the chart"),
        p('<w:ins w:id="5" w:author="x">' + t("inserted") + '</w:ins><w:del w:id="6" w:author="x"><w:r><w:delText>gone</w:delText></w:r></w:del>'),
        p(picture("image1")), p(picture("remote")), p(picture("gone")), p(math(mr("a=b")), t(" (2.1)")),
        p('<w:hyperlink w:anchor="nowhere">' + t("dead link") + "</w:hyperlink>")])
    text, out = run("docx", docx(body, media={"image1.emf": EMF}, external={"remote": "http://127.0.0.1:9/x.png"}, missing=["gone"], extra={
        "word/comments.xml": f'<w:comments {NS}><w:comment w:id="0">{p("remark")}</w:comment></w:comments>',
        "word/header1.xml": f"<w:hdr {NS}>{p('running head')}</w:hdr>", "word/header2.xml": f"<w:hdr {NS}><w:p/></w:hdr>"}), tmp_path)
    assert out["issues"] == {"comment": 1, "header_footer": 1, "drawing": 1, "tracked_change": 2, "image_format": 1, "image_remote": 1, "image_missing": 1, "link_target": 1, "guessed_heading": 1}
    assert "= Bold line" in text and "inserted" in text and "gone" not in text and "dead link" in text
    assert "\\[Image: image1.emf\\]" in text and out["images"] == []
    assert '#math.equation(block: true, numbering: _ => "(2.1)", $ a = b $)' in text  # Typst would have counted (1)


MARKDOWN = """\
---
title: Heat flow
author: [A. Example, B. Sample]
lang: en
bibliography: refs.bib
layout: post
---

# Introduction {#sec:intro}

Films are limited by interfaces [@swartz1989, p. 610; @carslaw1959]. @carslaw1959 agrees.[^1] See @fig:geo, [-@tbl:k], @eq:q,
[the start](#sec:intro), [nothing](#nowhere) and [@unknown2000].
- item without a blank line before it
  - nested

[^1]: Only for *homogeneous* solids.

$$ T(x,t) = \\sqrt{f(x,t)}, \\frac{(a)}{b} $$ {#eq:q}

$$ e^{(i)} \\unknown{x} $$

\\begin{align} a &= b \\\\ c &= d \\end{align}

| Film | $k$ |
|:-----|---:|
| SiO~2~ | 1.4 |

: Conductivity. {#tbl:k}

![Sample geometry.](img/geo.svg){#fig:geo width=50%}

![](missing.png) ![x](https://example.org/x.png) ![photo](old.bmp)

3. three
4. four

<table><tr><th>A</th><th>B</th></tr><tr><td colspan="2">b $x$</td></tr></table>

H<sub>2</sub>O <br> <kbd>Ctrl</kbd> <video src="a.mp4"></video> <!-- hidden -->

\\foo{bar}

```python
print("#x")
```

Term
:   ~~old~~ definition

***

- [x] done
"""


def test_markdown_article(tmp_path):
    bib = b"@book{swartz1989, title={A}, author={Swartz, E.}, year={1989}}\n@book{carslaw1959, title={B}, author={Carslaw, H.}, year={1959}}"
    text, out = run("markdown", MARKDOWN.encode(), tmp_path, {"img/geo.svg": SVG, "refs.bib": bib, "old.bmp": b"BM"},
                    keys={"swartz1989": True, "carslaw1959": True}, bibliography='"refs.bib"')
    for wanted in ["#set document(title: [Heat flow], author: (\"A. Example\", \"B. Sample\"))", "= Introduction\n<sec:intro>",
                   "@swartz1989[p.~610]@carslaw1959.", '#cite(<carslaw1959>, form: "prose") agrees.#footnote[Only for _homogeneous_ solids.]',
                   "See @fig:geo, #ref(<tbl:k>, supplement: none), @eq:q,", "#link(<sec:intro>)[the start]",
                   "- item without a blank line before it\n  - nested", "<eq:q>", "T(x,t)", "sqrt(f(x,t))",
                   ") <tbl:k>", '#figure(\n  image("img/geo.svg", width: 50%),\n  caption: [Sample geometry.],\n) <fig:geo>',
                   '#link("https://example.org/x.png")', "3. three\n+ four", "table.cell(colspan: 2)[b $x$]", "H#sub[2]O", "`Ctrl`",
                   "\\foo{bar}", '```python\nprint("#x")\n```', "/ Term: #strike[old] definition", "#divider()", '#bibliography("refs.bib", style: "apa")']:
        assert wanted in text, f"{wanted}\n---\n{text}"
    assert out["issues"] == {"metadata": 1, "citation": 1, "link_target": 1, "formula": 1, "image_missing": 1, "image_remote": 1, "image_format": 1,
                             "html": 1, "comment": 1, "raw_code": 1}


def test_markdown_images_inside_the_text_and_folders(tmp_path):
    data = base64.b64encode(png()).decode()
    source = f"![a](data:image/png;base64,{data}) and ![b](../img/b.png) ![c](c%20d.png) ![up](../../../etc/passwd)"
    text, out = run("markdown", source.encode(), tmp_path, {"doc/c d.png": png(), "img/b.png": png(), "doc/images/image.png": png()}, compiles=False, folder="doc")
    assert out["images"][0][0] == "images/image-2.png"  # images/image.png is taken
    assert 'image("/img/b.png"' in text and 'image("c d.png"' in text and "Image: up" in text
    assert out["issues"] == {"image_missing": 1}


def test_a_readme_with_mentions_and_repeated_labels_compiles(tmp_path):
    text, out = run("markdown", b"# A {#x}\n\n# B {#x}\n\nThanks @someone, me@example.org, see [A](#x). #hash $5 and $6 [a] *b*c _d_e \\@z\n\n> [!NOTE]\n> careful\n", tmp_path)
    assert "\\@someone" in text and "*Note*" in text
    assert out["issues"] == {"duplicate_label": 1}


# Hostile input --------------------------------------------------------------------------------------

@pytest.fixture()
def listener():
    asked = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            asked.append(self.path)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"CANARY")

        def log_message(self, *a):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}", asked
    server.shutdown()
    server.server_close()


def test_markdown_reads_no_file_and_no_address(tmp_path, listener):
    url, asked = listener
    secret = tmp_path / "secret.txt"
    secret.write_text("CANARY")
    path = secret.as_posix()
    source = (f"---\nbibliography: {path}\ncsl: {url}/c.csl\ntemplate: {path}\ninput-files: ['{path}']\nx-keys: a\n---\n"
              f"![a]({path}) ![b]({url}/a.png) ![c](file:///{path})\n\n<img src='{url}/i.png'>\n\n<iframe src='{url}/f.html'></iframe>\n\n"
              f"<table><tr><td><iframe src='{url}/g.html'></iframe><img src='{url}/h.png'></td></tr></table>\n\n"
              f"\\input{{{path}}} \\include{{{path}}}\n\n@a\n")
    text, out = run("markdown", source.encode(), tmp_path)
    assert asked == [] and "CANARY" not in text and out["images"] == []


def test_word_reads_no_file_and_no_address(tmp_path, listener):
    url, asked = listener
    secret = tmp_path / "secret.txt"
    secret.write_text("CANARY")
    plain = docx(p(picture("remote")) + p(picture("local")), external={"remote": url + "/e.png", "local": secret.as_uri()})
    text, out = run("docx", plain, tmp_path)
    assert asked == [] and "CANARY" not in text and out["images"] == []
    evil = f'<!DOCTYPE d [<!ENTITY x SYSTEM "{secret.as_uri()}"><!ENTITY y SYSTEM "{url}/y">]><w:document {NS}><w:body><w:p><w:r><w:t>&x;&y;</w:t></w:r></w:p></w:body></w:document>'
    try:
        text, _ = run("docx", docx("", extra={"word/document.xml": evil}), tmp_path)
        assert "CANARY" not in text
    except HTTPException as e:
        assert e.status_code == 422
    assert asked == []


def test_word_bombs_stop_early(tmp_path, monkeypatch):
    with monkeypatch.context() as m:
        m.setattr(convert, "EXPORT_MAX", 1_000_000)
        m.setattr(pandoc, "run", lambda *a: pytest.fail("the archive must be refused before Pandoc sees it"))
        assert failure("docx", docx(p("A" * 1_100_000)), tmp_path) == "too_large_unpacked"
    assert failure("docx", docx("", extra={f"word/media/{i}.png": b"x" for i in range(1100)}), tmp_path) == "too_large_unpacked"
    for bad in (b"no zip", b"\xd0\xcf\x11\xe0" + b"\0" * 600, docx("", extra={"../evil.xml": "x"})):
        assert failure("docx", bad, tmp_path) == "invalid_file"
    empty = BytesIO()
    with zipfile.ZipFile(empty, "w") as z:
        z.writestr("a.txt", "x")
    assert failure("docx", empty.getvalue(), tmp_path) == "invalid_file"


def test_memory_and_time_are_limited(tmp_path, monkeypatch):
    lol = "".join(f'<!ENTITY l{i} "{f"&l{i - 1};" * 10}">' for i in range(1, 10))
    laughs = f'<!DOCTYPE d [<!ENTITY l0 "lol">{lol}]><w:document {NS}><w:body><w:p><w:r><w:t>&l9;</w:t></w:r></w:p></w:body></w:document>'
    monkeypatch.setattr(pandoc, "TIMEOUT_S", 2.0)
    assert failure("docx", docx("", extra={"word/document.xml": laughs}), tmp_path) in ("conversion_failed", "too_complex", "conversion_timeout")
    assert failure("markdown", b"[" * 50_000, tmp_path) in ("conversion_timeout", "too_complex")


def test_nothing_from_the_document_becomes_code(tmp_path):
    source = '---\ntitle: \'a"] #panic("t")\'\nauthor: \'x", y: panic("a")\'\nlang: \'en", x: "\'\n---\n\n#panic("p") $x$ `#panic()`\n\n![#panic("c")](https://example.org/"x)\n\n[a](https://e.org/")#panic())\n\n$$"#panic(1)"$$\n'
    text, _ = run("markdown", source.encode(), tmp_path)  # compiling would run panic()
    assert "\\#panic" in text


def test_raw_typst_and_our_own_attributes_are_ignored(tmp_path):
    source = '''---
title: "T `#panic(1)`{=typst}"
abstract: "`#panic(2)`{=typst}"
---

`#panic(3)`{=typst}

```{=typst}
#panic(4)
```

# H {x-label="a> #panic(5) //" x-front=title .x-equation}

[y]{.x-equation x-tex="a" x-number='") #panic(6)'} [z]{.x-equation} [s](#h)

::: {x-front=abstract x-abstract=1}
first
:::

::: {x-front=nothing}
second
:::

<table data-x-label="a> #panic(7)" data-x-typed="9"><tr><td><p data-x-front="title">cell</p></td></tr></table>

![c](a.svg){x-alt="#panic(8)" x-typed=7}

END'''
    text, out = run("markdown", source.encode(), tmp_path, {"a.svg": SVG})
    words = pdf_words(tmp_path)
    assert all(word in words for word in ["Hyzs", "first", "second", "cell", "Figure1:c", "END"]), words
    assert "x-" not in text and "panic(8)" not in text and out["issues"] == {}


def test_the_endpoint_makes_a_project_that_compiles(c, monkeypatch):
    register_user(c, "alice")
    monkeypatch.setattr(render, "TYPST_SOCKET", None)
    body = p("Title", style="Title") + p("One", style="Heading1") + p(picture("image1")) + p("Figure 1: A picture", style="Caption")
    r = c.post("/api/docs/import-file", files={"f": ("My report.docx", docx(body, media={"image1.png": png()}))})
    assert r.status_code == 200, r.text
    assert r.json()["issues"] == []
    doc = r.json()["id"]
    assert "#title()" in c.get(f"/api/docs/{doc}").json()["content"]
    if shutil.which("typst"):
        assert c.post(f"/api/docs/{doc}/export?format=pdf").content.startswith(b"%PDF")


def test_brackets_behind_an_index_stay_outside_of_it(tmp_path):
    """Typst reads p_w(i) as p with the index w(i)."""
    text, _ = run("markdown", rb"$p_w(i) + x^n(t) + f_{ab}(x) + g(x)$", tmp_path)
    assert r"p_w\(i\)" in text and r"x^n\(t\)" in text and "f_(a b)(x)" in text and "g(x)" in text
