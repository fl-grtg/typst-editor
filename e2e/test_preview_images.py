"""Image clicks navigate to source calls without obscuring text or PDF links."""
from io import BytesIO

import pytest
from PIL import Image
from playwright.sync_api import expect

from e2e.helpers import open_project, preview_click, put_file, register_api, still
from e2e.test_preview_selection import _drag, _point


def _png(color):
    buf = BytesIO()
    Image.new("RGB", (330, 165), color).save(buf, format="PNG")
    return buf.getvalue()


def test_pdf_comments_follow_their_source_from_chapter_and_image_tabs(page):
    register_api(page, "pv_tab_comments")
    source = 'A long introduction before the temperature.\n\n#include "chapter.typ"'
    doc = page.request.post("/api/docs/create", data={"title": "Report", "content": source}).json()["id"]
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    assert put_file(page.request, project, "chapter.typ", "*Grey* heron.").ok
    assert put_file(page.request, project, "lake.png", _png("blue")).ok
    for path, quote, anchor, text in [("", "temperature", "temperature", "Check water"),
                                      ("chapter.typ", "Grey heron", "Grey* heron", "Check bird")]:
        assert page.request.post(f"/api/docs/{doc}/comments", data={
            "path": path, "anchor": 1, "quote": quote, "anchor_quote": anchor, "text": text,
        }).ok
    page.goto("/")
    open_project(page, "Report")
    still(page, n=1)

    def check_marks():
        page.wait_for_function("""() => {
            const text = [...(CSS.highlights.get('pv-comments') || [])].map(r => r.toString()).join('')
            return text.includes('temperature') && text.includes('Grey') && text.includes('heron')
        }""")

    def click_mark(word, tab, text):
        check_marks()
        page.mouse.click(*_point(page, word, 2))
        expect(page.locator("#title")).to_have_text(tab)
        expect(page.locator("#pop")).to_contain_text(text)
        expect(page.locator("#cBadge")).to_be_visible()
        page.keyboard.press("Escape")
        still(page, n=1)

    click_mark("heron", "chapter.typ", "Check bird")
    click_mark("temperature", "Report", "Check water")
    page.locator('#wsFiles [data-package-key="file::lake.png"]').click()
    expect(page.locator("#imageFile img")).to_be_visible()
    expect(page.locator("#cBadge")).to_be_hidden()
    still(page, n=1)
    click_mark("temperature", "Report", "Check water")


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


@pytest.mark.parametrize("layout", [
    "inline", "direct", "wrapped", "argument", "captioned", "chapter", "mid", "heading", "trailing", "repeat", "scope",
])
def test_images_follow_nested_include_order(page, layout):
    register_api(page, f"pv_inner_{layout}")
    outer = '#include "inner.typ"'
    image = '#image("lake.png", width: 100%)'
    inner = image
    if layout == "scope":
        src = '#let chapter = include "outer.typ"\n#{ let chapter = include "inner.typ"; chapter }\n#pagebreak()\n#chapter'
        outer = image
        expected = [(1, "inner.typ", 1), (2, "outer.typ", 1), (1, "inner.typ", 1)]
    elif layout == "repeat":
        src = f'Start\n#include "outer.typ"\n#pagebreak()\nMiddle\n{image}\n#pagebreak()\nEnd\n#include "outer.typ"'
        outer = f"First photo\n{image}\n#pagebreak()\nSecond photo\n{image}"
        expected = [(1, "outer.typ", 2), (2, "outer.typ", 5), (3, "Nested", 5), (4, "outer.typ", 2), (5, "outer.typ", 5)]
    elif layout == "heading":
        src = '= Title\n#include "outer.typ"'
        outer = f"== Outer Section\n{outer}\n#pagebreak()\n== Outer Figure\n{image}"
        expected = [(1, "inner.typ", 1), (2, "outer.typ", 5)]
    elif layout == "trailing":
        src = '#include "outer.typ"'
        outer = f"Shoreline.\n{outer}; {image}"
        inner += "\n#pagebreak()"
        expected = [(1, "inner.typ", 1), (2, "outer.typ", 2)]
    elif layout in ("captioned", "chapter", "mid"):
        first = image + "\nShoreline.\n#pagebreak()\n"
        src = '#include "outer.typ"'
        if layout == "chapter":
            outer = first + outer
        else:
            src = first + src
        if layout == "mid":
            outer = '#include "mid.typ"'
        else:
            inner = "Reeds.\n" + image
        name = "outer.typ" if layout == "chapter" else "Nested"
        expected = [(1, name, 1), (2, "inner.typ", 1 if layout == "mid" else 2), (1, name, 1)]
    elif layout != "inline":
        value = '[#include "outer.typ"]' if layout == "wrapped" else 'include "outer.typ"'
        use = "#align(center, chapter)" if layout == "argument" else "#chapter"
        src = f"#let chapter = {value}\n{image}\n#pagebreak()\n{use}"
        expected = [(1, "Nested", 2), (2, "inner.typ", 1)]
    else:
        src = f'#include "outer.typ"\n#pagebreak()\n{image}'
        expected = [(1, "inner.typ", 1), (2, "Nested", 3)]
    doc = page.request.post("/api/docs/create", data={"title": "Nested", "content": src}).json()["id"]
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    assert put_file(page.request, project, "outer.typ", outer).ok
    if layout == "mid":
        assert put_file(page.request, project, "mid.typ", 'Mid heading\n#include "inner.typ"').ok
    assert put_file(page.request, project, "inner.typ", inner).ok
    assert put_file(page.request, project, "lake.png", _png((10, 90, 180))).ok
    page.goto("/")
    open_project(page, "Nested")
    expect(page.locator(".pvPage")).to_have_count(5 if layout == "repeat" else 2, timeout=60_000)
    for n, name, line in expected:
        preview_click(page, n, .4, .28)
        expect(page.locator('#tabs [aria-selected="true"]')).to_contain_text(name)
        col = outer.splitlines()[line - 1].index("image(") + 1 if name == "outer.typ" else 2
        expect(page.locator("#pos")).to_have_text(f"Line {line}, column {col}")


