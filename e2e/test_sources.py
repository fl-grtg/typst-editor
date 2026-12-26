"""Sources: the project's entries and the paper search in the sidebar, papers as tabs, and quotes."""
import re
from pathlib import Path

import pytest
from helpers import (
    cite_server,
    doc_project,
    file_text,
    open_project,
    put_file,
    register,
    register_api,
    trash_panel,
    wait_doc_sync,
    wait_until,
)
from playwright.sync_api import expect

TEXT = '= City water\n\nRain gardens help.\n\n#bibliography("refs.bib")\n'
TAB = "Green Roofs"  # of the paper of hill2019
BIB = "@article{hill2019,\n  title = {Green {Roofs} at Work},\n  author = {Hill, Ann and Moor, Bo},\n  date = {2019},\n}\n"
PDF = (Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "sources" / "paper.pdf").read_bytes()
PDF_ROW = ".srcRow:has(.srcPdf)"
SELECT = """([page, from, to]) => {
  const walk = document.createTreeWalker(document.querySelector(`.srcPage[data-page="${page}"] .textLayer`), NodeFilter.SHOW_TEXT), nodes = []
  let node, text = ''
  while ((node = walk.nextNode())) { nodes.push([text.length, node]); text += node.data }
  const start = text.indexOf(from), end = text.indexOf(to, start) + to.length, range = document.createRange()
  const put = (at, end) => { const [first, n] = nodes.filter(([o]) => end ? o < at : o <= at).at(-1); range[end ? 'setEnd' : 'setStart'](n, at - first) }
  put(start); put(end, true)
  range.startContainer.parentElement.scrollIntoView({ block: 'center' })
  getSelection().removeAllRanges(); getSelection().addRange(range)
}"""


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
    expect(row).to_have_attribute("title", re.compile("Green Roofs at Work"))
    expect(row).to_contain_text("Green Roofs at Work")
    search = page.locator("#srcQ")  # a dialog over the panel hides it from roles
    page.locator("#cm .cm-line", has_text="Rain gardens help.").click()
    page.keyboard.press("End")
    page.keyboard.press("ArrowLeft")
    search.fill("rain city")
    page.get_by_role("button", name="Search catalogues").click()
    papers = page.locator(".paperFind .paperCard")
    expect(papers).to_have_count(3)
    found, held = papers.filter(has_text="Rain gardens"), []
    page.route("**/cite", lambda route: held.append(route))
    found.locator(".paperTitle").click()
    dialog = page.get_by_role("dialog", name="Add a source")
    dialog.get_by_role("button", name="Add a source", exact=True).click()
    expect(row.first).to_have_attribute("aria-busy", "true")  # on top of the list before the server has it
    expect(search).to_have_value("")
    held.pop().continue_()
    expect(found.locator(".paperHas")).to_be_visible()
    expect(dialog.get_by_role("button", name="In project", exact=True)).to_be_disabled()
    expect(row.first).to_have_attribute("data-key", "example2021")
    page.keyboard.press("Escape")
    added = page.locator('.srcRow[data-key][title*="Rain gardens"]')
    expect(added.locator(".srcPdf")).to_be_visible()  # the free one came with it
    added.hover()
    added.get_by_role("button", name="Cite", exact=True).click()
    expect(page.locator("#cm .cm-content")).to_contain_text("Rain gardens help @example2021.")
    text = file_text(page.request, project, "refs.bib")
    assert text.startswith(BIB) and "@article{example2021," in text
    page.locator("#srcAdd").click()
    expect(page.locator(".paperHead input")).to_be_focused()
    page.keyboard.type("https://doi.org/10.1038/nature14539")
    page.keyboard.press("Enter")
    expect(papers).to_have_count(1)
    expect(papers.locator(".paperTitle")).to_have_text("Deep learning")
    page.keyboard.press("Escape")

    expect(row).to_have_count(2)
    page.locator("#srcFilterBtn").click()
    page.get_by_role("dialog", name="Filter sources").get_by_role("button", name="Not cited yet").click()
    page.keyboard.press("Escape")
    expect(row).to_have_count(1)
    expect(row).to_have_attribute("title", re.compile("Green Roofs"))
    search.fill("rain")
    expect(row).to_have_count(0)


def _attach(page, project, key="hill2019"):
    response = page.request.put(f"/api/projects/{project}/source-pdfs?key={key}", data=PDF)
    assert response.ok, response.text()
    return response.json()["id"]


