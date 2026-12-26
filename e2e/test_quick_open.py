"""Quick search: files, headings, sources, commands and projects in one field (ranking: tests/js/quick-open.test.cjs)."""
import re

from playwright.sync_api import expect

from e2e.helpers import doc_project, login, open_project, put_file, register, register_api, wait_doc_sync

SOURCE = '= Introduction\n\nText\n\n== Measured results\n\nMore text\n\n#bibliography("refs.bib")\n'
BIB = "@article{turing1937,\n  title = {On Computable Numbers},\n  author = {Turing, Alan},\n  date = {1937},\n}\n"


def _open(page, name):
    register(page, name)
    doc = page.request.post("/api/docs/create", data={"title": "Thesis", "content": SOURCE}).json()["id"]
    project = doc_project(page.request, doc)
    assert put_file(page.request, project, "refs.bib", BIB).ok
    assert put_file(page.request, project, "parts/methods.typ", "= Methods\n").ok
    page.request.post("/api/docs/create", data={"title": "Travel plan", "content": "= Trip\n"})
    page.reload()
    open_project(page, "Thesis")
    wait_doc_sync(page)
    return project


def _row(page, text):
    return page.locator(".quickOpen .navRow", has_text=text)


def test_one_field_finds_every_kind_by_keyboard(page):
    _open(page, "quick_kinds")
    page.locator("#cm .cm-content").click()
    requests = []
    page.on("request", lambda request: requests.append(request.url))
    page.keyboard.press("ControlOrMeta+K")
    field = page.get_by_role("combobox", name="Quick search")
    expect(field).to_be_focused()
    expect(page.locator(".quickOpen .navGroup")).to_have_text(["Files", "Headings", "Projects"])
    expect(_row(page, "Thesis")).to_have_count(0)  # the open document itself
    page.keyboard.press("Escape")
    expect(page.locator("#cm .cm-content")).to_be_focused()

    page.keyboard.press("ControlOrMeta+K")
    page.keyboard.type("measured")
    selected = page.locator(".quickOpen .navRow.selected")
    expect(selected).to_contain_text("Measured results")
    expect(selected).to_have_attribute("aria-selected", "true")
    page.keyboard.press("Enter")
    expect(page.locator("#cm .cm-syncLine")).to_have_text("== Measured results")
    expect(page.locator("#cm .cm-content")).to_be_focused()

    page.keyboard.press("ControlOrMeta+K")
    page.keyboard.type("mthds")
    page.keyboard.press("Enter")
    expect(page.locator("#title")).to_contain_text("methods.typ")
    expect(page.locator("#cm .cm-content")).to_contain_text("= Methods")

    page.keyboard.press("ControlOrMeta+K")
    page.keyboard.type("turing numbers")
    expect(selected).to_contain_text("On Computable Numbers")
    page.keyboard.press("Enter")
    expect(page.locator(".bibEntry.on")).to_contain_text("turing1937")

    page.keyboard.press("ControlOrMeta+K")  # the way back: the files used last come first
    expect(page.locator(".quickOpen .navGroup").first).to_have_text("Recent")
    expect(selected).to_contain_text("methods.typ")
    page.keyboard.type("travel")
    page.keyboard.press("Enter")
    expect(page.locator("#title")).to_have_text("Travel plan")
    assert not [url for url in requests if "/search" in url or "/sources" in url]


def test_commands_come_from_the_menus_with_their_shortcuts(page):
    _open(page, "quick_commands")
    page.keyboard.press("ControlOrMeta+K")
    page.keyboard.type(">dark mode")
    row = page.locator(".quickOpen .navRow").first
    expect(row).to_contain_text("Toggle dark mode")
    expect(row.locator("kbd")).to_have_text(re.compile("D$"))
    before = page.locator("html").get_attribute("data-theme")
    page.keyboard.press("Enter")
    expect(page.locator(".quickOpen")).to_have_count(0)
    expect(page.locator("html")).not_to_have_attribute("data-theme", before or "")

    page.keyboard.press("ControlOrMeta+K")
    page.keyboard.type("interface size")
    page.keyboard.press("Enter")
    expect(page.locator("#uiSizeSet")).to_be_visible()
    page.keyboard.press("Escape")

    page.locator('#menubar [data-menu="edit"]').click()
    page.locator("#menu button", has_text="Quick search").click()
    expect(page.get_by_role("combobox", name="Quick search")).to_be_focused()
    page.keyboard.type("Measured")
    page.keyboard.press("ArrowUp")  # the last row: search the texts, as Ctrl+K did before
    page.keyboard.press("Enter")
    expect(page.locator("#wsQ")).to_have_value("Measured")


def test_reviewers_only_see_what_they_may_do(page, browser, base_url):
    project = _open(page, "quick_owner")
    register_api(page, "quick_reader")  # signs this browser session in as the reader
    page.request.post("/api/login", data={"username": "quick_owner", "password": "pass1234pass"})
    response = page.request.post(f"/api/projects/{project}/members", data={"username": "quick_reader", "role": "reviewer"})
    assert response.ok, response.text()
    with browser.new_context(base_url=base_url, locale="en-US") as context:
        reader = context.new_page()
        login(reader, "quick_reader")
        open_project(reader, "Thesis")
        wait_doc_sync(reader)
        reader.keyboard.press("ControlOrMeta+K")
        field = reader.get_by_role("combobox", name="Quick search")
        field.fill(">bold")
        expect(reader.locator(".quickOpen .navRow")).to_have_count(0)
        for label in ("Move to trash", "Rename", "Format document", "Insert picture", "Undo"):
            field.fill(">" + label)
            expect(reader.locator(".quickOpen .navTitle > span:first-child", has_text=re.compile(f"^{label}"))).to_have_count(0)
        field.fill(">version history")
        expect(reader.locator(".quickOpen .navRow").first).to_contain_text("Version history")
