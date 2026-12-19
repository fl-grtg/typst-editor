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
