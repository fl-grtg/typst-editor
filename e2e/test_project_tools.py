"""Project navigation, cross-file editing and rendered checkpoints."""
import shutil

import pytest
from helpers import doc_project, hover_click, login, open_project, put_file, register, wait_doc_sync
from playwright.sync_api import expect


def _open(page, name, files=(), prefix=""):
    register(page, name)
    source = prefix + '#import "lib.typ": badge\n#badge(1)\nPlain badge'
    did = page.request.post("/api/docs/create", data={"title": "Guide", "content": source}).json()["id"]
    pid = doc_project(page.request, did)
    assert put_file(page.request, pid, "lib.typ", "#let badge(n) = [Item #n]").ok
    for path in files:
        assert put_file(page.request, pid, path, "Example").ok
    page.reload()
    page.locator("#nav .fhd.project b", has_text="Guide").first.click()
    expect(page.locator("#title")).to_have_text("Guide")
    wait_doc_sync(page)
    return pid


def _pick(page, combo, label):
    page.keyboard.press(combo)
    q = page.locator(".navigator .navHead input")
    q.fill(label)
    q.press("Enter")


def test_import_completion_uses_module_signature(page):
    _open(page, "nav_completion")
    expect(page.locator("#preview .pvPage[data-done]").first).to_be_visible(timeout=60_000)
    page.locator("#cm .cm-content").click()
    page.keyboard.press("Control+End")
    page.keyboard.type(" #bad")
    page.keyboard.press("Control+Space")
    choice = page.locator(".cm-tooltip-autocomplete:not(.cm-tooltip-autocomplete-disabled) li", has_text="lib.typ").filter(has_text="badge")
    expect(choice).to_contain_text("(n)")
    choice.click()  # not while the list still updates: the editor ignores clicks on a stale one
    expect(page.locator("#cm .cm-content")).to_contain_text("Plain badge #badge()")


def test_symbol_hover_links_to_definition_without_moving_caret(page):
    _open(page, "nav_hover")
    expect(page.locator("#preview .pvPage[data-done]").first).to_be_visible(timeout=60_000)
    page.locator("#cm .cm-line").nth(1).get_by_text("badge", exact=True).hover()
    tip = page.locator(".navSymbol")
    expect(tip).to_contain_text("#let badge(n)")
    expect(tip).to_contain_text("lib.typ:1")
    tip.get_by_role("button", name="Go to definition").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("#let badge")


def test_symbol_jump_rename_and_selected_replace(page):
    pid = _open(page, "nav_rename")
    expect(page.locator("#cm .cm-content")).to_contain_text("#badge(1)")
    page.locator("#cm .cm-content").click()
    for key in ("Control+Home", "ArrowDown", "ArrowRight", "ArrowRight", "Alt+F12"):
        page.keyboard.press(key)
    expect(page.locator("#cm .cm-content")).to_contain_text("#let badge")
    page.keyboard.press("F2")
    expect(page.locator(".navHit")).to_have_count(3)
    page.locator(".navigator").get_by_placeholder("New name").fill("sticker")
    expect(page.locator(".navHit mark").first).to_be_visible()
    expect(page.locator(".navHit ins").first).to_have_text("sticker")
    page.locator(".navigator .primary").click()
    expect(page.locator(".projectSearch")).to_have_count(0)
    expect(page.locator("#cm .cm-content")).to_contain_text("#let sticker")
    _pick(page, "Control+p", "Guide")
    expect(page.locator("#cm .cm-content")).to_contain_text("#sticker(1)")
    expect(page.locator("#cm .cm-content")).to_contain_text("Plain badge")
    _pick(page, "Control+Shift+p", "Find and replace in project")
    page.get_by_placeholder("Find exact text").fill("sticker")
    expect(page.locator(".navHit mark")).to_have_count(3)
    expect(page.locator(".navigator .primary")).to_be_hidden()
    page.locator(".navigator").get_by_role("button", name="Replace", exact=True).click()
    page.locator(".navigator").get_by_placeholder("Replace with").fill("sample")
    expect(page.locator(".navHit ins")).to_have_count(3)
    page.locator(".searchGroupHead", has_text="lib.typ").locator("input").uncheck()
    expect(page.locator(".navHit input").last).not_to_be_checked()
    expect(page.locator(".navHit mark").last).to_be_visible()
    expect(page.locator(".navHit ins").last).to_be_hidden()
    page.locator(".navigator .primary").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("#sample(1)")
    assert "#let sticker" in page.request.get(f"/api/projects/{pid}/files/lib.typ").text()


