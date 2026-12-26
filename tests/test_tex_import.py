"""LaTeX through the import endpoint: which file is the document, what stays in the project. The conversion is faked."""
import io
import json
import os
import stat
import time
import zipfile

import pytest
from conftest import register_user
from docx_samples import png

from backend import convert_tex, render
from backend.services import projectzip, tex_import

DOC = "\\documentclass{article}\\begin{document}Hi\\end{document}"


def bundle(files) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name, data)
    return out.getvalue()


@pytest.fixture()
def fake(monkeypatch, c):
    register_user(c, "alice")
    asked: list = []
    answer = {"text": "= Hi", "bibliography": "", "issues": {}, "marks": 0, "sources": []}
    monkeypatch.setattr(convert_tex, "convert", lambda *a: asked.append(a) or answer)
    monkeypatch.setattr(render, "TYPST_SOCKET", None)
    return answer, asked


def send(c, filename, data, **form):
    return c.post("/api/docs/import-file", files={"f": (filename, data)}, data=form)


def test_an_overleaf_zip_becomes_a_project(c, fake):
    answer, asked = fake
    answer |= {"bibliography": "@book{a, title={T}}", "marks": 3, "issues": {"drawing": 3}, "sources": ["paper/refs.bib"]}
    r = send(c, "Thesis.zip", bundle({
        "x/paper/main.tex": DOC, "x/paper/refs.bib": "@book{a, title={M\xfcnchen}}".encode("latin-1"), "x/paper/other.bib": "@book{b}", "x/paper/part.tex": b"\xfc", "x/img/a.png": png(), "x/img/old.eps": "%!PS",
        "x/README.md": "# Read me", "x/main.aux": "", "x/style.sty": "", "x/latexmkrc": "", "x/data.csv": "a,\xfc".encode("latin-1"),
    }), lang="de")
    assert r.status_code == 200, r.text
    assert r.json()["issues"] == [{"code": "draft", "count": 3}, {"code": "drawing", "count": 3}]
    main, texts, pictures, files, lang, bib_name = asked[0]
    assert (main, lang, bib_name) == ("paper/main.tex", "de", "references.bib")
    assert texts == {"paper/main.tex": DOC, "paper/refs.bib": "@book{a, title={M\xfcnchen}}", "paper/other.bib": "@book{b}", "paper/part.tex": "\xfc", "style.sty": ""}
    assert pictures["img/a.png"] and not pictures["img/old.eps"]
    assert files == [("img/a.png", png())]
    doc = c.get(f"/api/docs/{r.json()['id']}").json()
    assert (doc["title"], doc["folder"], doc["content"]) == ("Thesis", "paper", "= Hi")
    kept = {f["path"] for f in c.get(f"/api/projects/{doc['project_id']}").json()["files"]}
    assert kept == {"paper/references.bib", "paper/other.bib", "img/a.png", "img/old.eps", "README.md", "data.csv"}


def test_a_single_file_and_several_documents(c, fake):
    asked = fake[1]
    assert send(c, "paper.tex", DOC.encode()).status_code == 200
    assert asked[-1][:2] == ("paper.tex", {"paper.tex": DOC})
    two = bundle({"a.tex": DOC, "b.tex": DOC, "c.tex": "text"})
    r = send(c, "x.zip", two)
    assert (r.status_code, r.json()["detail"]["code"]) == (422, "several_documents")
    assert c.post("/api/zip-preview", files={"f": ("x.zip", two)}).json()["tex"] == ["a.tex", "b.tex"]
    assert send(c, "x.zip", two, main="b.tex").status_code == 200
    assert asked[-1][0] == "b.tex"
    for other in ("no.tex", "../../etc/passwd", "a.png"):  # a wrong choice reads nothing
        assert send(c, "x.zip", two, main=other).json()["detail"]["code"] == "several_documents"
    assert c.post("/api/zip-preview", files={"f": ("x.zip", bundle({"a.tex": DOC, "main.typ": "Hi"}))}).json()["tex"] == []  # a Typst project