def _select(page, number, start, end):
    ready = page.locator(f'.srcPage[data-page="{number}"][data-ready]')
    page.locator(f'.srcPage[data-page="{number}"]').scroll_into_view_if_needed()  # it is drawn once it is near
    expect(ready.locator(".textLayer")).to_contain_text(start)
    page.evaluate(SELECT, [number, start, end])
    expect(page.locator(".srcQuoteBar")).to_be_visible()


def test_quote_from_the_paper(page):
    _, project = _open(page, "src_paper")
    _attach(page, project)
    line = page.locator("#cm .cm-line", has_text="Rain gardens help.")
    line.click()
    page.keyboard.press("End")
    page.locator('.sbRail [data-rail="sources"]').click()
    page.locator(PDF_ROW).click()
    expect(page.locator("#tabs .tabw.on")).to_contain_text(TAB)
    expect(page.locator("#preview")).to_be_visible()

    expect(page.locator(".srcRow.on")).to_have_count(1)
    expect(page.locator("#tools")).to_be_hidden()
    page.locator('.srcPage[data-page="2"]').scroll_into_view_if_needed()
    _select(page, 2, "On average", "summer rain")
    page.get_by_role("button", name="Quote", exact=True).click()
    expect(page.locator("#tabs .tabw.on")).to_contain_text(TAB)  # reading goes on
    page.get_by_role("button", name="Go there").click()
    expect(line).to_have_text('Rain gardens help. "On average, the planted roofs held back 58 percent of the summer rain" @hill2019[p. 2]')

    page.locator("#tabs .tab", has_text=TAB).click()
    _select(page, 2, "On average", "summer rain")
    page.get_by_role("button", name="Highlight", exact=True).click()
    marks = page.locator(".srcMarkRow")
    expect(marks).to_have_count(2)  # the quote left one too
    quoted = page.locator(".srcMarkRow.is-quoted")
    expect(quoted).to_have_count(1)
    page.locator(".srcMarkRow.is-mark").get_by_role("button", name="Highlight actions").click()
    page.get_by_role("menuitem", name="Cite page").click()  # in the writer's own words
    expect(page.get_by_text("Cited @hill2019 in the text.").first).to_be_visible()  # said once the paper is on screen again
    page.locator("#tabs .tab", has_text="Paper").click()
    expect(line).to_contain_text("summer rain\" @hill2019[p. 2] @hill2019[p. 2]")
    row = page.locator(".srcRow", has_text="Green Roofs at Work")
    row.hover()
    row.get_by_role("button", name="Cite", exact=True).click()
    expect(line).to_contain_text("@hill2019[p. 2] @hill2019[p. 2] @hill2019")


def _open_paper(page):
    page.locator('.sbRail [data-rail="sources"]').click()
    page.locator(".srcPdf").click()
    expect(page.locator('.srcPage[data-page="1"][data-ready]')).to_be_visible()


def _write(page, project, path, text):  # over the file that is there, like a co-author
    response = page.request.put(f"/api/projects/{project}/files/{path}?force=true", data=text)
    assert response.ok, response.text()


def _version(page, project, path):
    return page.request.get(f"/api/projects/{project}/files/{path}").headers["x-file-version"]


def _bib(key, name="rain"):
    return f"@article{{{key},\n  title = {{Green Roofs at Work}},\n  doi = {{10.1/{name}}},\n}}\n"


def test_quote_follows_the_cursor_in_a_chapter_and_can_be_undone(page):
    _, project = _open(page, "src_chapter")
    _attach(page, project)
    chapter = "Rain falls on the city.\n\nThe end.\n"
    assert put_file(page.request, project, "ch.typ", chapter).ok
    page.locator("aside .doc .t", has_text="ch.typ").first.click()
    text = page.locator("#cm .cm-content")
    text.locator(".cm-line", has_text="Rain falls").click()
    page.keyboard.press("End")
    _open_paper(page)
    _write(page, project, "ch.typ", "A line from a co-author.\n" + chapter)
    _select(page, 1, "Each roof", "outlet")
    page.get_by_role("button", name="Quote", exact=True).click()
    page.get_by_role("button", name="Go there").click()
    line = text.locator(".cm-line", has_text="Rain falls")
    expect(line).to_have_text('Rain falls on the city. "Each roof carries a gauge at the outlet" @hill2019[p. 1]')
    page.get_by_role("button", name="Undo", exact=True).click()
    expect(line).to_have_text("Rain falls on the city.")
    expect(text).to_contain_text("A line from a co-author.")

    page.locator("#tabs .tab", has_text=TAB).click()
    delete = f"/api/projects/{project}/files/ch.typ?version="  # the undo may still be on its way into the file
    wait_until(page, lambda: page.request.delete(delete + _version(page, project, "ch.typ")).ok, "chapter deleted")
    _select(page, 1, "Each roof", "outlet")
    page.get_by_role("button", name="Quote", exact=True).click()  # the chapter is gone: the document takes it
    expect(page.locator("#toast")).to_contain_text("ch.typ is no longer there")
    page.get_by_role("button", name="Go there").click()
    expect(page.locator("#tabs .tabw.on")).to_contain_text("Paper")
    expect(text).to_contain_text("carries a gauge")


