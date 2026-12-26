"""The import endpoint around the conversion. Pandoc is not needed: the conversion is faked."""
import io
import threading
import time
import tracemalloc
import zipfile
from collections import Counter
from unittest.mock import Mock

import pytest
from conftest import register_user
from docx_samples import docx, p, png
from fastapi import HTTPException

from backend import convert, deps, pandoc, render
from backend.constants import MAX_TXT
from backend.services import doc_import, project_files, quota

SVG = b'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'


def bundle(files) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for name, data in files.items():
            z.writestr(name, data)
    return out.getvalue()


def send(c, filename, data, **form):
    return c.post("/api/docs/import-file", files={"f": (filename, data)}, data=form)


def projects(c):
    return [p["title"] for p in c.get("/api/projects").json()["projects"] if p["title"] != "Tutorial"]


@pytest.fixture()
def fake(monkeypatch, c):
    """The worker's answer, and what it was asked."""
    register_user(c, "alice")
    asked: list = []
    answer = {"text": "= Hi", "images": [], "bibliography": "", "issues": {}}

    def run(kind, data, info):
        asked.append((kind, data, info))
        return answer
    monkeypatch.setattr(convert, "convert", run)
    monkeypatch.setattr(render, "TYPST_SOCKET", None)
    monkeypatch.setattr(render, "check_source", lambda text, files: {"pages": 1})
    return answer, asked


def test_a_word_file_becomes_a_project(c, fake):
    answer, asked = fake
    answer |= {"images": [("images/a.png", png())], "bibliography": "@book{a, title={T}}", "issues": {"image_format": 2, "comment": 1}}
    r = send(c, "Mein Bericht.docx", b"PK word")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["issues"] == [{"code": "comment", "count": 1}, {"code": "image_format", "count": 2}]
    assert asked[0][:2] == ("docx", b"PK word")
    doc = c.get(f"/api/docs/{body['id']}").json()
    assert (doc["title"], doc["folder"], doc["content"]) == ("Mein Bericht", "", "= Hi")
    project = c.get(f"/api/projects/{body['project_id']}").json()
    assert project["title"] == "Mein Bericht"
    assert [f["path"] for f in project["files"]] == ["images/a.png", "references.bib"]


def test_the_dialog_can_name_the_project(c, fake):
    assert send(c, "a.md", b"x", name="  My thesis ").status_code == 200
    assert send(c, "b.md", b"x", name="  ").status_code == 200
    assert sorted(projects(c)) == ["My thesis", "b"]


def test_the_interface_knows_whether_files_can_be_converted(c, monkeypatch):
    register_user(c, "alice")
    for answer in (["pandoc"], pandoc.problem(501, "pandoc_missing", "x")):
        monkeypatch.setattr(pandoc, "command", Mock(side_effect=[answer]))
        assert c.get("/api/me").json()["import_files"] is isinstance(answer, list)


def test_a_zip_made_by_macos_has_no_second_document(c, fake):
    data = bundle({"Paper/a.md": "Hi", "__MACOSX/Paper/._a.md": b"\0\xff", "__MACOSX/._Paper": b"\0"})
    assert c.post("/api/zip-preview", files={"f": ("a.zip", data)}).json()["others"] == ["Paper/a.md"]
    assert send(c, "a.zip", data).status_code == 200