@pytest.mark.parametrize("files,wanted", [
    ({"a.tex": "% \\documentclass{article}\\begin{document}", "b.tex": DOC}, ["b.tex"]),
    ({"a.tex": "\\documentclass{article}\\input{body}", "body.tex": "\\begin{document}x\\end{document}"}, ["a.tex"]),
    ({"z.tex": DOC + "\\subfile{sub/one}", "sub/one.tex": DOC}, ["z.tex"]),
    ({"book.tex": DOC, "fig.tex": DOC.replace("article", "standalone"), "one.tex": DOC.replace("article", "[book.tex]{subfiles}")}, ["book.tex"]),
    ({"a.tex": DOC, "b.tex": DOC, "c.tex": "% !TeX root = b.tex\nx"}, ["b.tex"]),
    ({"a.tex": DOC, "b.tex": DOC, "latexmkrc": "@default_files = ('b.tex');"}, ["b.tex"]),
    ({"a.tex": DOC, "b.tex": DOC, "00README.XXX": "b.tex toplevelfile"}, ["b.tex"]),
    ({"a.tex": DOC, "b.tex": DOC, "00README.json": json.dumps({"sources": [{"filename": "b.tex", "usage": "toplevel"}]})}, ["b.tex"]),
    ({"old/a.tex": DOC, "b.tex": DOC}, ["b.tex"]),
    ({"answer.tex": DOC, "main.tex": DOC}, ["main.tex"]),
    ({"a.tex": DOC, "b.tex": DOC, "b.bbl": ""}, ["b.tex"]),
    ({"b.tex": DOC, "a.tex": DOC}, ["a.tex", "b.tex"]),
    ({"a.tex": "text", "readme.md": ""}, []),
])
def test_the_main_file(files, wanted):
    assert tex_import.documents(list(files), files.__getitem__) == wanted


def link(name) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        z.writestr("main.tex", DOC)
        info = zipfile.ZipInfo(name)
        info.external_attr = (stat.S_IFLNK | 0o777) << 16
        z.writestr(info, "/etc/passwd")
    return out.getvalue()


def test_hidden_files_do_not_stop_an_import(c, fake):
    r = send(c, "x.zip", bundle({"main.tex": DOC, "other.tex": DOC, "data.csv": "1,2\n" * 700_000, ".gitignore": "*.aux", ".DS_Store": b"\x00\x01", "img/.DS_Store": b"\x00", ".latexmkrc": "@default_files = ('other.tex');"}))
    assert r.status_code == 200, r.text
    assert fake[1][0][0] == "other.tex" and {"code": "file_too_large", "count": 1} in r.json()["issues"]


def test_hostile_archives_are_refused(c, fake, monkeypatch):
    for data in (bundle({"main.tex": DOC, "../x.tex": "x"}), bundle({"main.tex": DOC, "/etc/x.tex": "x"}), link("chapter.tex"), *([bundle({"main.tex": DOC, "a\\b.tex": "x"})] if os.sep == "/" else [])):  # on Windows zipfile itself turns the backslash
        assert send(c, "x.zip", data).json()["detail"]["code"] == "invalid_file"
    monkeypatch.setattr(projectzip, "EXPORT_MAX", 100_000)
    r = send(c, "x.zip", bundle({"main.tex": DOC, "bomb.sty": "\\relax" * 100_000}))
    assert (r.status_code, r.json()["detail"]["code"]) == (413, "too_large_unpacked")
    assert fake[1] == []


@pytest.mark.parametrize("text", ["\\documentclass" + " " * 200_000, "\\documentclass[" * 40_000, "\\documentclass []" * 40_000, "\n" * 200_000 + "% !TEX", "\\import{" * 40_000, "\\input" + " " * 200_000,
                                  "\\subimport{a}" * 40_000, "%" * 200_000, "\\documentclass{" + "\t" * 200_000])
@pytest.mark.parametrize("name", ["main.tex", "00README", "latexmkrc"])
def test_the_choice_of_the_main_file_is_fast(name, text):
    """It runs in the app itself, where nothing stops a slow pattern."""
    start = time.process_time()
    tex_import.documents([name], lambda _: text)
    assert time.process_time() - start < 1
