"""Preview downloads must use the clicked picture, not the whole page or a guessed file."""
from io import BytesIO

import pytest
from helpers import create_doc, open_project, put_file, put_source, register, register_api, still
from PIL import Image
from playwright.sync_api import expect

from e2e.test_preview_selection import _drag, _point

SOURCE = '''#set page(width: 400pt, height: 400pt, margin: 40pt)
#let picture = image
#place(top + left, image("art/first.png", width: 160pt))
#let unused = image("art/first.png")
#place(top + left, dy: 120pt, picture("art/second.png", width: 160pt))
#place(top + left, dy: 240pt, link("https://example.org", image("art/first.png", width: 160pt)))
'''


def _png(color):
    buf = BytesIO()
    Image.new("RGB", (330, 165), color).save(buf, format="PNG")
    return buf.getvalue()


@pytest.mark.parametrize("worker", [True, False])
def test_textless_click_uses_pdf_coordinates(page, worker):
    if not worker:
        page.add_init_script("""window.Worker = class extends Worker {
      constructor(url, opts) {
        if (String(url).startsWith('blob:') && opts?.type === 'module') throw Error('No compiler worker')
        super(url, opts)
      }
    }""")
    register_api(page, f"pv_fallback_sync_{int(worker)}")
    src = '''#set page(width: 400pt, height: 600pt, margin: 0pt)
#place(top+left, dx: 70pt, dy: 300pt, image("red.png", width: 100pt))
#place(top+left, dx: 70pt, dy: 400pt, image("blue.png", width: 100pt))'''
    doc = page.request.post("/api/docs/create", data={"title": "Fallback", "content": src}).json()["id"]
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    assert put_file(page.request, project, "red.png", _png((200, 30, 10))).ok
    assert put_file(page.request, project, "blue.png", _png((10, 30, 200))).ok
    page.goto("/")
    open_project(page, "Fallback")
    canvas = page.locator(".pvPage[data-done] canvas").first
    expect(canvas).to_be_visible(timeout=60_000)
    page.evaluate("window.previewZoom.set(100)")
    still(page, n=1)
    expect(canvas).to_have_attribute("data-s", "1.5")
    for y, line in ((425, 3), (325, 2)):
        canvas.click(position={"x": 120, "y": y})
        expect(page.locator("#pos")).to_contain_text(f"Line {line},")
    page.locator("#preview").press("Shift+F10")
    with page.expect_download() as download:
        page.get_by_role("menuitem", name="Download image 2 on page 1").press("Enter")
    assert download.value.suggested_filename == "blue.png"


def test_preview_background_keeps_text_actions_and_stale_download_uses_crop(page):
    register_api(page, "pv_background")
    source = '''#set page(width: 400pt, height: 200pt, margin: 40pt, background: image("bg.png", width: 100%))
Printed sentence.'''
    doc = page.request.post("/api/docs/create", data={"title": "Paper", "content": source}).json()["id"]
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    for name in ("bg.png", "copy.png"):
        assert put_file(page.request, project, name, _png((240, 240, 200))).ok
    page.goto("/")
    open_project(page, "Paper")
    expect(page.locator(".pvTextLayer span").first).to_be_visible(timeout=60_000)
    still(page, n=1)
    page.mouse.click(*_point(page, "Printed", 3), button="right")
    expect(page.locator("#menu")).to_be_hidden()
    x, y = _point(page, "Printed", 0)
    _drag(page, (x - 22, y), _point(page, "sentence", 8))
    page.click("#pvComment")
    expect(page.locator("#pop .nwQt")).to_contain_text("Printed sentence")
    page.keyboard.press("Escape")
    canvas = page.locator(".pvPage canvas")
    canvas.hover(position={"x": 12, "y": 12})
    expect(page.locator(".pvImageDownload")).to_be_visible()
    page.evaluate("window.previewZoom.set(150)")
    expect(page.locator(".pvImageDownload")).to_have_count(0)
    put_source(page, source.replace("bg.png", "copy.png") + "\n#unknown-call()")
    expect(page.locator("#eBadge")).to_be_visible()
    canvas.click(button="right", position={"x": 12, "y": 12})
    with page.expect_download() as download:
        page.get_by_role("menuitem", name="Download image").click()
    assert download.value.suggested_filename.endswith("-p1-1.png")


