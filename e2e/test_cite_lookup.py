"""Citation lookup in the browser with a mocked answer: keyboard flow in the .bib view, then the cite picker."""
import re

import pytest
from helpers import cite_server, doc_project, file_text, put_file, register, wait_doc_sync
from playwright.sync_api import expect

FOUND = {"kind": "doi", "id": "10.1/x", "key": "doe2020", "type": "article", "title": "On Things", "year": "2020", "container": "Journal", "doi": "10.1/x",
         "eprint": "", "isbn": "", "published_doi": "", "creators": [{"role": "author", "literal": False, "last": "Doe", "first": "Jane", "suffix": "", "name": "Jane Doe"}],
         "biblatex": "@article{doe2020,\n  title = {On Things},\n  author = {Doe, Jane},\n  date = {2020},\n  doi = {10.1/x},\n}"}


@pytest.fixture(scope="module")
def base_url(tmp_path_factory):
    with cite_server(tmp_path_factory.mktemp("cite-data")) as url:
        yield url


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