def test_a_markdown_zip_keeps_its_other_files(c, fake):
    answer, asked = fake
    answer["images"] = [("images/image.png", png())]
    data = bundle({"Paper/text/note.md": "\ufeffHi", "Paper/text/a.png": png(), "Paper/fake.png": b"GIF89a", "Paper/b.svg": SVG, "Paper/old.emf": b"\x01\0\0\0",
                   "Paper/main.typ": "mine", "Paper/refs.bib": "@comment{x, y}\n@Article {müller:2020 , title={A}}\n@string{j = {J}}\n@book(b2,title={B})"})
    r = send(c, "Note.zip", data)
    assert r.status_code == 200, r.text
    kind, text, info = asked[0]
    assert (kind, text) == ("markdown", b"Hi")
    assert info["folder"] == "text" and info["keys"] == {"müller:2020": True, "b2": True} and info["bibliography"] == '"/refs.bib"'
    assert info["files"] == {"text/a.png": True, "fake.png": False, "b.svg": True, "old.emf": False, "main.typ": False, "refs.bib": False}
    doc = c.get(f"/api/docs/{r.json()['id']}").json()
    assert (doc["title"], doc["folder"]) == ("Note", "text")
    paths = {f["path"] for f in c.get(f"/api/projects/{doc['project_id']}").json()["files"]}
    assert paths == {"text/a.png", "fake.png", "b.svg", "old.emf", "main.typ", "refs.bib", "text/images/image.png"}


@pytest.mark.parametrize("name,data,status,code", [
    ("a.pdf", b"x", 415, "unsupported_file"), ("noname", b"x", 415, "unsupported_file"), ("a.tex.gz", b"x", 415, "unsupported_file"),
    ("a.md", b"\xff\xfe", 400, "not_utf8"), ("a.zip", b"x", 400, "invalid_file"),
    ("a.zip", bundle({"a.md": "a", "b.md": "b"}), 422, "several_documents"), ("a.zip", bundle({"a.txt": "a"}), 422, "no_document"),
    ("a.zip", bundle({"../a.md": "a"}), 400, "invalid_file"),
])
def test_files_that_are_refused(c, fake, name, data, status, code):
    r = send(c, name, data)
    assert (r.status_code, r.json()["detail"]["code"]) == (status, code)
    assert fake[1] == [] and projects(c) == []


def test_every_failure_leaves_no_project(c, fake, monkeypatch, tmp_path):
    answer, _ = fake

    def fail(*a):
        raise pandoc.problem(422, "conversion_timeout", "x")
    with monkeypatch.context() as m:
        m.setattr(convert, "convert", fail)
        assert send(c, "a.md", b"x").json()["detail"]["code"] == "conversion_timeout"
    with monkeypatch.context() as m:
        m.setattr(quota, "quota_cap", lambda: 10)
        r = send(c, "a.md", b"x")
        assert (r.status_code, r.json()["detail"]["code"]) == (413, "quota")
    with monkeypatch.context() as m:
        answer["images"] = [("images/a.png", png()), ("images/b.png", png())]
        put = project_files.store.put
        m.setattr(project_files.store, "put", lambda key, path, data: put(key, path, data) if "b.png" not in path else (_ for _ in ()).throw(OSError("full")))
        with pytest.raises(OSError):
            send(c, "a.md", b"x")
    assert projects(c) == []
    assert not [f for f in deps.get_files_dir().rglob("*") if f.is_file()]


def test_needs_an_account_and_is_limited_per_user(c, fake, monkeypatch):
    monkeypatch.setenv("RATE_IMPORT_PER_MIN", "1")
    assert send(c, "a.md", b"x").status_code == 200
    r = send(c, "a.md", b"x")
    assert (r.status_code, r.json()["detail"]["code"]) == (429, "rate_limited")
    c.post("/api/logout")
    assert send(c, "a.md", b"x").status_code == 401


def test_without_pandoc_the_error_is_clear(c, monkeypatch):
    register_user(c, "alice")
    monkeypatch.setattr(render, "TYPST_SOCKET", None)
    monkeypatch.setattr(pandoc.shutil, "which", lambda name: None)
    r = send(c, "a.docx", docx(p("x")))
    assert (r.status_code, r.json()["detail"]["code"]) == (501, "pandoc_missing")
    assert projects(c) == []