def test_quote_uses_the_key_and_file_of_now(page):
    _, project = _open(page, "src_renamed")
    _write(page, project, "refs.bib", _bib("old1"))
    response = page.request.put(f"/api/projects/{project}/source-pdfs?key=old1&doi=10.1/rain", data=PDF)
    assert response.ok
    _open_paper(page)
    page.locator('.sbRail [data-rail="ws"]').click()  # the panel is closed: nothing repaints the list
    expect(page.locator("#srcSide")).to_be_hidden()
    _write(page, project, "refs.bib", _bib("new1"))
    moved = page.request.post(f"/api/projects/{project}/files-move", data={
        "path": "refs.bib", "target": "lit.bib", "version": _version(page, project, "refs.bib"), "fix_refs": True})
    assert moved.ok, moved.text()
    _select(page, 1, "Each roof", "outlet")
    page.get_by_role("button", name="Quote", exact=True).click()
    page.get_by_role("button", name="Go there").click()
    text = page.locator("#cm .cm-content")
    expect(text).to_contain_text('at the outlet" @new1[p. 1]')
    expect(text).to_contain_text('#bibliography("lit.bib")')


def test_replace_follows_a_renamed_entry(page):
    _, project = _open(page, "src_replace")
    _write(page, project, "refs.bib", _bib("new1"))
    source = page.request.put(f"/api/projects/{project}/source-pdfs?key=old1&doi=10.1/rain", data=PDF).json()["id"]
    page.locator('.sbRail [data-rail="sources"]').click()
    page.locator(PDF_ROW).get_by_role("button", name="Source actions").click()
    with page.expect_file_chooser() as chooser:
        page.get_by_role("menuitem", name="Replace PDF").click()
    with page.expect_response(lambda r: r.request.method == "PUT" and "source-pdfs" in r.url) as stored:
        chooser.value.set_files({"name": "new.pdf", "mimeType": "application/pdf", "buffer": PDF})
    assert (stored.value.json()["id"], stored.value.json()["key"]) == (source, "new1")
    expect(page.locator(PDF_ROW)).to_have_count(1)
    expect(page.locator("#tabs .tabw.on")).to_contain_text(TAB)


def test_a_reviewer_reads_but_does_not_quote(page, browser, base_url):
    _, project = _open(page, "src_owner")
    _attach(page, project)
    with browser.new_context(base_url=base_url, locale="en-US") as context:
        guest = context.new_page()
        register_api(guest, "src_reviewer")
        assert page.request.post(f"/api/projects/{project}/members", data={"username": "src_reviewer", "role": "reviewer"}).ok
        guest.goto("/")
        open_project(guest, "Paper")
        wait_doc_sync(guest)
        _open_paper(guest)
        guest.evaluate(SELECT, [1, "We compared", "outflow"])
        guest.locator(".srcRow").get_by_role("button", name="Source actions").click()
        expect(guest.get_by_role("menuitem", name="Cite")).to_be_disabled()
        guest.keyboard.press("Escape")
        guest.evaluate(SELECT, [1, "We compared", "outflow"])
        expect(guest.get_by_role("button", name="Note", exact=True)).to_be_visible()
        expect(guest.get_by_role("button", name="Quote", exact=True)).to_be_hidden()
        guest.get_by_role("button", name="Note", exact=True).click()
        guest.keyboard.type("Which roof?")
        guest.keyboard.press("Enter")
        expect(guest.locator("#srcCard")).to_be_hidden()

        page.locator('.sbRail [data-rail="sources"]').click()  # everyone in the project sees it, with the name
        page.locator(PDF_ROW).click()
        note = page.locator(".srcMarkRow", has_text="Which roof?")
        expect(note).to_have_attribute("title", re.compile("src_reviewer"))
        note.click()
        card = page.get_by_role("dialog", name="Note")
        expect(card).to_contain_text("We compared the outflow")
        expect(card.get_by_role("button", name="Edit note")).to_have_count(0)
        card.get_by_role("button", name="Close").click()
        guest.locator(".srcMarkRow").get_by_role("button", name="Highlight actions").click()
        guest.get_by_role("menuitem", name="Delete").click()
        expect(guest.locator(".srcMarkRow")).to_have_count(0)
        expect(note).to_have_count(0)
        guest.keyboard.press("Control+z")
        expect(guest.locator(".srcMarkRow", has_text="Which roof?")).to_have_count(1)
        expect(guest.get_by_role("button", name="Undo", exact=True)).to_have_count(0)  # its message goes too
        expect(note).to_have_count(1)