def test_project_search_takes_sidebar_query_without_changing_the_filter(page):
    _open(page, "nav_sidebar")
    sidebar = page.locator("#wsQ")
    sidebar.fill("badge")
    sidebar.press("Control+Shift+f")
    query = page.get_by_placeholder("Find exact text")
    expect(query).to_have_value("badge")
    expect(page.locator(".navHit")).to_have_count(4)
    query.fill("Plain")
    expect(page.locator(".navHit")).to_have_count(1)
    page.keyboard.press("Escape")
    expect(sidebar).to_have_value("badge")
    expect(sidebar).to_be_focused()
    details = page.get_by_role("button", name="Open exact project search")
    sidebar.fill("Plain")
    details.click()
    expect(query).to_have_value("Plain")
    page.locator(".searchToggle").click()
    page.locator(".projectSearch").get_by_placeholder("Replace with").fill("New")
    expect(page.locator(".navHit ins")).to_have_text("New")
    page.keyboard.press("Escape")
    expect(sidebar).to_have_value("Plain")
    expect(details).to_be_focused()


def test_fuzzy_file_and_command_search(page):
    _open(page, "nav_fuzzy", ("parts/methods.typ", "mthds.typ", "parts/metadata.typ"))
    page.keyboard.press("Control+p")
    search = page.locator(".navPicker[open] input")
    rows = page.locator(".navPicker[open] .navRow")
    search.fill("mthds")
    expect(rows.first).to_contain_text("mthds.typ")
    search.fill("parts MTHDS")
    expect(rows).to_have_count(2)  # the last one searches inside the files
    expect(rows.first).to_contain_text("methods.typ")
    search.press("Enter")
    expect(page.locator("#title")).to_contain_text("parts/methods.typ")
    page.keyboard.press("Control+Shift+p")
    expect(search).to_have_value(">")
    page.keyboard.type("fnd rplc prjct")
    expect(rows.first).to_contain_text("Find and replace in project")
    search.press("Enter")
    expect(page.get_by_role("dialog", name="Find and replace in project")).to_be_visible()


def test_palette_pointer_and_folder_pin(page):
    _open(page, "nav_folder", ("parts/a.typ", "parts/zebra.typ"))
    page.keyboard.press("Control+Shift+p")
    palette = page.locator(".navPicker")
    palette.locator(".navRow").nth(1).hover()
    expect(palette.locator(".selected")).to_have_count(1)
    palette.locator(".navHead button").hover()
    expect(palette.locator(".selected")).to_have_count(0)
    page.keyboard.press("ArrowDown")
    expect(palette.locator(".navRow").first).to_have_class("navRow selected")
    page.keyboard.press("Escape")
    files = page.locator("#wsFiles .doc")
    second = files.filter(has_text="zebra.typ")
    hover_click(second, second.locator(".pinBtn"))
    expect(page.locator("#wsFiles .folder + .doc")).to_contain_text("zebra.typ")
    page.locator("#wsFiles .folder b").click()
    expect(second).to_have_count(0)


def test_file_pins_sync_between_devices(page, browser, base_url):
    pid = _open(page, "nav_sync")
    key = f"file:{pid}:lib.typ"
    missing = f"file:{pid}:later.typ"
    page.evaluate("ids => localStorage.setItem('typst_pins:nav_sync', JSON.stringify(ids))", [key, missing])
    page.reload()
    row = page.locator(f'#wsFiles [data-pin-id="{key}"]')
    expect(row.locator(".pinned")).to_be_visible()
    assert page.evaluate("JSON.parse(localStorage.getItem('typst_pins:nav_sync'))") == [missing]
    assert put_file(page.request, pid, "later.typ", "Restored").ok
    expect(page.locator(f'#wsFiles [data-pin-id="{missing}"] .pinned')).to_be_visible()
    assert page.evaluate("localStorage.getItem('typst_pins:nav_sync')") is None
    with browser.new_context(base_url=base_url, locale="en-US") as device:
        other = device.new_page()
        login(other, "nav_sync")
        open_project(other, "Guide")
        remote = other.locator(f'#wsFiles [data-pin-id="{key}"]')
        expect(remote.locator(".pinned")).to_be_visible()
        hover_click(remote, remote.locator(".pinBtn"))
        expect(row.locator(".pinBtn")).to_have_attribute("aria-pressed", "false")
        page.evaluate("id => localStorage.setItem('typst_pins:nav_sync', JSON.stringify([id]))", key)
        page.reload()
        expect(row.locator(".pinBtn")).to_have_attribute("aria-pressed", "false")
        assert page.evaluate("localStorage.getItem('typst_pins:nav_sync')") is None
        hover_click(row, row.locator(".pinBtn"))
        expect(remote.locator(".pinned")).to_be_visible()