@pytest.mark.parametrize("value", ['[#include "a.typ"]', 'block(include "a.typ")', 'align(center)[#include "a.typ"]', 'inline'])
def test_images_above_one_paragraph_follow_their_draw_order(page, value):
    register_api(page, "pv_order_" + ("wrapped" if value.startswith("[") else value[:5]))
    src = f'''#set page(width: 300pt, height: 400pt, margin: 30pt)
#let chapter = {value}
#image("lake.png", width: 50pt)
#align(center, chapter)
Finishing'''
    if value == "inline":
        src = '''#set page(width: 300pt, height: 400pt, margin: 30pt)
#include "a.typ"; #image("lake.png", width: 50pt)
Finishing'''
    doc = page.request.post("/api/docs/create", data={"title": "Draw", "content": src}).json()["id"]
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    assert put_file(page.request, project, "a.typ", '#image("lake.png", width: 80pt)').ok
    assert put_file(page.request, project, "lake.png", _png("blue")).ok
    page.goto("/")
    open_project(page, "Draw")
    expect(page.locator(".pvTextLayer span", has_text="Finishing")).to_be_visible(timeout=60_000)
    clicks = [(.18, .1, "Draw", 3), (.5, .21, "a.typ", 1), (.18, .1, "Draw", 3)]
    if value == "inline":
        clicks = [(.18, .15, "a.typ", 1), (.18, .23, "Draw", 2)]
    for x, y, name, line in clicks:
        preview_click(page, 1, x, y)
        expect(page.locator('#tabs [aria-selected="true"]')).to_contain_text(name)
        col = src.splitlines()[line - 1].index("image(") + 1 if name == "Draw" else 2
        expect(page.locator("#pos")).to_have_text(f"Line {line}, column {col}")


@pytest.mark.parametrize("nested", [False, True])
def test_image_click_uses_the_rendered_branch(page, nested):
    register_api(page, f"pv_branch_{int(nested)}")
    branch = '#if false [#include "a.typ"] else [#include "b.typ"]'
    src = '#include "outer.typ"' if nested else branch
    doc = page.request.post("/api/docs/create", data={"title": "Branch", "content": src}).json()["id"]
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    if nested:
        assert put_file(page.request, project, "outer.typ", branch).ok
    for name, color in [("a", "red"), ("b", "blue")]:
        assert put_file(page.request, project, name + ".typ", f'#image("{name}.png", width: 100%)').ok
        assert put_file(page.request, project, name + ".png", _png(color)).ok
    page.goto("/")
    open_project(page, "Branch")
    expect(page.locator(".pvPage[data-done] canvas")).to_be_visible(timeout=60_000)
    preview_click(page, 1, .4, .2)
    expect(page.locator('#tabs [aria-selected="true"]')).to_contain_text("b.typ")
    expect(page.locator("#pos")).to_have_text("Line 1, column 2")