def test_notes_are_found_filtered_and_edited(page, browser, base_url):
    _, project = _open(page, "src_notes")
    source = _attach(page, project)
    with browser.new_context(base_url=base_url, locale="en-US") as context:
        other = context.new_page()
        register_api(other, "src_mate")
        assert page.request.post(f"/api/projects/{project}/members", data={"username": "src_mate", "role": "editor"}).ok
        spot = {"page": 2, "start": 0, "end": 7, "text": "Results"}
        assert other.request.post(f"/api/projects/{project}/source-pdfs/{source}/marks", data={"quote": "Results", "spots": [spot], "label": "2", "note": "Too short"}).ok
    _open_paper(page)
    _select(page, 1, "A planted roof", "water down")
    page.get_by_role("button", name="Note", exact=True).click()
    page.keyboard.type("Chapter two")
    page.keyboard.press("Enter")
    rows = page.locator(".srcMarkRow")
    expect(rows).to_have_count(2)
    rows.first.click()
    page.get_by_role("button", name="Edit note").click()
    page.keyboard.press("End")
    page.keyboard.type(" or three")
    page.get_by_role("dialog", name="Note").get_by_role("button", name="Save").click()
    expect(rows.first).to_contain_text("Chapter two or three")
    page.locator(".srcMark.is-note i").first.hover(force=True)  # it shows its note like a comment in the text
    expect(page.locator("#sourceFile .pvTip")).to_contain_text("Chapter two or three")
    rows.first.hover()
    expect(page.locator("#sourceFile .pvTip")).to_be_hidden()
    spot = {"page": 1, "start": 0, "end": 5, "text": "Green"}
    first = page.request.post(f"/api/projects/{project}/source-pdfs/{source}/marks", data={"quote": "Green", "spots": [spot], "label": "1", "note": "Title"})
    assert first.ok
    expect(rows).to_contain_text(["Title", "Chapter two or three", "Too short"])  # in reading order, not by age
    assert page.request.delete(f"/api/projects/{project}/source-pdfs/{source}/marks/{first.json()['id']}").ok
    expect(rows).to_have_count(2)

    page.locator("#srcFilterBtn").click()
    menu = page.get_by_role("dialog", name="Filter sources")
    menu.get_by_role("searchbox").fill("mate")
    expect(menu.locator(".reviewOption")).to_have_count(1)
    menu.get_by_role("button", name="src_mate").click()
    page.keyboard.press("Escape")
    expect(menu).to_be_hidden()
    expect(rows).to_have_count(1)
    expect(rows).to_contain_text("Too short")
    page.locator(PDF_ROW).click()  # folds under a filter too
    expect(rows).to_have_count(0)
    page.locator(PDF_ROW).click()
    expect(rows).to_have_count(1)
    page.locator("#srcFilterBtn").click()
    menu.get_by_role("button", name="Clear filters").click()
    page.keyboard.press("Escape")
    page.get_by_role("searchbox", name="Search sources").fill("three")
    expect(rows).to_have_count(1)
    expect(rows).to_contain_text("Chapter two")


def test_ctrl_click_on_a_citation_opens_the_quoted_page(page):
    _, project = _open(page, "src_click", TEXT.replace("help.", "help @hill2019[p. 3]."))
    _attach(page, project)
    page.locator("#cm .cm-line span", has_text="hill2019").first.click(modifiers=["Control"])
    expect(page.locator("#tabs .tabw.on")).to_contain_text(TAB)
    expect(page.get_by_label("Page", exact=True)).to_have_value("3")