def test_pins_citations_and_tablet_orientation(page):
    page.set_viewport_size({"width": 820, "height": 1180})
    pid = _open(page, "nav_cite")
    expect(page.locator("#vsplit")).to_be_visible()
    assert page.locator("#rightCol").bounding_box()["y"] > page.locator("#leftCol").bounding_box()["y"]
    page.set_viewport_size({"width": 1180, "height": 820})
    expect(page.locator("#split")).to_be_visible()
    assert put_file(page.request, pid, "parts/example.typ", "Example").ok
    for selector in ("#wsHead .project", "#wsFiles .doc.cur", "#wsFiles .folder"):
        row = page.locator(selector)
        row.hover()
        row.get_by_role("button", name="Pin", exact=True).click()
        expect(row.locator(".pinned")).to_be_visible()
    assert put_file(page.request, pid, "refs.bib", "@book{abc, title={Book}}").ok
    assert put_file(page.request, pid, "notes.typ", "See @abc and #cite(<abc>)").ok
    page.reload()
    expect(page.locator("#wsHead .pinned")).to_be_visible()
    expect(page.locator("#wsFiles .pinned")).to_have_count(2)
    page.locator('.sbRail [data-rail="home"]').click()
    expect(page.locator("#welcome").get_by_role("button", name="Pinned", exact=True)).to_have_count(0)
    expect(page.locator("#welcome .wDocTile").first.locator(".wPin")).to_be_visible()
    page.locator("#welcome .wDocTile").first.click()
    expect(page.locator("#wsTxt")).to_contain_text("Live")
    _pick(page, "Control+Shift+p", "Citations and usages")
    expect(page.locator(".navigator .navRow")).to_have_count(2)
    expect(page.locator(".navigator .navRow", has_text="refs.bib")).to_have_count(0)
    page.locator(".navigator .navRow", has_text="notes.typ").first.click()
    expect(page.locator("#cm .cm-content")).to_contain_text("See @abc")
    page.keyboard.press("Alt+F12")
    expect(page.locator(".bibEditor")).to_be_visible()
    expect(page.locator(".bibEditor .bibEntry.on")).to_contain_text("abc")
    page.locator('.sbRail [data-rail="home"]').click()
    page.locator('#welcome .wCover[data-template="slides"]').click()
    expect(page.locator("#modal")).to_be_visible()
    expect(page.locator("#mInp")).to_be_focused()
    page.locator("#mInp").press("Enter")
    expect(page.locator("#modal")).to_be_hidden()
    expect(page.locator("#cm .cm-content")).to_contain_text("Slide 1")
    expect(page.locator("#modal")).to_be_hidden()


def test_tablet_touch_opens_commands_and_resizes_split(browser, base_url):
    with browser.new_context(base_url=base_url, locale="en-US", has_touch=True, viewport={"width": 1024, "height": 768}) as ctx:
        page = ctx.new_page()
        pid = _open(page, "nav_tablet")
        page.locator("#railAv").tap()
        expect(page.locator("#menu")).to_be_visible()
        page.locator("#railAv").tap()
        expect(page.locator("#menu")).to_be_hidden()
        assert page.request.post(f"/api/projects/{pid}/snapshots", data={"label": "Tablet"}).ok
        page.locator("#histBtn").tap()
        page.get_by_role("button", name="Version details: Tablet").tap()
        expect(page.locator(".verCard")).to_contain_text("Tablet")
        page.keyboard.press("Escape")
        page.locator("#menuMore").tap()
        page.locator("#menu button", has_text="Quick search").tap()
        expect(page.locator(".navigator")).to_be_visible()
        page.evaluate("""() => {
          Object.defineProperty(visualViewport, 'height', {value: 320, configurable: true})
          visualViewport.dispatchEvent(new Event('resize'))
        }""")
        box = page.locator(".navigator").bounding_box()
        assert box["y"] + box["height"] <= 320
        assert page.locator("#app").bounding_box()["height"] <= 320
        page.evaluate("delete visualViewport.height; visualViewport.dispatchEvent(new Event('resize'))")
        page.keyboard.press("Escape")
        split = page.locator("#split").bounding_box()
        assert split["width"] >= 16
        session = ctx.new_cdp_session(page)
        x = split["x"] + split["width"] / 2
        for kind, delta in [("touchStart", 0), ("touchMove", 35), ("touchEnd", 35)]:
            points = [] if kind == "touchEnd" else [{"x": x + delta, "y": split["y"] + 120}]
            session.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": points})
        assert page.locator("#split").bounding_box()["x"] > split["x"] + 15
        page.evaluate("window.previewZoom.set(100)")
        page.locator("#preview").dispatch_event("wheel", {"ctrlKey": True, "deltaY": -20})
        assert page.evaluate("window.previewZoom.get()") > 100


