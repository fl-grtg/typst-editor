"""Sources: the project's entries and the paper search in the sidebar, papers as tabs, highlights and quotes."""
import re

import pytest
from helpers import cite_server, doc_project, file_text, put_file, register, wait_doc_sync
from playwright.sync_api import expect

TEXT = '= City water\n\nRain gardens help.\n\n#bibliography("refs.bib")\n'
BIB = "@article{hill2019,\n  title = {Green {Roofs} at Work},\n  author = {Hill, Ann and Moor, Bo},\n  date = {2019},\n}\n"


@pytest.fixture(scope="module")
def base_url(tmp_path_factory):
    with cite_server(tmp_path_factory.mktemp("sources-data")) as url:
        yield url


def _open(page, name, content=TEXT):
    register(page, name)
    doc = page.request.post("/api/docs/create", data={"title": "Paper", "content": content}).json()["id"]
    project = doc_project(page.request, doc)
    assert put_file(page.request, project, "refs.bib", BIB).ok
    page.reload()
    page.locator(".wDocTile", has_text="Paper").click()
    wait_doc_sync(page)
    return doc, project


def test_find_a_paper_add_and_cite_it(page):
    _, project = _open(page, "src_find")
    page.locator('.sbRail [data-rail="sources"]').click()
    row = page.locator(".srcRow")
    expect(row).to_have_count(1)
    expect(row).to_contain_text("Green Roofs at Work")
    expect(row).to_contain_text("Hill & Moor · 2019")
    expect(row).to_contain_text("Not cited yet")
    page.get_by_role("tab", name="Find").click()
    page.keyboard.type("rain city")
    page.keyboard.press("Enter")
    cards = page.locator(".paperCard")
    expect(cards).to_have_count(3)
    page.get_by_label("Since year").fill("2020")
    page.keyboard.press("Enter")
    expect(cards).to_have_count(1)
    page.locator("#cm .cm-line", has_text="Rain gardens help.").click()
    page.keyboard.press("End")
    page.keyboard.press("ArrowLeft")
    cards.get_by_role("button", name="Add and cite").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("Rain gardens help @example2021.")
    expect(cards).to_contain_text("In project")
    text = file_text(page.request, project, "refs.bib")
    assert text.startswith(BIB) and "@article{example2021," in text
    page.get_by_role("tab", name="In project").click()
    expect(row).to_have_count(2)
    page.get_by_role("searchbox", name="Filter sources").fill("sample")
    expect(row).to_have_count(1)
    expect(row).to_contain_text(re.compile("Rain gardens in dense cities"))
