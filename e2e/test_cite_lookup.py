"""Citation lookup in the browser with a mocked answer: keyboard flow in the .bib view, then the cite picker."""
import os
import re
import socket
import subprocess
import sys
import time
import urllib.request
from contextlib import suppress
from pathlib import Path

import pytest
from helpers import doc_project, file_text, put_file, register, wait_doc_sync
from playwright.sync_api import expect

FOUND = {"kind": "doi", "id": "10.1/x", "key": "doe2020", "type": "article", "title": "On Things", "year": "2020", "container": "Journal", "doi": "10.1/x",
         "eprint": "", "isbn": "", "published_doi": "", "creators": [{"role": "author", "literal": False, "last": "Doe", "first": "Jane", "suffix": "", "name": "Jane Doe"}],
         "biblatex": "@article{doe2020,\n  title = {On Things},\n  author = {Doe, Jane},\n  date = {2020},\n  doi = {10.1/x},\n}"}


@pytest.fixture(scope="module")
def base_url(tmp_path_factory):
    """A server of its own: the lookup happens on the server, and tests must not reach the real catalogues."""
    data = tmp_path_factory.mktemp("cite-data")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    env = {**os.environ, "DATA_DIR": str(data), "REGISTRATION": "open", "RATE_REGISTER_PER_HOUR": "1000", "RATE_CITE_PER_MIN": "1000"}
    url = f"http://127.0.0.1:{port}"
    with open(data / "server.log", "wb") as log:
        proc = subprocess.Popen([sys.executable, str(Path(__file__).with_name("cite_server.py")), str(port), "stress" if os.environ.get("E2E_STRESS") == "1" else ""],
                                cwd=Path(__file__).resolve().parents[1], env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + 60
            while True:
                try:
                    urllib.request.urlopen(url + "/healthz", timeout=1).close()
                    break
                except OSError:
                    assert time.monotonic() < deadline, (data / "server.log").read_text(errors="replace")[-2000:]
                    with suppress(subprocess.TimeoutExpired):  # try again, or stop at once when the server gave up
                        pytest.fail(f"server exited with {proc.wait(0.2)}: " + (data / "server.log").read_text(errors="replace")[-2000:])
            yield url
        finally:
            proc.terminate()
            proc.wait(timeout=10)


def test_lookup_adds_by_keyboard_and_the_picker_cites_it(page):
    register(page, "cite_lookup")
    page.route("**/api/cite/lookup?*", lambda route: route.fulfill(json=FOUND))
    doc = page.request.post("/api/docs/create", data={"title": "Paper", "content": '= Paper\n\n#bibliography("refs.bib")\n'}).json()["id"]
    project = doc_project(page.request, doc)
    assert put_file(page.request, project, "refs.bib", "@book{doe2020, title={Taken key}}\n").ok
    page.reload()
    page.locator(".wDocTile", has_text="Paper").click()
    wait_doc_sync(page)
    page.locator(":is(#own, #wsFiles) .doc .t").filter(has_text="refs.bib").click()
    page.get_by_role("button", name="Add by DOI, arXiv ID or ISBN").click()
    field = page.get_by_role("textbox", name="DOI, arXiv ID or ISBN")
    expect(field).to_be_focused()
    page.keyboard.type("10.1/x")
    page.keyboard.press("Enter")
    expect(page.locator(".citeFound")).to_contain_text("@doe2020a")
    expect(page.get_by_role("button", name="Add to refs.bib")).to_be_focused()
    page.keyboard.press("Enter")
    expect(page.locator(".bibEntry.on")).to_contain_text("doe2020a")
    expect(page.locator("#save")).to_have_text("Saved")

    page.locator(":is(#own, #wsFiles) .doc .t").filter(has_text=re.compile("^Paper$")).click()
    expect(page.locator("#cm .cm-content")).to_contain_text("= Paper")
    page.evaluate("window.openCitePicker()")
    page.get_by_role("tab", name="DOI / ISBN").click()
    expect(field).to_be_focused()
    page.keyboard.type("10.1/x")
    page.keyboard.press("Enter")
    page.get_by_role("button", name="Cite @doe2020a").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("@doe2020a")
    assert file_text(page.request, project, "refs.bib").count("10.1/x") == 1


def test_add_and_cite_reaches_open_bib_tabs(page):
    """The picker adds on the server: the .bib opened before, here and in a second browser tab, shows the entry."""
    register(page, "cite_adds")
    doc = page.request.post("/api/docs/create", data={"title": "Paper", "content": '= Paper\n\n#bibliography("refs.bib")\n'}).json()["id"]
    project = doc_project(page.request, doc)
    assert put_file(page.request, project, "refs.bib", "@book{own, title={Own}}\n").ok
    page.reload()
    page.locator(".wDocTile", has_text="Paper").click()
    wait_doc_sync(page)
    row = ":is(#own, #wsFiles) .doc .t"
    page.locator(row).filter(has_text="refs.bib").click()
    expect(page.locator(".bibEntry")).to_have_count(1)
    second = page.context.new_page()
    second.goto("/")
    second.locator(".wDocTile", has_text="Paper").click()
    second.locator(row).filter(has_text="refs.bib").click()
    expect(second.locator(".bibEntry")).to_have_count(1)

    page.locator(row).filter(has_text=re.compile("^Paper$")).click()
    expect(page.locator("#cm .cm-content")).to_contain_text("= Paper")
    page.evaluate("window.openCitePicker()")
    page.get_by_role("tab", name="DOI / ISBN").click()
    expect(page.get_by_role("textbox", name="DOI, arXiv ID or ISBN")).to_be_focused()
    page.keyboard.type("10.1038/nature14539")
    page.keyboard.press("Enter")
    page.get_by_role("button", name="Add and cite").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("@lecun2015")
    expect(second.locator(".bibEntry")).to_have_count(2)
    expect(second.locator(".bibEntry").last).to_contain_text("lecun2015")
    page.locator(row).filter(has_text="refs.bib").click()
    expect(page.locator(".bibEntry").last).to_contain_text("lecun2015")
    expect(page.locator(".bibEntry")).to_have_count(2)
    text = file_text(page.request, project, "refs.bib")
    assert text.startswith("@book{own, title={Own}}\n\n@article{lecun2015,") and text.count("@article") == 1