def test_find_in_the_cite_dialog_and_get_the_free_pdf(page):
    _, project = _open(page, "src_dialog")
    page.locator("#cm .cm-line", has_text="Rain gardens help.").click()
    page.keyboard.press("End")
    page.keyboard.type(" ")
    page.evaluate("window.openCitePicker()")
    page.get_by_role("dialog").get_by_role("tab", name="Find").click()
    page.keyboard.type("rain city")
    page.keyboard.press("Enter")
    page.locator(".paperCard", has_text="Rain gardens").locator(".paperTitle").click()
    page.get_by_role("button", name="Add and cite").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("Rain gardens help. @example2021")
    assert "@article{example2021," in file_text(page.request, project, "refs.bib")
    page.locator('.sbRail [data-rail="sources"]').click()
    row = page.locator('.srcRow[title*="Rain gardens"]')
    expect(row.locator(".srcPdf")).to_be_visible()  # it came along
    row.click()
    expect(page.locator("#tabs .tabw.on")).to_contain_text("Rain gardens in dense cities")
    expect(page.locator('.srcPage[data-page="1"][data-ready]')).to_be_visible()


def test_a_dropped_pdf_finds_its_entry(page):
    _, project = _open(page, "src_drop")
    assert put_file(page.request, project, "more.bib", "@article{roofs, title = {Green Roofs at Work: Ten Summers of Runoff Data}}\n").ok
    page.locator('.sbRail [data-rail="sources"]').click()
    expect(page.locator(".srcRow")).to_have_count(2)
    drop = """(target, bytes) => {
      const data = new DataTransfer()
      data.items.add(new File([new Uint8Array(bytes)], 'scan.pdf', { type: 'application/pdf' }))
      for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }))
    }"""
    page.locator("#srcList").evaluate(drop, list(PDF))
    pick = page.get_by_role("dialog", name="Choose a source")
    expect(pick.get_by_role("option").first).to_contain_text("New source")
    expect(pick.get_by_role("option", selected=True)).to_contain_text("@roofs")  # its title stands on the first page
    page.keyboard.press("Enter")
    expect(page.locator("#tabs .tabw.on")).to_contain_text("Green Roofs at Work: Ten Summers")
    page.locator('.srcRow[data-key="hill2019"]').evaluate(drop, list(PDF))
    expect(page.locator("#tabs .tabw.on")).to_contain_text(TAB)
    expect(page.locator(PDF_ROW)).to_have_count(2)
    page.locator("#srcList").evaluate(drop, list(PDF))
    expect(pick).to_be_visible()
    page.keyboard.press("Escape")  # adds nothing
    expect(pick).to_have_count(0)
    expect(page.locator(".srcRow")).to_have_count(2)
    page.locator("#srcList").evaluate(drop, list(PDF))
    pick.get_by_role("option", name="New source").click()
    expect(page.locator("#toast .toastTitle", has_text="has no entry yet")).to_be_visible()
    expect(page.locator(".srcRow")).to_have_count(3)


def test_phone_quotes_and_returns_to_the_text(page, browser, base_url):
    with browser.new_context(base_url=base_url, locale="en-US", is_mobile=True, has_touch=True, viewport={"width": 390, "height": 844}) as context:
        phone = context.new_page()
        _, project = _open(phone, "src_phone")
        _attach(phone, project)
        phone.tap("#menuMore")
        phone.get_by_role("menuitem", name="Sources").tap()
        phone.locator(PDF_ROW).tap()
        expect(phone.locator("#sourceFile")).to_be_visible()
        box = phone.locator("#sourceFile").bounding_box()
        assert box["width"] == 390
        expect(phone.locator("#srcSide")).to_be_hidden()
        _select(phone, 1, "Each roof", "outlet")
        phone.get_by_role("button", name="Quote", exact=True).tap()
        expect(phone.locator("#sourceFile")).to_be_hidden()
        expect(phone.locator("#cm .cm-content")).to_contain_text('Rain gardens help. "Each roof carries a gauge at the outlet" @hill2019[p. 1]')


def _plain(browser, *words):  # one page without a number per word
    with browser.new_context() as context:
        maker = context.new_page()
        maker.set_content("".join(f'<p style="break-after: page; margin-top: 300px">Rain on day {word} of the walk</p>' for word in words))
        return maker.pdf()