def test_preview_image_downloads(page):
    register(page, "e2e_preview_images")
    create_doc(page, "Pictures")
    project = next(d["project_id"] for d in page.request.get("/api/docs").json()["own"] if d["title"] == "Pictures")
    original = _png((10, 90, 180))
    assert put_file(page.request, project, "art/first.png", original).ok
    assert put_file(page.request, project, "art/second.png", _png((160, 40, 20))).ok
    page.reload()
    page.wait_for_function("window.__booted === true")
    page.locator("aside .doc.sub", has_text="Pictures").first.click()
    put_source(page, SOURCE)
    link = page.locator('#preview .pvLinks a[href^="https://example.org"]')
    expect(link).to_be_visible(timeout=60_000)
    canvas = page.locator("#preview .pvPage[data-done] canvas").first
    rect = still(page, n=1)
    first = {"x": rect["width"] * .3, "y": rect["height"] * .2}
    second = {"x": rect["width"] * .3, "y": rect["height"] * .5}
    action = page.get_by_role("button", name="Download image", exact=True)
    counters = "() => [window.__pvRenders, window.__pvClicks || 0]"
    before = page.evaluate(counters)
    canvas.hover(position=first)
    expect(action).to_be_visible()
    with page.expect_download() as download:
        action.click()
    assert download.value.suggested_filename == "first.png"
    assert download.value.path().read_bytes() == original

    # Sync can pair the second box with the unused literal. Equal dimensions are not proof of identity.
    canvas.click(button="right", position=second)
    with page.expect_download() as download:
        page.get_by_role("menuitem", name="Download image").click()
    assert download.value.suggested_filename.endswith("-p1-2.png")
    with Image.open(download.value.path()) as crop:
        w, h = canvas.evaluate("c => [c.width, c.height]")
        assert abs(crop.width - w * .4) < 2 and abs(crop.height - h * .2) < 2
        assert crop.getpixel((crop.width // 2, crop.height // 2))[:3] == (160, 40, 20)

    link.hover()
    expect(action).to_have_count(0)
    link.click(button="right")
    expect(page.locator("#menu")).to_be_hidden()
    assert page.evaluate(counters) == before
    canvas.click(position=first)
    page.wait_for_function("n => window.__pvClicks > n", arg=before[1])

    # Open on the old raster, then download the same object from its replacement.
    canvas.click(button="right", position=second)
    page.evaluate("window.previewZoom.set(200)")
    page.wait_for_function("document.querySelector('#preview canvas').width === 800")
    with page.expect_download() as download:
        page.get_by_role("menuitem", name="Download image").click()
    with Image.open(download.value.path()) as crop:
        assert crop.size == (320, 160)
        assert crop.getpixel((160, 80))[:3] == (160, 40, 20)

    # The context menu must not close a draft.
    rect = still(page, n=1)
    page.click("#cNew")
    page.fill("#popNew", "Keep this review")
    canvas.click(button="right", position={"x": rect["width"] * .3, "y": rect["height"] * .5})
    with page.expect_download() as download:
        page.get_by_role("menuitem", name="Download image").click()
    with Image.open(download.value.path()) as crop:
        assert crop.size == (320, 160)
    expect(page.locator("#popNew")).to_have_text("Keep this review")
    page.locator("#popNew").press("Escape")

    # A touch browser without native canvas context menus still emits a click after a hold.
    rect = still(page, n=1)
    clicks = page.evaluate("window.__pvClicks")
    touch = {"pointerId": 3, "pointerType": "touch", "isPrimary": True,
             "clientX": rect["x"] + rect["width"] * .3, "clientY": rect["y"] + rect["height"] * .5}
    page.clock.install()
    canvas.dispatch_event("pointerdown", touch)
    page.clock.fast_forward(600)
    canvas.dispatch_event("pointerup", touch)
    canvas.dispatch_event("click", touch)
    expect(page.get_by_role("menuitem", name="Download image")).to_be_visible()
    assert page.evaluate("window.__pvClicks") == clicks
