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

POPOUT_TWO = """#set page(width: 300pt, height: 140pt, margin: 18pt)

= Alpha One

FirstWindowToken

#pagebreak()

= Beta Two

SecondWindowToken
"""

POPOUT_THREE = POPOUT_TWO + """
#pagebreak()

= Gamma Three

ThirdWindowToken
"""

POPOUT_FOUR = POPOUT_THREE + """
#pagebreak()

= Delta Four

FourthWindowToken
"""


def test_pv4_popout_windows_stay_live_and_open(page):
    register(page, "e2e_ovpop")
    create_doc(page, "OV popout doc")
    type_source(page, POPOUT_TWO)
    page.wait_for_function("window.__pvIdle() && window.__pvText().includes('SecondWindowToken')", timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#preview .pvPage")).to_have_count(2, timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#viewSeg #vWin")).to_have_count(0)
    expect(page.locator("#pvTools > #pvWinBtn")).to_be_visible()
    tools_box = page.locator("#pvTools > #pvWinBtn").bounding_box()
    zoom_box = page.locator("#zoomV").bounding_box()
    assert tools_box and zoom_box and tools_box["x"] > zoom_box["x"]

    with page.expect_popup() as popped:
        page.click("#pvWinBtn")
    popup = popped.value
    expect(popup.locator("#preview")).to_be_visible()
    expect(popup.locator("#preview .pvPage")).to_have_count(2, timeout=PREVIEW_TIMEOUT)
    expect(popup.locator("#preview .pvPage[data-done] canvas")).to_have_count(2, timeout=PREVIEW_TIMEOUT)
    expect(popup.locator("#pvTools")).to_be_visible()
    # opening the pop-out switches the main window to the editor; its preview stays in the DOM
    expect(page.locator("#preview .pvPage")).to_have_count(2, timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#vEdit")).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#preview")).to_be_hidden()
    page.wait_for_function("""() => {
        const l = document.querySelector('#leftCol').getBoundingClientRect()
        const m = document.querySelector('#mid').getBoundingClientRect()
        return Math.abs(l.width - m.width) < 2
    }""")

    # the pop-out button inside the first window opens a second one; the first stays open
    with page.expect_popup() as popped2:
        popup.locator("#pvWinBtn").click()
    popup2 = popped2.value
    expect(popup2.locator("#preview .pvPage[data-done] canvas")).to_have_count(2, timeout=PREVIEW_TIMEOUT)
    assert not popup.is_closed()

    type_source(page, POPOUT_THREE)
    page.wait_for_function("window.__pvIdle() && window.__pvText().includes('ThirdWindowToken')", timeout=PREVIEW_TIMEOUT)
    for w in (popup, popup2):
        expect(w.locator("#preview .pvPage")).to_have_count(3, timeout=PREVIEW_TIMEOUT)
        expect(w.locator("#preview .pvPage[data-done] canvas").first).to_be_visible(timeout=PREVIEW_TIMEOUT)

    open_private_copy(page, "ovpop.typ")
    expect(page.locator("#title")).to_have_text("ovpop.typ")
    full_sidebar(page)
    page.locator("#nav .fhd.project b", has_text="OV popout doc").first.click()
    expect(page.locator("#title")).to_have_text("OV popout doc")
    assert not popup.is_closed() and not popup2.is_closed(), "a code-path setView closed a popup"
    page.wait_for_function("window.__pvIdle() && window.__pvText().includes('ThirdWindowToken')", timeout=PREVIEW_TIMEOUT)

    old_theme = page.evaluate("document.documentElement.getAttribute('data-theme')")
    page.click('[data-rail="theme"]')
    page.wait_for_function("v => document.documentElement.getAttribute('data-theme') !== v", arg=old_theme)
    theme = page.evaluate("document.documentElement.getAttribute('data-theme')")
    popup.wait_for_function("v => document.documentElement.getAttribute('data-theme') === v", arg=theme)

    zoom_before = int(popup.locator("#zoomV").inner_text().rstrip("%"))
    popup.keyboard.press("ControlOrMeta+=")
    expect(popup.locator("#zoomV")).to_have_text(f"{zoom_before + 10}%")
    expect(page.locator("#zoomV")).to_have_text(f"{zoom_before + 10}%")

    # fit-to-width inside the popup measures the popup, not the main preview column
    expected_fit = popup.evaluate("""() => {
        const pv = document.querySelector('#preview'), s = pv.querySelector('.pvPage')
        return Math.max(30, Math.min(400, Math.round((pv.clientWidth - 32) / +s.dataset.w * 100)))
    }""")
    popup.locator("#fitBtn").click()
    expect(popup.locator("#zoomV")).to_have_text(f"{expected_fit}%", timeout=PREVIEW_TIMEOUT)

    page.click("#cm .cm-content")
    page.keyboard.press("ControlOrMeta+Home")
    expect(page.locator("#pos")).to_contain_text("Line 1")
    pos_before = page.locator("#pos").text_content()
    page.wait_for_function("window.__pvClickReady(document.querySelector('.pvPage[data-page=\"2\"][data-done] canvas'))", timeout=PREVIEW_TIMEOUT)
    canvas = popup.locator('.pvPage[data-page="2"][data-done] canvas')
    expect(canvas).to_be_visible(timeout=PREVIEW_TIMEOUT)
    box = canvas.bounding_box()
    assert box
    clicks = page.evaluate("window.__pvClicks || 0")
    popup.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.wait_for_function("n => (window.__pvClicks || 0) > n", arg=clicks)
    expect(page.locator("#pos")).not_to_have_text(pos_before)

    # view switches in the main window leave the popups open
    page.click("#vEdit")
    expect(page.locator("#vEdit")).to_have_attribute("aria-pressed", "true")
    assert not popup.is_closed() and not popup2.is_closed()
    expect(popup.locator("#preview")).to_be_visible()
    expect(popup.locator("#preview .pvPage[data-done] canvas").first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    type_source(page, POPOUT_FOUR)
    page.wait_for_function("window.__pvIdle() && window.__pvText().includes('FourthWindowToken')", timeout=PREVIEW_TIMEOUT)
    for w in (popup, popup2):
        expect(w.locator("#preview .pvPage")).to_have_count(4, timeout=PREVIEW_TIMEOUT)
        expect(w.locator("#preview .pvPage[data-done] canvas")).to_have_count(4, timeout=PREVIEW_TIMEOUT)
    page.click("#vRead")
    expect(page.locator("#vRead")).to_have_attribute("aria-pressed", "true")
    assert not popup.is_closed() and not popup2.is_closed()
    # opening a pop-out from preview-only also lands the main window in the editor
    with page.expect_popup() as popped3:
        popup.locator("#pvWinBtn").click()
    popup3 = popped3.value
    expect(popup3.locator("#preview")).to_be_visible(timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#vEdit")).to_have_attribute("aria-pressed", "true")
    assert not popup.is_closed() and not popup2.is_closed()
    page.click("#vSplit")
    assert not popup.is_closed() and not popup2.is_closed() and not popup3.is_closed()

    page.evaluate("window.Present.toggle()")
    page.wait_for_function("document.body.classList.contains('present')")
    assert not popup.is_closed() and not popup2.is_closed()
    page.evaluate("window.Present.toggle()")
    page.wait_for_function("!document.body.classList.contains('present')")
    assert not popup.is_closed() and not popup2.is_closed()

    page.evaluate("window.setLang('de')")
    popup.wait_for_function("document.title.startsWith('Vorschau:')")
    expect(popup.locator("#fitBtn")).to_have_attribute("title", "Seite an Breite anpassen")
    page.evaluate("window.setLang('en')")

    popup.close()
    expect(popup2.locator("#preview .pvPage[data-done] canvas").first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    assert not popup2.is_closed(), "closing one popup closed the other"
    expect(page.locator("#preview")).to_be_visible(timeout=PREVIEW_TIMEOUT)
    popup2.close()
    popup3.close()
    expect(page.locator("#preview .pvPage[data-done] canvas").first).to_be_visible(timeout=PREVIEW_TIMEOUT)
