"""Overhaul preview navigation: include/template tabs, far pages, same-length edits, stale switches.

pv1 (include tab): with chapter.typ open in the editor the preview still compiles
    main.typ; a same-length breaking edit in the include reaches the compiler
    (error badge appears, last good preview stays). The old byte-length/mtime
    shadow signature silently kept the stale chapter.
pv2 (stale switch): a render queued for the doc must not replace the template
    view opened right after; going back to the doc recovers the preview.
pv3 (long doc): 100 pages render virtualized; a re-render keeps the deep scroll
    anchor; cursor follow reaches the first/last page through the text index.
"""
from helpers import create_doc, doc_project, full_sidebar, open_private_copy, put_file, register, still, type_source
from playwright.sync_api import expect

PREVIEW_TIMEOUT = 60_000
BIG_TIMEOUT = 120_000


def _doc_id(page, title):
    docs = page.request.get("/api/docs").json()["own"]
    return next(d["id"] for d in docs if d["title"] == title)


def test_pv1_include_tab_same_length_edit_recompiles(page):
    register(page, "e2e_ov1")
    create_doc(page, "OV include doc")
    doc_id = _doc_id(page, "OV include doc")
    chap_v1 = "Body alpha one\n"
    r = put_file(page.request, doc_project(page.request, doc_id), 'chapter.typ', chap_v1)
    assert r.ok, r.text()
    type_source(page, '= AlphaMain\n\n#include "chapter.typ"\n\ntailword-zeta')
    page.wait_for_function("window.__pvText().includes('Body alpha')", timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#eBadge")).to_be_hidden()
    page.locator("aside .doc.sub .t", has_text="chapter.typ").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("Body alpha")
    # same byte length, new content: '#' breaks the chapter, length is unchanged
    chap_v2 = "#ody alpha one\n"
    assert len(chap_v2) == len(chap_v1), "test must keep the byte length equal"
    type_source(page, chap_v2)
    # The document preview stays live beside the module tab: the edit recompiles without switching back.
    expect(page.locator('#preview')).to_be_visible()
    expect(page.locator("#eBadge")).to_be_visible(timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#preview .pvPage[data-done]").first).to_be_visible()


def test_pv2_pending_render_does_not_replace_template_view(page):
    register(page, "e2e_ov2")
    create_doc(page, "OV stale doc")
    type_source(page, "= StaleMain\n\nbefore switch")
    page.wait_for_function("window.__pvIdle() && window.__pvText().includes('StaleMain')", timeout=PREVIEW_TIMEOUT)
    # Hold the edited PDF, not the debounce timer: leaveDoc cancels queued renders.
    page.evaluate("""() => {
        const send = Worker.prototype.postMessage
        Worker.prototype.postMessage = function(job, ...args) {
            if (job.cmd === 'work' && job.main.endsWith('before switch!')) {
                Worker.prototype.postMessage = send
                const receive = this.onmessage
                this.onmessage = event => {
                    if (event.data.id !== job.id || !event.data.pdf) return receive.call(this, event)
                    this.onmessage = receive
                    window.releasePdf = () => receive.call(this, event)
                }
            }
            return send.call(this, job, ...args)
        }
    }""")
    page.click("#cm .cm-content")
    page.keyboard.press("ControlOrMeta+End")
    page.keyboard.type("!")
    page.wait_for_function("typeof window.releasePdf === 'function'", timeout=PREVIEW_TIMEOUT)
    open_private_copy(page, 'ovstale.typ')
    page.evaluate("window.releasePdf()")
    page.wait_for_function("window.__pvIdle()", timeout=PREVIEW_TIMEOUT)
    assert page.locator("#preview canvas").count() == 0
    expect(page.locator("#preview")).to_contain_text(
        "Edit this file here; preview it in a document that uses it."
    )
    full_sidebar(page)
    page.locator("#nav .fhd.project b", has_text="OV stale doc").first.click()
    expect(page.locator("#title")).to_have_text("OV stale doc")
    expect(page.locator("#preview .pvPage[data-done] canvas").first).to_be_visible(
        timeout=PREVIEW_TIMEOUT
    )


def test_pv3_long_doc_virtualized_anchor_and_follow(page):
    register(page, "e2e_ov3")
    create_doc(page, "OV long doc")
    big = "\n\n#pagebreak()\n\n".join(
        f"= Page {i}\n\nMarkerPage{i:02d}zz body {i}." for i in range(1, 101)
    )
    page.click("#followBtn")  # a follow glide can rasterize every page it passes
    type_source(page, big)
    expect(page.locator("#cm .cm-content")).to_contain_text("MarkerPage100zz")
    slots = page.locator("#preview .pvPage")
    expect(slots).to_have_count(100, timeout=BIG_TIMEOUT)
    still(page)
    widths = slots.locator("canvas").evaluate_all("els => els.map(e => e.width)")
    big_n = sum(1 for w in widths if w > 16)
    assert 1 <= big_n <= 12, f"virtualization off: {big_n} of {len(widths)} rasterized"
    old = slots.first.element_handle()
    page.locator("#preview").evaluate("el => el.scrollTo(0, el.scrollHeight)")
    still(page)
    before = page.locator("#preview").evaluate("el => el.scrollTop")
    assert before > 1000, f"scroll did not move: {before}"
    page.click("#cm .cm-content")
    page.keyboard.press("ControlOrMeta+Home")
    page.keyboard.type("Q")
    expect(page.locator("#cm .cm-content")).to_contain_text("Q= Page 1")
    page.wait_for_function("(el) => !el.isConnected", arg=old, timeout=BIG_TIMEOUT)
    still(page)
    after = page.locator("#preview").evaluate("el => el.scrollTop")
    assert abs(after - before) < 400, f"scroll lost on re-render: {before} -> {after}"
    page.click("#followBtn")  # follow on: cursor jumps move the preview
    page.click("#cm .cm-content")
    page.keyboard.press("ControlOrMeta+Home")
    expect(slots.first).to_be_in_viewport(timeout=PREVIEW_TIMEOUT)
    page.keyboard.press("ControlOrMeta+End")
    expect(slots.last).to_be_in_viewport(timeout=PREVIEW_TIMEOUT)


POPOUT_PAGES = "\n\n#pagebreak()\n\n".join(f"= Section {i}\n\nMarkerword{i} opens this page." for i in range(1, 13))
PV_FIRST = "document.querySelector('#preview').scrollTop < 40"  # page 1: at the very top, or at the edge of the paper when its heading was the target
PV_LAST = "(() => { const p = document.querySelector('#preview'), s = p.querySelector('.pvPage:last-child').getBoundingClientRect(), r = p.getBoundingClientRect(); return s.top < r.top + r.height * .6 })()"


def _popout_doc(page, user):
    register(page, user)
    create_doc(page, "Popout doc")
    type_source(page, POPOUT_PAGES)
    page.wait_for_function("window.__pvIdle() && window.__pvText().includes('Markerword12')", timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#preview .pvPage")).to_have_count(12, timeout=PREVIEW_TIMEOUT)


def _pop_out(page):
    with page.expect_popup() as popped:
        page.click("#pvWinBtn")
    popup = popped.value
    expect(popup.locator("#preview .pvPage[data-done] canvas").first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#vEdit")).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#preview")).to_have_count(0)  # one preview, in one place
    return popup


def _cursor(page, key):
    page.click("#cm .cm-content")
    page.keyboard.press(key)


def _blank_page(view):
    """Number of the undrawn page farthest from the reading spot."""
    return view.evaluate(
        "() => { const blank = [...document.querySelectorAll('.pvPage:not([data-done])')],"
        " off = p => Math.abs(p.getBoundingClientRect().top);"
        " return blank.sort((a, b) => off(b) - off(a))[0].dataset.page }"
    )


def _show(view, n):
    """Scroll page n into view; return the selector of its drawn canvas."""
    view.evaluate("n => document.querySelector(`.pvPage[data-page='${n}']`).scrollIntoView()", n)
    return f".pvPage[data-page='{n}'][data-done] canvas"


def _click_word(page, view, n):
    """Click Markerword<n> on its page in `view` (main window or pop-out); return the cursor's source line."""
    still(view)  # after typing the preview still jumps to the cursor once
    expect(view.locator(_show(view, n))).to_be_visible(timeout=PREVIEW_TIMEOUT)  # drawing replaces the canvas: scroll to its page
    box = still(view, "#preview", n)  # the page maps clicks and rests
    clicks = page.evaluate("window.__pvClicks || 0")
    view.mouse.click(box["x"] + box["width"] * .25, box["y"] + box["height"] * .16)
    page.wait_for_function("n => (window.__pvClicks || 0) > n", arg=clicks)
    return page.locator("#pos").text_content()


def test_pv4_popout_follows_and_jumps_like_the_split_preview(page):
    _popout_doc(page, "e2e_ovpop1")
    in_split = _click_word(page, page, 3)
    _cursor(page, "ControlOrMeta+Home")
    page.wait_for_function(PV_FIRST)
    popup = _pop_out(page)

    _cursor(page, "ControlOrMeta+End")
    popup.wait_for_function(PV_LAST)
    _cursor(page, "ControlOrMeta+Home")
    popup.wait_for_function(PV_FIRST)
    page.evaluate("window.__notReloaded = true")
    assert _click_word(page, popup, 3) == in_split
    page.keyboard.type("Typedhere")  # the cursor is in the editor text, as after a click in the split preview
    expect(page.locator("#cm .cm-content")).to_contain_text("Typedhere")
    page.keyboard.press("ControlOrMeta+z")
    assert len(page.context.pages) == 2
    assert page.evaluate("window.__notReloaded"), "raising the editor window reloaded it"

    # scrolling the pop-out takes the editor along
    _cursor(page, "ControlOrMeta+Home")
    popup.wait_for_function(PV_FIRST)
    popup.locator("#preview").hover()
    popup.mouse.wheel(0, 20_000)
    page.wait_for_function("document.querySelector('#cm .cm-scroller').scrollTop > 100")

    type_source(page, POPOUT_PAGES + "\n\n#pagebreak()\n\nMarkerword13")
    expect(popup.locator("#preview .pvPage")).to_have_count(13, timeout=PREVIEW_TIMEOUT)


def test_pv4_popout_draws_pages_with_their_fonts(page):
    # a page first drawn in the pop-out must look the same: the PDF's fonts live in the main document
    _popout_doc(page, "e2e_ovpop4")
    pixels = "s => document.querySelector(s).toDataURL()"
    popup = _pop_out(page)
    n = _blank_page(popup)
    drawn = _show(popup, n)
    expect(popup.locator(drawn)).to_be_visible(timeout=PREVIEW_TIMEOUT)
    in_popout = popup.evaluate(pixels, drawn)
    page.reload()  # a fresh draw in the main window is the reference
    expect(page.locator("#preview .pvPage")).to_have_count(12, timeout=PREVIEW_TIMEOUT)
    still(page)
    _show(page, n)
    expect(page.locator(drawn)).to_be_visible(timeout=PREVIEW_TIMEOUT)
    assert page.evaluate(pixels, drawn) == in_popout, "text drawn in the pop-out differs"


def test_pv4_popout_draws_while_it_covers_the_main_window(page):
    # a covered window gets no frames from the browser, and pdf.js draws in the main one
    page.add_init_script(
        "const raf = window.requestAnimationFrame.bind(window);"
        "window.requestAnimationFrame = cb => window.__covered ? 0 : raf(cb);"
        "Object.defineProperty(document, 'hidden', { get: () => !!window.__covered })"
    )
    _popout_doc(page, "e2e_ovpop7")
    popup = _pop_out(page)
    page.evaluate("window.__covered = true")
    expect(popup.locator(_show(popup, _blank_page(popup)))).to_be_visible(timeout=PREVIEW_TIMEOUT)


def test_pv5_popout_comes_back(page):
    _popout_doc(page, "e2e_ovpop2")

    # closing the window restores the view from before, with the preview still painted
    page.click("#vRead")
    popup = _pop_out(page)
    popup.evaluate("window.close()")
    expect(page.locator("#vRead")).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#preview .pvPage[data-done] canvas").first).to_be_visible(timeout=PREVIEW_TIMEOUT)

    # asking for the preview in the main window brings it back in that view
    popup = _pop_out(page)
    with popup.expect_event("close"):
        page.click("#vSplit")
    expect(page.locator("#vSplit")).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#preview")).to_be_visible()

    # so does the button in the window, and a reload leaves no blank window behind
    popup = _pop_out(page)
    expect(popup.locator("#pvWinBtn")).to_have_attribute("title", "Bring the preview back")
    with popup.expect_event("close"):
        popup.click("#pvWinBtn")
    expect(page.locator("#preview")).to_be_visible()
    popup = _pop_out(page)
    with popup.expect_event("close"):
        popup.evaluate("location.reload()")
    expect(page.locator("#preview")).to_be_visible()
    expect(page.locator("#pvWinBtn")).to_have_attribute("title", "Preview in separate window")
    _cursor(page, "ControlOrMeta+End")
    page.wait_for_function(PV_LAST)

    # slides run in the main window
    popup = _pop_out(page)
    with popup.expect_event("close"):
        page.evaluate("window.Present.toggle()")
    page.wait_for_function("document.body.classList.contains('present')")
    page.evaluate("window.Present.toggle()")
    expect(page.locator("#vSplit")).to_have_attribute("aria-pressed", "true")

    popup = _pop_out(page)
    with popup.expect_event("close"):
        page.reload()
    expect(page.locator("#preview .pvPage[data-done] canvas").first).to_be_visible(timeout=PREVIEW_TIMEOUT)


def test_pv6_popout_stays_one_window_and_in_step(page):
    _popout_doc(page, "e2e_ovpop3")
    popup = _pop_out(page)
    page.evaluate("window.pvWinOpen()")  # menu entry and shortcut: focus it, never a second window
    assert len(page.context.pages) == 2

    zoom = int(popup.locator("#zoomV").inner_text().rstrip("%"))
    popup.keyboard.press("ControlOrMeta+=")
    expect(popup.locator("#zoomV")).to_have_text(f"{zoom + 10}%")

    old = page.evaluate("document.documentElement.getAttribute('data-theme')")
    page.click('[data-rail="theme"]')
    page.wait_for_function("v => document.documentElement.getAttribute('data-theme') !== v", arg=old)
    popup.wait_for_function("v => document.documentElement.getAttribute('data-theme') === v",
                            arg=page.evaluate("document.documentElement.getAttribute('data-theme')"))
    page.evaluate("window.setLang('de')")
    popup.wait_for_function("document.title.startsWith('Vorschau:')")
    expect(popup.locator("#fitBtn")).to_have_attribute("title", "Seite an Breite anpassen")
    page.evaluate("window.setLang('en')")

    # another document keeps the window, and it shows that document
    create_doc(page, "Second popout doc")
    type_source(page, "Otherdocword")
    expect(popup.locator("#preview .pvPage")).to_have_count(1, timeout=PREVIEW_TIMEOUT)
    popup.wait_for_function("document.title.includes('Second popout doc')")
    expect(page.locator("#vEdit")).to_have_attribute("aria-pressed", "true")

    page.click('[data-rail="home"]')  # nothing to preview on the welcome page
    page.wait_for_function("!window.pvWinDoc")
    assert popup.is_closed() or popup.wait_for_event("close")