@pytest.mark.parametrize("layout", ["hidden", "footer", "inactive"])
def test_discarded_image_include_cannot_steal_the_visible_image(page, layout):
    register_api(page, f"pv_hide_{layout}")
    prefix = '#let box(body) = []\n#box(include "secret.typ")'
    if layout == "inactive":
        prefix = '#if false [#image("hidden.png")]'
    if layout == "footer":
        prefix = '#set page(footer: image("hidden.png", width: 20pt))\n' + prefix
    src = prefix + '\n#image("real.png", width: 100%)'
    if layout == "footer":
        src += "\n#pagebreak()\nEnd"
    doc = page.request.post("/api/docs/create", data={"title": "Visible", "content": src}).json()["id"]
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    assert put_file(page.request, project, "secret.typ", '#image("hidden.png")').ok
    assert put_file(page.request, project, "real.png", _png("blue")).ok
    assert put_file(page.request, project, "hidden.png", _png("red")).ok
    page.goto("/")
    open_project(page, "Visible")
    expect(page.locator(".pvPage[data-done] canvas").first).to_be_visible(timeout=60_000)
    still(page, n=2 if layout == "footer" else 1)
    preview_click(page, 1, .4, .2)
    expect(page.locator("#pos")).to_have_text(f"Line {len(prefix.splitlines()) + 1}, column 2")
    expect(page.locator('#tabs [aria-selected="true"]')).to_contain_text("Visible")


def test_banner_inside_margin_survives_a_bound_footer_logo(page):
    register_api(page, "pv_banner")
    src = '''#let logo = image("logo.png", width: 20pt)
#set page(margin: 1cm, footer: logo)
#image("banner.png", height: 2cm)
#pagebreak()
End'''
    doc = page.request.post("/api/docs/create", data={"title": "Banner", "content": src}).json()["id"]
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    assert put_file(page.request, project, "logo.png", _png("red")).ok
    assert put_file(page.request, project, "banner.png", _png("blue")).ok
    page.goto("/")
    open_project(page, "Banner")
    expect(page.locator(".pvPage")).to_have_count(2, timeout=60_000)
    still(page, n=2)
    preview_click(page, 1, .12, .07)
    expect(page.locator("#pos")).to_have_text("Line 3, column 2")


@pytest.mark.parametrize("repeat", [True, False])
def test_header_logo_never_steals_a_body_image(page, repeat):
    register_api(page, f"pv_logo_{int(repeat)}")
    src = '''#set page(header: image("logo.png", width: 20pt))
First section.
#std.image("chart.png", width: 100%)
#pagebreak()
Second section.
#let foto = image.with(width: 100%); #foto("other.png")'''
    doc = page.request.post("/api/docs/create", data={"title": "Chart", "content": src}).json()["id"]
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    for name, color in [("logo", "red"), ("chart", "blue"), ("other", "blue" if repeat else "green")]:
        assert put_file(page.request, project, name + ".png", _png(color)).ok
    page.goto("/")
    open_project(page, "Chart")
    expect(page.locator(".pvPage")).to_have_count(2, timeout=60_000)
    for n, line, name in [(1, 3, "image"), (2, 6, "foto"), (1, 3, "image")]:
        preview_click(page, n, .45, .25)
        col = src.splitlines()[line - 1].rindex(name) + 1
        expect(page.locator("#pos")).to_have_text(f"Line {line}, column {col}")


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


@pytest.mark.parametrize("same_photo", [True, False])
def test_preview_image_click_follows_alias_in_included_file(page, same_photo):
    register_api(page, f"pv_pictures_{int(same_photo)}")
    src = '''#set page(width: 400pt, height: 400pt, margin: 40pt)
Lake report.

#image("lake.png", width: 100%)

#include "chapter.typ"'''
    chapter = '''#pagebreak()
Evening observations.

#let foto = image
#foto("night.png", width: 100%)

#link("https://example.org", image("lake.png", width: 20%))'''
    doc = page.request.post("/api/docs/create", data={"title": "Pictures", "content": src}).json()["id"]
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    assert put_file(page.request, project, "chapter.typ", chapter).ok
    assert put_file(page.request, project, "lake.png", _png((10, 90, 180))).ok
    assert put_file(page.request, project, "night.png", _png((10, 90, 180) if same_photo else (160, 40, 20))).ok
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


