"""Project navigation, cross-file editing and rendered checkpoints."""
import shutil

import pytest
from helpers import doc_project, put_file, register
from playwright.sync_api import expect


def _open(page, name):
    register(page, name)
    source = '#import "lib.typ": badge\n#badge(1)\nPlain badge'
    did = page.request.post("/api/docs/create", data={"title": "Guide", "content": source}).json()["id"]
    pid = doc_project(page.request, did)
    assert put_file(page.request, pid, "lib.typ", "#let badge(n) = [Item #n]").ok
    page.reload()
    page.wait_for_function("window.__booted === true")
    page.locator("#nav .fhd.project b", has_text="Guide").first.click()
    expect(page.locator("#title")).to_have_text("Guide")
    expect(page.locator("#wsTxt")).to_contain_text("Live")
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
    choice = page.locator(".cm-tooltip-autocomplete li", has_text="lib.typ").filter(has_text="badge")
    expect(choice).to_contain_text("(n)")
    choice.click()
    expect(page.locator("#cm .cm-content")).to_contain_text("Plain badge #badge()")


def test_symbol_jump_rename_and_selected_replace(page):
    pid = _open(page, "nav_rename")
    page.locator("#cm .cm-content").click()
    for key in ("Control+Home", "ArrowDown", "ArrowRight", "ArrowRight", "Alt+F12"):
        page.keyboard.press(key)
    expect(page.locator("#cm .cm-content")).to_contain_text("#let badge")
    page.keyboard.press("F2")
    expect(page.locator(".navHit")).to_have_count(3)
    page.locator(".navigator").get_by_placeholder("Replace with").fill("sticker")
    page.locator(".navigator .primary").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("#let sticker")
    _pick(page, "Control+p", "Guide")
    expect(page.locator("#cm .cm-content")).to_contain_text("#sticker(1)")
    expect(page.locator("#cm .cm-content")).to_contain_text("Plain badge")
    _pick(page, "Control+Shift+p", "Find and replace in project")
    page.get_by_placeholder("Find exact text").fill("sticker")
    page.locator(".navigator").get_by_placeholder("Replace with").fill("sample")
    expect(page.locator(".navHit ins")).to_have_count(3)
    page.locator(".navHit input").last.uncheck()
    page.locator(".navigator .primary").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("#sample(1)")
    assert "#let sticker" in page.request.get(f"/api/projects/{pid}/files/lib.typ").text()


def test_pins_citations_and_tablet_orientation(page):
    page.set_viewport_size({"width": 820, "height": 1180})
    pid = _open(page, "nav_cite")
    expect(page.locator("#vsplit")).to_be_visible()
    assert page.locator("#rightCol").bounding_box()["y"] > page.locator("#leftCol").bounding_box()["y"]
    page.set_viewport_size({"width": 1180, "height": 820})
    expect(page.locator("#split")).to_be_visible()
    for selector in ("#wsHead .project", "#wsFiles .doc.cur"):
        row = page.locator(selector)
        row.hover()
        row.locator(".mini[data-side-menu]").click()
        page.get_by_role("menuitem", name="Pin", exact=True).click()
        expect(row.locator(".pinned")).to_be_visible()
    assert put_file(page.request, pid, "refs.bib", "@book{abc, title={Book}}").ok
    assert put_file(page.request, pid, "notes.typ", "See @abc and #cite(<abc>)").ok
    page.reload()
    expect(page.locator("#wsHead .pinned")).to_be_visible()
    expect(page.locator("#wsFiles .pinned")).to_be_visible()
    page.locator('.sbRail [data-rail="home"]').click()
    expect(page.locator('[aria-labelledby="wPins"] .wRow')).to_have_count(2)
    page.locator('[aria-labelledby="wPins"] .wRow').last.click()
    expect(page.locator("#wsTxt")).to_contain_text("Live")
    _pick(page, "Control+Shift+p", "Citations and usages")
    expect(page.locator(".navigator .navRow")).to_have_count(3)
    page.locator(".navigator .navRow", has_text="notes.typ").first.click()
    expect(page.locator("#cm .cm-content")).to_contain_text("See @abc")
    page.keyboard.press("Alt+F12")
    expect(page.locator("#cm .cm-content")).to_contain_text("@book{abc")


def test_tablet_touch_opens_commands_and_resizes_split(browser, base_url):
    with browser.new_context(base_url=base_url, has_touch=True, viewport={"width": 1024, "height": 768}) as ctx:
        page = ctx.new_page()
        _open(page, "nav_tablet")
        page.locator("#menuMore").tap()
        page.locator("#menu button", has_text="Command palette").tap()
        expect(page.locator(".navigator")).to_be_visible()
        page.keyboard.press("Escape")
        split = page.locator("#split").bounding_box()
        assert split["width"] >= 16
        session = ctx.new_cdp_session(page)
        x = split["x"] + split["width"] / 2
        for kind, delta in [("touchStart", 0), ("touchMove", 35), ("touchEnd", 35)]:
            points = [] if kind == "touchEnd" else [{"x": x + delta, "y": split["y"] + 120}]
            session.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": points})
        assert page.locator("#split").bounding_box()["x"] > split["x"] + 15


@pytest.mark.skipif(not shutil.which("typst"), reason="Typst CLI missing")
def test_pdf_checkpoint_comparison(page):
    pid = _open(page, "nav_pdf")
    assert page.request.post(f"/api/projects/{pid}/snapshots", data={"label": "Draft"}).ok
    page.click("#histBtn")
    page.locator("#histPop .srow", has_text="Draft").locator(".histMore").click()
    page.get_by_role("menuitem", name="Compare").click()
    page.locator(".comparePdf").click()
    expect(page.locator(".pdfPanes canvas")).to_have_count(2)
    page.wait_for_function("Array.from(document.querySelectorAll('.pdfPanes canvas')).every(c => c.height > 150)")
    page.locator(".comparePdf").click()
    expect(page.locator(".chgView")).to_be_visible()
