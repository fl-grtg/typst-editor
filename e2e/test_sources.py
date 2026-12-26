"""Sources: the project's entries and the paper search in the sidebar, papers as tabs, highlights and quotes."""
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
    wait_doc_sync,
    wait_until,
)
from playwright.sync_api import expect

TEXT = '= City water\n\nRain gardens help.\n\n#bibliography("refs.bib")\n'
BIB = "@article{hill2019,\n  title = {Green {Roofs} at Work},\n  author = {Hill, Ann and Moor, Bo},\n  date = {2019},\n}\n"
PDF = (Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "sources" / "paper.pdf").read_bytes()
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


def _attach(page, project, key="hill2019"):
    response = page.request.put(f"/api/projects/{project}/source-pdfs?key={key}", data=PDF)
    assert response.ok, response.text()
    return response.json()["id"]


def _select(page, number, start, end):
    ready = page.locator(f'.srcPage[data-page="{number}"][data-ready]')
    ready.scroll_into_view_if_needed()
    expect(ready.locator(".textLayer")).to_contain_text(start)
    page.evaluate(SELECT, [number, start, end])
    expect(page.locator(".srcMarkBar")).to_be_visible()


def test_highlight_note_and_quote_from_the_paper(page):
    _, project = _open(page, "src_paper")
    _attach(page, project)
    line = page.locator("#cm .cm-line", has_text="Rain gardens help.")
    line.click()
    page.keyboard.press("End")
    page.locator('.sbRail [data-rail="sources"]').click()
    page.locator(".srcRow", has_text="PDF").click()
    expect(page.locator("#tabs .tabw.on")).to_contain_text("hill2019.pdf")
    expect(page.locator("#preview")).to_be_visible()

    _select(page, 1, "A planted roof", "the plants give")
    page.get_by_role("button", name="Green", exact=True).click()
    page.get_by_role("button", name="Highlights and notes").click()
    card = page.locator(".srcCard")
    expect(card).to_contain_text("slows the water down: the soil takes")  # lines joined with a space
    expect(page.locator(".srcMark.green i").first).to_be_visible()
    _select(page, 1, "Each roof", "outlet")
    page.locator(".srcMarkBar").get_by_role("button", name="Note").click()
    page.locator(".srcCard textarea").fill("Ask about the gauge <b>")
    page.keyboard.press("Control+Enter")
    expect(page.locator(".srcCardNote")).to_have_text("Ask about the gauge <b>")
    expect(page.locator(".srcRow", has_text="PDF")).to_contain_text("2 highlights")

    page.locator('.srcPage[data-page="2"]').scroll_into_view_if_needed()
    _select(page, 2, "On average", "summer rain")
    page.get_by_role("button", name="Quote in text").click()
    expect(page.locator("#tabs .tabw.on")).to_contain_text("hill2019.pdf")  # reading goes on
    page.get_by_role("button", name="Go there").click()
    expect(line).to_have_text('Rain gardens help. "On average, the planted roofs held back 58 percent of the summer rain" @hill2019[p. 2]')

    page.locator("#tabs .tab", has_text="hill2019.pdf").click()
    page.get_by_role("button", name="Zoom in", exact=True).first.click()
    expect(page.locator(".srcMark.green i").first).to_be_visible()  # drawn again at the new size
    page.reload()
    wait_doc_sync(page)
    page.locator("#tabs .tab", has_text="hill2019.pdf").click()
    expect(card).to_have_count(2)


def _open_paper(page):
    page.locator('.sbRail [data-rail="sources"]').click()
    page.locator(".srcRow", has_text="PDF").click()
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
    page.get_by_role("button", name="Quote in text").click()
    page.get_by_role("button", name="Go there").click()
    line = text.locator(".cm-line", has_text="Rain falls")
    expect(line).to_have_text('Rain falls on the city. "Each roof carries a gauge at the outlet" @hill2019[p. 1]')
    page.get_by_role("button", name="Undo", exact=True).click()
    expect(line).to_have_text("Rain falls on the city.")
    expect(text).to_contain_text("A line from a co-author.")

    page.locator("#tabs .tab", has_text="hill2019.pdf").click()
    delete = f"/api/projects/{project}/files/ch.typ?version="  # the undo may still be on its way into the file
    wait_until(page, lambda: page.request.delete(delete + _version(page, project, "ch.typ")).ok, "chapter deleted")
    _select(page, 1, "Each roof", "outlet")
    page.get_by_role("button", name="Quote in text").click()  # the chapter is gone: the document takes it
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
    page.get_by_role("button", name="Quote in text").click()
    page.get_by_role("button", name="Go there").click()
    text = page.locator("#cm .cm-content")
    expect(text).to_contain_text('at the outlet" @new1[p. 1]')
    expect(text).to_contain_text('#bibliography("lit.bib")')