def test_a_paper_without_page_numbers_and_a_selection_over_many_pages(page, browser):
    _, project = _open(page, "src_plain")
    plain = _plain(browser, "one", "two", "three", "four", "five", "six", "seven", "eight")
    assert page.request.put(f"/api/projects/{project}/source-pdfs?key=hill2019", data=plain).ok
    _open_paper(page)
    _select(page, 1, "Rain on day one", "walk")
    page.locator('.srcPage[data-page="8"]').scroll_into_view_if_needed()
    expect(page.locator('.srcPage[data-page="8"][data-ready]')).to_be_visible()
    expect(page.locator('.srcPage[data-page="3"][data-ready]')).to_have_count(0)  # far away and dropped
    expect(page.locator('.srcPage[data-page="1"][data-ready]')).to_have_count(1)  # holds the start of the selection
    page.evaluate("""() => {
      const text = document.querySelector('.srcPage[data-page="8"] .textLayer span').firstChild
      getSelection().extend(text, 4)
    }""")
    expect(page.locator(".srcQuoteBar")).to_be_visible()
    page.get_by_role("button", name="Quote", exact=True).click()
    expect(page.locator("#toast")).to_contain_text("Check the page number")
    page.get_by_role("button", name="Go there").click()
    text = page.locator("#cm .cm-content")
    expect(text).to_contain_text("Rain on day one of the walk Rain on day two of the walk")
    expect(text).to_contain_text("Rain on day seven of the walk Rain")
    page.keyboard.type("41–48")
    expect(text).to_contain_text("@hill2019[pp. 41–48]")

    page.locator("#tabs .tab", has_text=TAB).click()  # the cursor stays in the page number
    _select(page, 2, "Rain", "two")
    page.get_by_role("button", name="Quote", exact=True).click()
    page.get_by_role("button", name="Go there").last.click()
    expect(text).to_contain_text('seven of the walk Rain] "Rain on day two" @hill2019[p. 2]')  # behind the block quote, not in it


def test_go_there_does_nothing_in_another_document(page):
    _, project = _open(page, "src_left")
    _attach(page, project)
    assert page.request.post(f"/api/projects/{project}/docs", data={"title": "Other", "content": "= Other"}).ok
    _open_paper(page)
    page.locator('.sbRail [data-rail="ws"]').click()
    _select(page, 1, "Each roof", "outlet")
    page.get_by_role("button", name="Quote", exact=True).click()
    page.locator("#toast .toast").hover()  # keeps the message
    page.locator("#wsFiles .doc .t", has_text="Other").first.dispatch_event("click")
    expect(page.locator("#cm .cm-content")).to_have_text("= Other")
    page.get_by_role("button", name="Go there").click()
    expect(page.locator("#toast .toast")).to_have_count(0)
    expect(page.locator("#cm .cm-content")).to_have_text("= Other")
    expect(page.locator("#title")).to_have_text("Other")


def test_one_key_in_two_files_keeps_the_pdf_of_its_own_entry(page):
    _, project = _open(page, "src_twins")
    _write(page, project, "refs.bib", _bib("same"))
    assert put_file(page.request, project, "more.bib", _bib("same", "snow").replace("Green Roofs", "Snow Loads")).ok
    assert page.request.put(f"/api/projects/{project}/source-pdfs?key=same&doi=10.1/rain", data=PDF).ok
    page.locator('.sbRail [data-rail="sources"]').click()
    expect(page.locator(PDF_ROW)).to_have_attribute("title", re.compile("Green Roofs"))
    other = page.locator('.srcRow[title*="Snow Loads"]')
    expect(page.locator(PDF_ROW)).to_have_count(1)
    other.get_by_role("button", name="Source actions").click()
    expect(page.get_by_role("menuitem", name="Get free PDF")).to_be_disabled()
    expect(page.get_by_role("menuitem", name="Upload PDF")).to_be_disabled()


