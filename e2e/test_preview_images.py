"""Image clicks navigate to source calls without obscuring text or PDF links."""
from io import BytesIO

import pytest
from PIL import Image
from playwright.sync_api import expect

from e2e.helpers import open_project, put_file, register_api, still
from e2e.test_preview_selection import _drag, _point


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


def test_preview_background_keeps_text_actions(page):
    register_api(page, "pv_background")
    source = '''#set page(width: 400pt, height: 200pt, margin: 40pt, background: image("bg.png", width: 100%))
Printed sentence.'''
    doc = page.request.post("/api/docs/create", data={"title": "Paper", "content": source}).json()["id"]
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    assert put_file(page.request, project, "bg.png", _png((240, 240, 200))).ok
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
    expect(page.locator(".pvImageDownload")).to_have_count(0)
    canvas.click(button="right", position={"x": 12, "y": 12})
    expect(page.locator("#menu")).to_be_hidden()


def test_preview_image_click_follows_alias_in_included_file(page):
    register_api(page, "pv_pictures")
    src = '''#set page(width: 400pt, height: 400pt, margin: 40pt)
Lake report.

#image("lake.png", width: 100%)

#include "chapter.typ"'''
    chapter = '''#pagebreak()
Evening observations.

#let foto = image
#foto("night.png", width: 75%)

#link("https://example.org", image("lake.png", width: 20%))'''
    doc = page.request.post("/api/docs/create", data={"title": "Pictures", "content": src}).json()["id"]
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    assert put_file(page.request, project, "chapter.typ", chapter).ok
    assert put_file(page.request, project, "lake.png", _png((10, 90, 180))).ok
    assert put_file(page.request, project, "night.png", _png((160, 40, 20))).ok
    page.goto("/")
    open_project(page, "Pictures")
    link = page.locator('#preview .pvLinks a[href^="https://example.org"]')
    expect(link).to_be_visible(timeout=60_000)
    still(page, n=2)
    for index, tab, line in [(0, "Pictures", 4), (1, "chapter.typ", 5), (0, "Pictures", 4)]:
        canvas = page.locator(".pvPage canvas").nth(index)
        box = canvas.bounding_box()
        canvas.click(position={"x": box["width"] * .35, "y": box["height"] * .3})
        expect(page.locator('#tabs [aria-selected="true"]')).to_contain_text(tab)
        expect(page.locator("#pos")).to_have_text(f"Line {line}, column 2")
    link.click(button="right")
    expect(page.locator("#menu")).to_be_hidden()