def test_errors_of_the_result_are_reported(c, fake, monkeypatch):
    def broken(text, files):
        assert files[0] == ("__doc__.typ", b"= Hi")
        raise HTTPException(422, {"message": "x", "diagnostics": [{}, {}]})
    monkeypatch.setattr(render, "check_source", broken)
    assert send(c, "a.md", b"x").json()["issues"] == [{"code": "typst_error", "count": 2}]

    def unavailable(text, files):
        raise HTTPException(503, "busy")
    monkeypatch.setattr(render, "check_source", unavailable)
    assert send(c, "a.md", b"x").json()["issues"] == [{"code": "not_checked", "count": 1}]


def test_the_worker_gets_the_file_through_the_socket(c, fake, monkeypatch):
    seen = []
    monkeypatch.setattr(render, "TYPST_SOCKET", "/run/x.sock")
    monkeypatch.setattr(render, "_remote_compile", lambda op, *args: seen.append((op, args[0], args[1])) or fake[0])
    assert send(c, "a.md", b"text").status_code == 200
    assert seen == [("import", "markdown", b"text")] and fake[1] == []


def test_one_conversion_at_a_time_and_a_short_queue(monkeypatch):
    monkeypatch.setattr(doc_import, "_running", threading.Semaphore(1))
    monkeypatch.setattr(doc_import, "_places", threading.Semaphore(2))
    monkeypatch.setattr(doc_import, "QUEUE_TIMEOUT_S", 0.05)

    def busy(user):
        with pytest.raises(HTTPException) as e, doc_import._turn(user):
            pass
        return e.value.status_code, e.value.detail["code"], e.value.headers  # type: ignore[index]
    with doc_import._turn("ann"):
        assert busy("bob") == (503, "busy", {"Retry-After": "5"})  # waits in the queue, then gives up
        assert doc_import._places.acquire(blocking=False)
        assert busy("bob")[1] == "busy"  # no place in the queue
        doc_import._places.release()
        monkeypatch.setattr(doc_import, "QUEUE_TIMEOUT_S", 60)
        assert busy("ann")[1] == "busy"  # at once: one import per user
    for _ in range(3):  # an error frees the place too
        with pytest.raises(ValueError), doc_import._turn("ann"):
            raise ValueError
    assert doc_import._users == set()


def test_who_waits_comes_before_who_was_just_there():
    line, order = doc_import._Line(), []
    assert line.acquire(1)

    def wait(name):
        assert line.acquire(5)
        order.append(name)
        line.release()
    others = []
    for name in ("bob", "cid"):
        others.append(threading.Thread(target=wait, args=(name,)))
        others[-1].start()
        while len(line.waiting) < len(others):
            time.sleep(0.001)
    line.release()
    wait("ann")
    for t in others:
        t.join()
    assert order == ["bob", "cid", "ann"] and not line.taken
    assert line.acquire(0) and not line.acquire(0.01) and not line.waiting  # gave up: nothing is handed to them later
    line.release()
    assert not line.taken


def test_another_user_waits_for_a_turn_and_gets_it(c, fake, monkeypatch):
    answer, asked = fake
    started, go_on = threading.Event(), threading.Event()

    def slow(kind, data, info):
        asked.append(data)
        started.set()
        assert go_on.wait(20)
        return answer
    monkeypatch.setattr(convert, "convert", slow)
    results: list = []

    def upload(user):
        results.append((user, doc_import.import_file(user, "a.md", io.BytesIO(user.encode()))["files"]))
    alice = threading.Thread(target=upload, args=("alice",))
    alice.start()
    assert started.wait(20)
    assert send(c, "b.md", b"x").json()["detail"]["code"] == "busy"  # alice again
    c.post("/api/logout")
    register_user(c, "bob")
    bob = threading.Thread(target=upload, args=("bob",))
    bob.start()
    go_on.set()
    alice.join(20)
    bob.join(20)
    assert sorted(results) == [("alice", 0), ("bob", 0)] and asked == [b"alice", b"bob"] and doc_import._users == set()