def test_replace_keeps_the_highlights_of_a_renamed_entry(page):
    _, project = _open(page, "src_replace")
    _write(page, project, "refs.bib", _bib("new1"))
    source = page.request.put(f"/api/projects/{project}/source-pdfs?key=old1&doi=10.1/rain", data=PDF).json()["id"]
    page.locator('.sbRail [data-rail="sources"]').click()
    page.locator(".srcRow", has_text="PDF").locator(".srcMore").click()
    with page.expect_file_chooser() as chooser:
        page.get_by_role("menuitem", name="Replace PDF").click()
    with page.expect_response(lambda r: r.request.method == "PUT" and "source-pdfs" in r.url) as stored:
        chooser.value.set_files({"name": "new.pdf", "mimeType": "application/pdf", "buffer": PDF})
    assert (stored.value.json()["id"], stored.value.json()["key"]) == (source, "new1")
    expect(page.locator(".srcRow", has_text="PDF")).to_have_count(1)
    expect(page.locator("#tabs .tabw.on")).to_contain_text("new1.pdf")


def test_highlights_are_private_until_shared(page, browser, base_url):
    _, project = _open(page, "src_owner")
    paper = _attach(page, project)
    with browser.new_context(base_url=base_url, locale="en-US") as context:
        guest = context.new_page()
        register_api(guest, "src_reviewer")
        assert page.request.post(f"/api/projects/{project}/members", data={"username": "src_reviewer", "role": "reviewer"}).ok
        page.locator('.sbRail [data-rail="sources"]').click()
        page.locator(".srcRow", has_text="PDF").click()
        _select(page, 1, "Each roof", "outlet")
        page.get_by_role("button", name="Yellow").click()
        page.get_by_role("button", name="Highlights and notes").click()
        share = page.get_by_role("switch", name="Share with project")
        expect(share).not_to_be_checked()
        marks = f"/api/projects/{project}/source-pdfs/{paper}/marks"
        assert guest.request.get(marks).json()["marks"] == []
        with page.expect_response(lambda r: r.request.method == "PATCH" and r.ok):
            share.check()
        guest.goto("/")
        open_project(guest, "Paper")
        wait_doc_sync(guest)
        guest.locator('.sbRail [data-rail="sources"]').click()
        guest.locator(".srcRow", has_text="PDF").click()
        guest.get_by_role("button", name="Highlights and notes").click()
        expect(guest.locator(".srcCard")).to_contain_text("src_owner")
        expect(guest.get_by_role("switch", name="Share with project")).to_have_count(0)
        _select(guest, 1, "We compared", "outflow")
        expect(guest.get_by_role("button", name="Quote in text")).to_be_hidden()  # a reviewer does not write the text


def test_ctrl_click_on_a_citation_opens_the_quoted_page(page):
    _, project = _open(page, "src_click", TEXT.replace("help.", "help @hill2019[p. 3]."))
    _attach(page, project)
    page.locator("#cm .cm-line span", has_text="hill2019").first.click(modifiers=["Control"])
    expect(page.locator("#tabs .tabw.on")).to_contain_text("hill2019.pdf")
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
    page.locator(".paperCard", has_text="Rain gardens").get_by_role("button", name="Add and cite").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("Rain gardens help. @example2021")
    assert "@article{example2021," in file_text(page.request, project, "refs.bib")
    page.locator('.sbRail [data-rail="sources"]').click()
    page.locator("#srcSide").get_by_role("tab", name="Find").click()
    page.keyboard.type("rain city")
    page.keyboard.press("Enter")
    page.locator(".paperCard", has_text="Rain gardens").get_by_role("button", name="Get PDF").click()
    expect(page.locator("#tabs .tabw.on")).to_contain_text("example2021.pdf")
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
    page.locator("#srcSide .srcPane:visible").evaluate(drop, list(PDF))
    page.get_by_role("button", name="@roofs").click()
    expect(page.locator("#tabs .tabw.on")).to_contain_text("roofs.pdf")
    page.locator(".srcRow", has_text="Hill & Moor").evaluate(drop, list(PDF))
    expect(page.locator("#tabs .tabw.on")).to_contain_text("hill2019.pdf")
    expect(page.locator(".srcRow", has_text="PDF")).to_have_count(2)


