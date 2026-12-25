"""Real conversions with Pandoc and Typst. Skipped without Pandoc; CI installs it (REQUIRE_PANDOC).

Each test converts one file that covers many features, because starting the programs takes most of the time."""
import base64
import json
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
        done = subprocess.run(["typst", "compile", "--root", ".", "main.typ"], cwd=tmp_path, capture_output=True, text=True, encoding="utf-8")
        assert done.returncode == 0, done.stderr + out["text"]
    return out["text"], out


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
        assert failure("docx", docx(p("A" * 1_100_000)), tmp_path) == "too_large"
    assert failure("docx", docx("", extra={f"word/media/{i}.png": b"x" for i in range(1100)}), tmp_path) == "too_large"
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