@pytest.mark.parametrize("conflict", [False, True])
def test_offline_preview_jumps_edits_and_resumes_versioned_save(page, conflict):
    register_api(page, f"pv_offline_{int(conflict)}")
    src = 'Lake report.\n\n#pagebreak()\n#block(include /* chapter */\n  "chapter.typ")'
    chapter = '= Birds\nGrey heron.\n\n#let foto = image\n#foto("lake.png", width: 100%)'
    doc = page.request.post("/api/docs/create", data={"title": "Lake", "content": src}).json()["id"]
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    version = put_file(page.request, project, "chapter.typ", chapter).json()["version"]
    assert put_file(page.request, project, "lake.png", _png((10, 90, 180))).ok
    page.goto("/")
    open_project(page, "Lake")
    expect(page.locator(".pvTextLayer span", has_text="heron")).to_be_visible(timeout=60_000)
    still(page, n=2)
    requests = []
    page.on("request", lambda r: requests.append(r.url) if "/files" in r.url else None)
    if conflict:
        # A browser can fire 'online' before its network stack accepts the first PUT.
        page.route("**/files/chapter.typ?version=*", lambda route: route.abort("internetdisconnected"), times=1)
    page.context.set_offline(True)
    try:
        preview_click(page, 2, .4, .25)
        expect(page.locator('#tabs [aria-selected="true"]')).to_contain_text("chapter.typ")
        expect(page.locator("#pos")).to_have_text("Line 5, column 2")
        page.locator(".pvPage").first.scroll_into_view_if_needed()
        still(page, n=1)
        _drag(page, _point(page, "Lake", 0), _point(page, "Lake", 4))
        page.click("#pvComment")
        page.fill("#popNew", "When was this?")
        page.keyboard.press("Enter")
        expect(page.locator("#toast")).to_have_text("Offline")
        expect(page.locator("#popNew")).to_have_text("When was this?")
        page.click("#exportBtn")
        page.locator("#menu").get_by_text("PDF").first.click()
        with page.expect_download() as download:
            page.click("#exportPop .primary")
        assert download.value.suggested_filename.endswith(".pdf")
        expect(page.locator("#popNew")).to_have_text("When was this?")
        page.locator("#popNew").fill("")
        page.keyboard.press("Escape")
        page.locator(".pvPage").nth(1).scroll_into_view_if_needed()
        still(page, n=2)
        _drag(page, _point(page, "Grey", 0), _point(page, "heron", 5))
        expect(page.locator("#pos")).to_have_text("Line 2, column 11")
        expect(page.locator("#pvCopy")).to_be_visible()
        expect(page.locator("#pvComment")).to_be_hidden()
        page.click("#cm .cm-content")
        page.keyboard.press("ControlOrMeta+End")
        page.keyboard.insert_text("\n\nSunset")
        expect(page.locator(".pvTextLayer span", has_text="Sunset")).to_be_visible()
        expect(page.locator("#save")).to_contain_text("Offline")
        assert not requests
        if conflict:
            assert put_file(page.request, project, "chapter.typ", "Peer version", version).ok
    finally:
        page.context.set_offline(False)
    if conflict:
        expect(page.locator("#save")).to_contain_text("File exists or changed")
        expect(page.locator("#cm .cm-content")).to_contain_text("Sunset")
        assert page.request.get(f"/api/projects/{project}/files/chapter.typ").text() == "Peer version"
        page.locator("#toast").get_by_text("Load theirs", exact=True).click()
        expect(page.locator("#cm .cm-content")).to_have_text("Peer version")
        expect(page.locator(".pvTextLayer span", has_text="Peer version")).to_be_visible()
        return
    expect(page.locator("#save")).to_have_text("Saved")
    assert page.request.get(f"/api/projects/{project}/files/chapter.typ").text() == chapter + "\n\nSunset"
