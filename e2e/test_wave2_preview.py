"""Wave 2A preview: zoom modes, error click-to-jump, incremental compiles.

test_9 (A3+A5): zoom +/-/width/page controls work, then a Typst error
    shows the badge, the list jumps to the exact line on click, and the
    last good preview stays visible behind the error.
test_11 (A1): an uploaded image survives incremental compiles (worker
    keeps its shadow files, only main.typ is re-added).
"""
import re

from helpers import create_doc, register, type_source
from playwright.sync_api import expect

PREVIEW_TIMEOUT = 60_000

# minimal 1x1 PNG (no Pillow needed)
DOT_PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf"
    b"\xc0\x00\x00\x03\x01\x01\x00\xc9\xfe\x92\xef\x00\x00\x00\x00IEND"
    b"\xaeB`\x82"
)


def test_9_zoom_modes_and_error_click_jumps_to_line(page):
    register(page, "e2e_ivan")
    create_doc(page, "Preview2A doc")
    type_source(page, "= Hello\n\nSome text here")
    expect(page.locator("#preview .pvPage[data-done] canvas").first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#fitPageBtn")).to_have_class(re.compile(r"\bon\b"))  # fresh browser: whole page, never clipped
    start = int(page.locator("#zoomV").inner_text().rstrip("%"))
    page.click("#zPlus")
    expect(page.locator("#zoomV")).to_have_text(f"{start + 10}%")
    expect(page.locator("#fitPageBtn")).not_to_have_class(re.compile(r"\bon\b"))
    page.click("#zMinus")
    expect(page.locator("#zoomV")).to_have_text(f"{start}%")
    page.click("#fitBtn")  # width mode
    expect(page.locator("#fitBtn")).to_have_class(re.compile(r"\bon\b"))
    expect(page.locator("#zoomV")).to_have_text(re.compile(r"^\d+%$"))
    page.click("#fitPageBtn")  # page mode
    expect(page.locator("#fitPageBtn")).to_have_class(re.compile(r"\bon\b"))
    expect(page.locator("#zoomV")).to_have_text(re.compile(r"^\d+%$"))
    page.click("#zPlus")  # explicit % leaves fit modes
    expect(page.locator("#fitPageBtn")).not_to_have_class(re.compile(r"\bon\b"))
    expect(page.locator("#fitBtn")).not_to_have_class(re.compile(r"\bon\b"))
    # error with a real line: click in the list must jump the cursor there
    type_source(page, "= Hello\n\nSome text here\n\n#nosuchfn-xyz()")
    expect(page.locator("#eBadge")).to_be_visible()
    expect(page.locator("#preview .pvPage[data-done]").first).to_be_visible()  # last good preview stays
    page.click("#eBadge")
    expect(page.locator("#pop.errs")).to_be_visible()
    page.locator("#pop.errs button.er").first.click()
    page.keyboard.type("X")  # lands at the jump position: error line gets the mark
    rows = page.locator("#cm .cm-content").inner_text().splitlines()
    err_rows = [r for r in rows if "nosuchfn" in r]
    assert err_rows and all("X" in r for r in err_rows), f"jump missed the error line: {rows!r}"


def test_11_image_survives_incremental_compile(page, tmp_path):
    png = tmp_path / "t11.png"
    png.write_bytes(DOT_PNG)
    register(page, "e2e_karl")
    create_doc(page, "Image doc")
    with page.expect_response(lambda r: r.request.method == "PUT" and r.url.endswith("/t11.png")) as upload:
        page.set_input_files("#imgPick", str(png))
    assert upload.value.ok
    type_source(page, '= Pic\n\n#image("t11.png", width: 80%)')
    page.wait_for_function("window.__pvIdle() && window.__pvText().includes('Pic')", timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#preview .pvPage[data-done]").first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#eBadge")).to_be_hidden()  # image resolved on the full remap
    old = page.locator("#preview .pvPage").first.element_handle()
    page.click("#cm .cm-content")  # one more char: same file sig, worker must keep the shadow
    page.keyboard.press("ControlOrMeta+End")
    page.keyboard.type("!")
    page.wait_for_function("(el) => !el.isConnected", arg=old, timeout=PREVIEW_TIMEOUT)  # swap = second compile landed
    page.wait_for_function("window.__pvIdle()", timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#eBadge")).to_be_hidden()  # wiped shadow would say "file not found" here


def test_12_hidpi_zoom_rerasterizes_canvas(browser, base_url):
    ctx = browser.new_context(base_url=base_url, device_scale_factor=2, locale="en-US")
    ctx.set_default_timeout(30_000)
    try:
        page = ctx.new_page()
        register(page, "e2e_hidpi")
        create_doc(page, "HiDPI doc")
        type_source(page, '#set page(paper: "a5")\n= Crisp\n\nRetina check.')
        expect(page.locator("#preview .pvPage[data-done] canvas").first).to_be_visible(timeout=PREVIEW_TIMEOUT)
        for zoom in (100, 200, 100):
            page.evaluate("(z) => window.previewZoom.set(z)", zoom)
            page.wait_for_function(
                """() => {
                    const c = document.querySelector('#preview .pvPage[data-done] canvas')
                    if (!c) return false
                    const want = Math.round(c.getBoundingClientRect().width * window.devicePixelRatio)
                    return Math.abs(c.width - want) <= 4
                }""",
                timeout=PREVIEW_TIMEOUT,
            )
    finally:
        ctx.close()