def test_the_paper_fits_at_a_large_interface_size(page):
    page.add_init_script("localStorage.setItem('typst_ui', '150')")
    _, project = _open(page, "src_large")
    _attach(page, project)
    _open_paper(page)
    _select(page, 1, "Each roof", "outlet")
    pane, bar = page.locator("#sourceFile").bounding_box(), page.locator(".srcQuoteBar").bounding_box()
    assert pane["x"] <= bar["x"] and bar["x"] + bar["width"] <= pane["x"] + pane["width"]
    assert page.locator(".srcPages").evaluate("e => e.scrollWidth <= e.clientWidth")
    # A narrower window: the pages follow at once and the text on top stays there.
    spot = """e => { const p = e.querySelector('[data-page="2"]'); return (e.scrollTop - p.offsetTop) / p.offsetHeight }"""
    pages = page.locator(".srcPages")
    pages.evaluate("""e => { const p = e.querySelector('[data-page="2"]'); e.scrollTop = p.offsetTop + p.offsetHeight / 4 }""")
    wide = pages.evaluate("e => e.clientWidth")
    page.set_viewport_size({"width": 1230, "height": 480})
    page.wait_for_function("w => document.querySelector('.srcPages').clientWidth < w", arg=wide)
    page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
    assert pages.evaluate("e => e.scrollWidth <= e.clientWidth")
    assert abs(pages.evaluate(spot) - .25) < .02


def test_a_source_folds_gets_a_name_and_a_pdf(page):
    _, project = _open(page, "src_menu")
    bib = "@article{hill2019, title={Green Roofs}, year={2019}}\n@book{lake2016, title={Sponge City}, year={2016}, doi={10.1234/lake}}\n"
    assert page.request.put(f"/api/projects/{project}/files/refs.bib?force=true", data=bib).ok
    _attach(page, project)
    _open_paper(page)
    bare = page.locator('.srcRow[data-key="lake2016"]')
    bare.hover()
    bare.get_by_role("button", name="Add a PDF").click()
    expect(page.locator("#menu").get_by_text("Upload PDF")).to_be_visible()
    expect(page.locator("#menu").get_by_text("Get free PDF")).to_be_visible()
    page.keyboard.press("Escape")
    bare.click(button="right")
    page.locator("#menu").get_by_text("Rename source").click()
    page.get_by_role("textbox", name="Rename source").fill("Handbook")
    page.keyboard.press("Enter")
    expect(bare.locator("b")).to_have_text("Handbook")
    bare.click(button="right")
    page.locator("#menu").get_by_text("Remove source").click()
    expect(bare).to_have_count(0)
    page.keyboard.press("Control+z")
    expect(bare.locator("b")).to_have_text("Handbook")
    held = []
    page.route("**/source-pdfs/remove", lambda route: held.append(route))
    bare.click(button="right")
    page.locator("#menu").get_by_text("Remove source").click()
    wait_until(page, lambda: held)
    page.keyboard.press("Control+z")  # faster than the server
    with page.expect_response("**/api/trash/*/restore"):
        held.pop().continue_()
    page.unroute("**/source-pdfs/remove")
    expect(bare.locator("b")).to_have_text("Handbook")
    page.locator('.sbRail [data-rail="ws"]').click()  # a tab renames in the list, which opens for it
    page.locator("#tabs").get_by_text(TAB).click(button="right")
    page.locator("#menu").get_by_text("Rename source").click()
    page.locator("#srcList").get_by_role("textbox", name="Rename source").fill("Roofs")
    page.keyboard.press("Enter")
    expect(page.locator("#tabs").get_by_text("Roofs", exact=True)).to_be_visible()
    expect(page.locator(f"{PDF_ROW} b")).to_have_text("Roofs")
    assert "title={Roofs}" in page.request.get(f"/api/projects/{project}/files/refs.bib").text()
    _select(page, 1, "A planted roof", "water down")
    page.get_by_role("button", name="Highlight", exact=True).click()
    expect(page.locator(".srcMarkRow")).to_have_count(1)
    page.locator(PDF_ROW).click()  # the whole row folds
    expect(page.locator(".srcMarkRow")).to_have_count(0)
    page.locator(PDF_ROW).click(button="right")
    page.locator("#menu").get_by_text("Remove source").click()  # with its PDF and highlights
    row = page.locator('.srcRow[data-key="hill2019"]')
    expect(row).to_have_count(0)
    expect(page.locator("#sourceFile")).to_be_hidden()
    assert "hill2019" not in page.request.get(f"/api/projects/{project}/files/refs.bib").text()
    page.get_by_role("button", name="Undo", exact=True).last.click()
    expect(page.locator(PDF_ROW)).to_have_attribute("aria-expanded", "false")  # its highlight is back
    assert "hill2019" in page.request.get(f"/api/projects/{project}/files/refs.bib").text()
    page.locator(PDF_ROW).click(button="right")
    page.locator("#menu").get_by_text("Show entry").click()
    entry = page.locator(".bibRow", has_text="hill2019")
    entry.hover()
    entry.get_by_role("button", name="Source actions").click()  # the same menu in the .bib file
    page.locator("#menu").get_by_text("Remove source").click()
    expect(entry).to_have_count(0)
    expect(page.locator(PDF_ROW)).to_have_count(0)
    page.reload()  # without Undo it is in the trash
    trash_panel(page)
    gone = page.locator("#trash .doc")
    expect(gone.locator(".srcKind")).to_have_text("Source")
    gone.hover()
    gone.get_by_role("button", name=re.compile("Restore")).click()
    expect(gone).to_have_count(0)
    page.locator('.sbRail [data-rail="sources"]').click()
    expect(page.locator(PDF_ROW)).to_have_attribute("aria-expanded", "false")
    page.locator(PDF_ROW).click(button="right")
    page.locator("#menu").get_by_text("Remove PDF").click()
    expect(page.locator(PDF_ROW)).to_have_count(0)
    expect(row).to_have_count(1)
    trash_panel(page)
    expect(gone.locator(".srcKind")).to_have_text("Only PDF")