def test_large_fallback_page_keeps_css_width_when_raster_is_capped(page):
    page.add_init_script("""window.Worker = class extends Worker {
      constructor(url, opts) {
        if (String(url).startsWith('blob:') && opts?.type === 'module') throw Error('No compiler worker')
        super(url, opts)
      }
    }""")
    _open(page, "large_fallback", prefix="#set page(width: 2400pt, height: 1600pt)\n")
    canvas = page.locator("#preview > canvas").first
    expect(canvas).to_be_visible(timeout=60000)
    page.evaluate("window.previewZoom.set(50)")
    assert canvas.evaluate("c => c.width * c.height <= 12000000")
    assert abs(canvas.bounding_box()["width"] - 1200) < 2


@pytest.mark.skipif(not shutil.which("typst"), reason="Typst CLI missing")
def test_pdf_checkpoint_comparison(page):
    pid = _open(page, "nav_pdf", prefix='#set page(width: 24cm, height: 10cm, margin: 1cm)\n')
    url = f"/api/projects/{pid}/snapshots"
    draft = page.request.post(url, data={"label": "Draft"}).json()["id"]
    version = page.request.get(f"/api/projects/{pid}/files/lib.typ").headers["x-file-version"]
    assert put_file(page.request, pid, "lib.typ", "#let badge(n) = [First #pagebreak() Second #pagebreak() Third]", version).ok
    longer = page.request.post(url, data={"label": "Extended"}).json()["id"]
    page.click("#histBtn")
    page.locator("#histPop .srow", has_text="Draft").locator(".histMore").click()
    page.get_by_role("menuitem", name="Compare").click()
    page.locator(".chgModes button", has_text="PDF").click()
    expect(page.locator(".chgAgainst")).to_have_text("Current version")
    pairs = page.locator(".pdfPanes .pdfPair")
    expect(pairs).to_have_count(3)
    expect(pairs.first.locator("canvas[data-rendered]")).to_have_count(2)
    page.locator(".pdfPanes").evaluate("el => el.scrollTop = el.scrollHeight")
    expect(pairs.last.locator("section").first).to_have_text("Page not present")
    expect(pairs.last.locator("canvas[data-rendered]")).to_be_in_viewport()
    expect(page.locator(".pdfPager")).to_contain_text("Page 3 of 3")
    page.locator(".chgSince").click()
    page.locator("#menu button", has_text="Extended").click()
    expect(page.locator(".chgSince")).to_have_attribute("value", longer)
    page.locator(".chgAgainst").click()
    page.locator("#menu button", has_text="Draft").click()
    expect(page.locator(".chgAgainst")).to_have_attribute("value", draft)
    expect(pairs.last.locator("section").last).to_have_text("Page not present")
    next_page = page.locator(".pdfPager").get_by_role("button", name="Next page")
    expect(pairs.nth(1).locator("canvas[data-rendered]")).to_be_visible()
    next_page.click()
    expect(page.locator(".pdfPager")).to_contain_text("Page 2 of 3")
    expect(next_page).to_be_enabled()
    next_page.click()
    expect(pairs.last.locator("section").first.locator("canvas[data-rendered]")).to_be_in_viewport()
    expect(page.locator(".pdfPager button").last).to_be_disabled()
    page.locator(".chgModes button", has_text="Source").click()
    expect(page.locator(".chgView")).to_be_visible()
    expect(page.locator(".pdfCompare")).to_be_hidden()
    page.keyboard.press("Escape")
    expect(page.locator(".pdfCompare")).to_have_count(0)