def test_a_hostile_word_file_needs_little_memory(tmp_path):
    """The compiler's own process reads the file, so no limit of Pandoc helps here."""
    size = 6_000_000
    for part, text in {"word/document.xml": "<mc:Fallback", "word/styles.xml": "\U0001f600a", "word/_rels/document.xml.rels": '<Relationship a="/image" '}.items():
        data = docx("", extra={part: text * (size // len(text.encode()))})
        tracemalloc.start()
        convert._check_docx(data, tmp_path / "out", Counter())
        peak = tracemalloc.get_traced_memory()[1]
        tracemalloc.stop()
        assert peak < 5 * size, part
    with pytest.raises(HTTPException) as e:
        convert._check_docx(docx("", extra={"word/header1.xml": b" " * (convert.XML_MAX + 1)}), tmp_path / "out", Counter())
    assert e.value.detail["code"] == "too_large_unpacked"  # type: ignore[index]


def test_what_word_files_lose_is_counted():
    count = convert._count_tags
    shape, box = b"<wps:wsp>", b"<wps:wsp><w:txbxContent></w:txbxContent>"
    assert +count(shape + box + b"<mc:Fallback>" + shape + b"<w:ins ></mc:Fallback>" + shape) == {"drawing": 2}
    assert +count(b'<w:object><v:imagedata/></w:object><w:object ><c:chart r:id="x"/>') == {"drawing": 2}
    assert +count(b"<w:ins w:id='1'><w:del w:id='1'><w:moveFrom w:id='1'><w:delText><w:moveFromRangeStart ") == {"tracked_change": 3}
    assert +count(b'<w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr><w:vanish/><w:vanish w:val="0"/><w:vanish w:val="true"/>') == {"hidden_text": 2}


@pytest.mark.parametrize("line,wanted", [
    ('```js title="a.js"', "```js"), ("```js{1,3}", "```js"), ("  ~~~ py {2}", "  ~~~py"), ("```{r, echo=FALSE}", "```r"), ("> - ```c++ x", "> - ```c++"),
    ("```{=typst}", "```typst"), ("```{1,3}", "```"), ("```js", "```js"), ("```{.python #a}", "```{.python #a}"), ("```", "```"), ("```a b``` c", "```a b``` c"),
])
def test_opening_lines_of_code_blocks(line, wanted):
    marks = "~~~" if "~" in line else "```"
    before = line.split(marks)[0].replace("-", " ")
    assert convert._plain_fences(f"{line}\n{before}```x y\n{before}{marks}\n".encode()).decode().split("\n")[0] == wanted


def test_worker_checks_the_result_and_removes_its_folder(monkeypatch, tmp_path):
    folders = []

    def run(text):
        def fake_pandoc(args, cwd, timeout=None):
            folders.append(cwd)
            assert args[-1] == "input" and "evil" not in " ".join(args)
            (cwd / "main.typ").write_text(text, encoding="utf-8")
            (cwd / "output.json").write_text('{"issues": [], "images": [], "bibliography": ""}')
        return fake_pandoc
    monkeypatch.setattr(pandoc, "command", lambda: ["pandoc"])
    info = {"folder": "evil", "files": {}, "keys": {}, "bibliography": "", "bib_name": "references.bib"}
    monkeypatch.setattr(pandoc, "run", run("ok"))
    comments = {"word/comments.xml": '<w:comments><w:comment w:id="0"/><w:comment w:id="1"/></w:comments>'}
    assert convert.convert("docx", docx(p("x"), extra=comments), info) == {"text": "ok", "images": [], "bibliography": "", "issues": {"comment": 2}}
    monkeypatch.setattr(pandoc, "run", run("x" * (MAX_TXT + 1)))
    with pytest.raises(HTTPException) as e:
        convert.convert("markdown", b"x", info)
    assert e.value.detail["code"] == "document_too_long"  # type: ignore[index]
    assert len(folders) == 2 and not any(f.exists() for f in folders)
