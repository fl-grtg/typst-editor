"""The offer at a pasted DOI, and links pasted over text (what counts as an identifier: tests/js/paste-cite.test.cjs)."""
from playwright.sync_api import expect

from e2e.helpers import doc_project, file_text, put_file, register, wait_doc_sync, wait_until

BIB = "@article{old2019,\n  title = {Old Things},\n  doi = {10.1000/old},\n}\n"
ENTRY = "@article{doe2020,\n  title = {On Things},\n  doi = {10.1000/new},\n}\n"


def _open(page, name, text):
    register(page, name)
    doc = page.request.post("/api/docs/create", data={"title": "Paper", "content": text}).json()["id"]
    project = doc_project(page.request, doc)
    assert put_file(page.request, project, "refs.bib", BIB).ok
    calls = []

    def cite(route):  # the server's part without the network: append the entry and name its key
        calls.append(route.request.post_data_json)
        if "gone" in calls[-1]["q"]:
            return route.fulfill(status=404, json={"detail": {"code": "not_found", "message": "No entry"}})
        put_file(page.request, project, "refs.bib", BIB + "\n" + ENTRY, version=_version(page, project))
        route.fulfill(json={"key": "doe2020", "bib_path": "refs.bib", "added": True})

    page.route("**/api/projects/*/cite", cite)
    page.route("**/api/cite/lookup?*", lambda route: calls.append("lookup") or route.abort())
    page.reload()
    page.locator(".wDocTile", has_text="Paper").click()
    wait_doc_sync(page)
    page.locator("#cm .cm-content").click()
    page.keyboard.press("ControlOrMeta+Home")
    return project, calls


def _version(page, project):
    return next(f["version"] for f in page.request.get(f"/api/projects/{project}/files").json()["files"] if f["path"] == "refs.bib")


def _paste(page, text):
    page.locator("#cm .cm-content").evaluate("""(node, text) => {
        const clipboardData = new DataTransfer()
        clipboardData.setData('text/plain', text)
        node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    }""", text)


def _go(page, line):  # by keyboard: the tooltip of a compile error can lie over the lines
    page.keyboard.press("ControlOrMeta+Home")
    for _ in range(line):
        page.keyboard.press("ArrowDown")
    page.keyboard.press("End")


def _first(page, text):
    expect(page.locator("#cm .cm-line").first).to_have_text(text)


def test_pasted_doi_becomes_a_citation_when_accepted(page):
    project, calls = _open(page, "paste_doi", 'See \n\n#bibliography("refs.bib")\n')
    offer = page.locator(".citeOffer")
    page.keyboard.press("End")
    _paste(page, "https://doi.org/10.1000/new")
    _first(page, "See https://doi.org/10.1000/new")
    expect(offer).to_contain_text("Insert as citation")
    page.keyboard.press("Escape")
    expect(offer).to_have_count(0)
    page.keyboard.press("ControlOrMeta+Z")
    _first(page, "See ")

    _paste(page, "10.1000/new")
    expect(offer).to_be_visible()
    page.keyboard.press("Space")  # typing on: the text stays
    expect(offer).to_have_count(0)
    _first(page, "See 10.1000/new ")
    assert calls == []
    page.keyboard.press("ControlOrMeta+Z")
    _first(page, "See 10.1000/new")
    page.keyboard.press("ControlOrMeta+Z")
    _first(page, "See ")

    _paste(page, "10.1000/new")
    page.keyboard.press("Enter")
    _first(page, "See @doe2020")
    expect(offer).to_have_count(0)
    expect(page.locator("#cm .cm-content")).to_be_focused()
    assert calls == [{"q": "10.1000/new", "bib_path": "refs.bib"}]
    assert file_text(page.request, project, "refs.bib").endswith(ENTRY)
    page.keyboard.type(".")
    _first(page, "See @doe2020.")
    page.keyboard.press("ControlOrMeta+Z")
    page.keyboard.press("ControlOrMeta+Z")  # one step for the citation
    _first(page, "See 10.1000/new")

    page.keyboard.press("ControlOrMeta+A")
    page.keyboard.press("Delete")
    _paste(page, "https://doi.org/10.1000/OLD")  # already in the project: cited without a lookup, and listed again
    offer.click()
    _first(page, "@old2019")
    expect(page.locator("#cm .cm-content")).to_contain_text('#bibliography("refs.bib")')
    assert len(calls) == 1


def test_failed_lookup_leaves_the_text_and_code_gets_no_offer(page):
    _, calls = _open(page, "paste_gone", '\n\n#let x = \n\n`raw`\n\n// note \n\nhere\n')
    offer = page.locator(".citeOffer")
    _paste(page, "10.1000/gone")
    offer.click()
    expect(page.locator("#toast")).to_contain_text("Nothing found")
    expect(offer).to_have_count(0)
    _first(page, "10.1000/gone")
    for line, text in ((2, "#let x = 10.1000/new"), (6, "// note 10.1000/new")):
        _go(page, line)
        _paste(page, "10.1000/new")
        expect(page.locator("#cm .cm-line").nth(line)).to_have_text(text)
        expect(offer).to_have_count(0)
        page.keyboard.press("ControlOrMeta+Z")  # no compile error for the next line

    _go(page, 8)
    page.keyboard.press("Shift+Home")
    _paste(page, "https://example.org/a?b=1")
    expect(page.locator("#cm .cm-line").nth(8)).to_have_text('#link("https://example.org/a?b=1")[here]')
    page.keyboard.press("ControlOrMeta+Z")
    expect(page.locator("#cm .cm-line").nth(8)).to_have_text("https://example.org/a?b=1")
    page.keyboard.press("ControlOrMeta+Z")
    expect(page.locator("#cm .cm-line").nth(8)).to_have_text("here")
    wait_until(page, lambda: len(calls) == 1, "only the accepted lookup")