def test_the_paper_search_narrows_by_filters(page):
    _open(page, "src_filters")
    page.locator('.sbRail [data-rail="sources"]').click()
    page.locator("#srcAdd").click()
    dialog, papers = page.get_by_role("dialog", name="Add a source"), page.locator(".paperFind .paperCard")
    expect(page.locator(".paperHead input")).to_be_focused()
    expect(dialog.get_by_role("button", name="Upload PDF")).to_be_visible()  # before a search: this and the field
    expect(dialog.get_by_role("button", name="Search", exact=True)).to_have_count(0)
    page.keyboard.type("city")  # it searches when the typing rests
    expect(papers).to_have_count(3)
    dialog.get_by_role("button", name="Search filters").click()
    dialog.get_by_role("spinbutton", name="Year: From").fill("2016")
    with page.expect_request(lambda r: "year_from=2016" in r.url and "year_to=2020" in r.url):
        dialog.get_by_role("spinbutton", name="Year: To").fill("2020")
        page.keyboard.press("Enter")
    expect(papers).to_have_count(1)
    expect(papers.locator(".paperDetail")).to_contain_text("Shade lowers the surface temperature")
    dialog.get_by_role("button", name="Review article").click()
    with page.expect_request(lambda r: "type=review%2Cdissertation" in r.url):
        dialog.get_by_role("button", name="Thesis").click()
    expect(dialog.get_by_role("button", name="Thesis")).to_have_attribute("aria-pressed", "true")
    dialog.get_by_role("searchbox", name="Find a filter").fill("lang")  # finds options and whole sections
    expect(dialog.get_by_role("button", name="German")).to_be_visible()
    expect(dialog.get_by_role("button", name="Thesis")).to_be_hidden()
    dialog.get_by_role("button", name="Clear filters").click()
    expect(papers).to_have_count(3)
    dialog.get_by_role("searchbox", name="Topic, title, DOI or ISBN").click()
    page.keyboard.press("ArrowDown")
    page.keyboard.press("ArrowDown")
    page.keyboard.press("Enter")  # adds the chosen one
    expect(papers.nth(1).locator(".paperHas")).to_be_visible()


def test_the_paper_search_says_what_went_wrong_and_takes_the_newest_words(page):
    _open(page, "src_newest")
    page.locator('.sbRail [data-rail="sources"]').click()
    page.locator("#srcAdd").click()
    dialog, papers, held = page.get_by_role("dialog", name="Add a source"), page.locator(".paperFind .paperCard"), []
    field = dialog.get_by_role("searchbox")
    page.route("**/api/papers/search?q=slow*", lambda route: held.append(route))
    field.fill("slow")
    with page.expect_request("**/api/papers/search?q=slow*"):
        field.press("Enter")
    field.fill("city")
    field.press("Enter")  # does not wait for the first answer
    expect(papers).to_have_count(3)
    wait_until(page, lambda: held)
    held.pop().fulfill(json={"papers": [], "more": False, "total": 0})
    page.route("**/cite", lambda route: route.fulfill(status=502, json={"detail": "Registry is down"}))
    papers.first.locator(".paperText").press("Enter")  # opens it
    expect(papers.first.locator(".paperDetail")).to_be_visible()
    papers.first.locator(".paperText").press("Enter")  # and takes it
    expect(dialog.get_by_role("alert")).to_contain_text("Registry is down")
    expect(papers).to_have_count(3)