def test_phone_quotes_and_returns_to_the_text(page, browser, base_url):
    with browser.new_context(base_url=base_url, locale="en-US", is_mobile=True, has_touch=True, viewport={"width": 390, "height": 844}) as context:
        phone = context.new_page()
        _, project = _open(phone, "src_phone")
        _attach(phone, project)
        phone.tap("#menuMore")
        phone.get_by_role("menuitem", name="Sources").tap()
        phone.locator(".srcRow", has_text="PDF").tap()
        expect(phone.locator("#sourceFile")).to_be_visible()
        box = phone.locator("#sourceFile").bounding_box()
        assert box["width"] == 390
        expect(phone.locator("#srcSide")).to_be_hidden()
        _select(phone, 1, "Each roof", "outlet")
        phone.get_by_role("button", name="Quote in text").tap()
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
    expect(page.locator(".srcMarkBar")).to_be_visible()
    page.get_by_role("button", name="Quote in text").click()
    expect(page.locator("#toast")).to_contain_text("Check the page number")
    page.get_by_role("button", name="Go there").click()
    text = page.locator("#cm .cm-content")
    expect(text).to_contain_text("Rain on day one of the walk Rain on day two of the walk")
    expect(text).to_contain_text("Rain on day seven of the walk Rain")
    page.keyboard.type("41–48")
    expect(text).to_contain_text("@hill2019[pp. 41–48]")

    page.locator("#tabs .tab", has_text="hill2019.pdf").click()  # the cursor stays in the page number
    _select(page, 2, "Rain", "two")
    page.get_by_role("button", name="Quote in text").click()
    page.get_by_role("button", name="Go there").last.click()
    expect(text).to_contain_text('@hill2019[pp. 41–48] "Rain on day two" @hill2019[p. 2]')


def test_an_old_highlight_is_cited_where_its_text_is_now(page, browser):
    _, project = _open(page, "src_moved")
    url = f"/api/projects/{project}/source-pdfs"
    source = page.request.put(f"{url}?key=hill2019", data=_plain(browser, "one", "two")).json()["id"]
    _open_paper(page)
    _select(page, 1, "Rain", "one")
    page.get_by_role("button", name="Green", exact=True).click()
    expect(page.locator(".srcMark i").first).to_be_visible()
    text, card = page.locator("#cm .cm-content"), page.locator(".srcCard")
    for words, cited in ((("cover", "zero", "one"), '"Rain on day one" @hill2019[p. 3]'), (("cover", "zero"), '"Rain on day one" @hill2019')):
        assert page.request.put(f"{url}?key=hill2019&source_id={source}", data=_plain(browser, *words)).ok
        page.reload()
        wait_doc_sync(page)
        _open_paper(page)
        expect(card).to_be_visible()
        card.get_by_role("button", name="Highlight actions").click()
        page.get_by_role("menuitem", name="Quote in text").click()
        if words[-1] == "zero":
            expect(page.locator("#toast")).to_contain_text("Quote added without a page")
        page.get_by_role("button", name="Go there").click()
        expect(text).to_contain_text(cited)
    assert text.inner_text().count("[p. ") == 1


def test_go_there_does_nothing_in_another_document(page):
    _, project = _open(page, "src_left")
    _attach(page, project)
    assert page.request.post("/api/docs/create", data={"title": "Other", "content": "= Other", "project_id": project}).ok
    _open_paper(page)
    page.locator('.sbRail [data-rail="ws"]').click()
    _select(page, 1, "Each roof", "outlet")
    page.get_by_role("button", name="Quote in text").click()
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
    expect(page.locator(".srcRow", has_text="Green Roofs")).to_contain_text("PDF")
    other = page.locator(".srcRow", has_text="Snow Loads")
    expect(other).not_to_contain_text("PDF")
    other.locator(".srcMore").click()
    expect(page.get_by_role("menuitem", name="Get free PDF")).to_be_disabled()
    expect(page.get_by_role("menuitem", name="Upload PDF")).to_be_disabled()


def test_the_paper_fits_at_a_large_interface_size(page):
    page.add_init_script("localStorage.setItem('typst_ui', '150')")
    _, project = _open(page, "src_large")
    _attach(page, project)
    _open_paper(page)
    _select(page, 1, "Each roof", "outlet")
    pane, bar = page.locator("#sourceFile").bounding_box(), page.locator(".srcMarkBar").bounding_box()
    assert pane["x"] <= bar["x"] and bar["x"] + bar["width"] <= pane["x"] + pane["width"]
    assert page.locator(".srcPages").evaluate("e => e.scrollWidth <= e.clientWidth")
