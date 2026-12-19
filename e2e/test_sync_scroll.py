"""Scroll-sync quality checks: outline accuracy with #outline(), asymmetric trailing
pagebreaks, wrapped paragraphs, monotonicity, and left/right pane handoff.
"""
from helpers import create_doc, put_source, register, still
from playwright.sync_api import expect

PREVIEW_TIMEOUT = 60_000

OUTLINE_AND_WRAPPED = (
    "#set heading(numbering: \"1.\")\n"
    "#outline()\n"
    "#pagebreak()\n"
    "= Wrapped Section\n\n"
    + " ".join(f"[W.{i}] Long wrapped paragraph sentence for continuous scroll tracking." for i in range(1, 22))
    + "\n\n#pagebreak()\n\n"
    "= Middle Section\n\n"
    + "\n\n".join(f"Middle body paragraph {i} with enough text to fill the page." for i in range(1, 12))
    + "\n\n#pagebreak()\n\n"
    "= Final Section\n\n"
    "Closing body paragraph.\n"
)

ASYMMETRIC_REPEATED = (
    "#set page(paper: \"a4\", margin: 2cm)\n"
    "= Overview\n\n"
    + "\n".join(f"// code/comment filler line {i:02d}" for i in range(55))
    + "\n\nVisible summary paragraph on page one.\n\n"
    "= Conclusion\n"
    "First conclusion on page one.\n\n"
    "= Conclusion\n"
    "= Conclusion\n"
    "#pagebreak()\n"
    "= Conclusion\n"
    "= Conclusion\n"
    "#pagebreak()\n"
    "= Conclusion\n"
    "= Conclusion\n"
    "#pagebreak()\n"
    "= Conclusion\n"
)

VIS_PAGE = """() => {
  const pv = document.getElementById('preview'), pr = pv.getBoundingClientRect()
  const slots = [...pv.querySelectorAll('.pvPage')]
  const mid = pr.top + pr.height / 2
  let best = 1, bd = Infinity
  for (let i = 0; i < slots.length; i++) {
    const r = slots[i].getBoundingClientRect()
    if (r.top <= mid && r.bottom >= mid) return i + 1
    const d = Math.abs((r.top + r.bottom) / 2 - mid)
    if (d < bd) { bd = d; best = i + 1 }
  }
  return best
}"""


def test_typing_keeps_the_reading_position_until_the_text_leaves_view(page):
    register(page, "e2e_sync_typing")
    create_doc(page, "Typing in the middle")
    put_source(page, "First page\n#pagebreak()\n#v(8cm)\nMiddle paragraph\n\n#pagebreak()\nLast page")
    still(page, n=1)
    page.locator("#cm .cm-line", has_text="Middle paragraph").click()
    page.keyboard.press("End")
    page.wait_for_function("() => document.querySelector('#preview').scrollTop > 100")
    still(page, n=2)
    # A reader left the active line slightly off center. Record every scroll, not just the final position.
    page.eval_on_selector("#preview", "pv => pv.scrollTop -= 75")
    still(page)
    page.eval_on_selector("#preview", """pv => {
      window.positions = [pv.scrollTop]
      pv.addEventListener('scroll', () => window.positions.push(pv.scrollTop))
    }""")
    page.keyboard.type(" and more text")
    page.wait_for_function("() => window.__pvText().includes('more text')", timeout=PREVIEW_TIMEOUT)
    still(page)
    page.keyboard.press("Enter")
    page.keyboard.press("Enter")
    still(page)
    page.keyboard.type("Another paragraph")
    page.wait_for_function("() => window.__pvText().includes('Another')", timeout=PREVIEW_TIMEOUT)
    still(page)
    positions = page.evaluate("window.positions")
    assert max(positions) - min(positions) <= 1, positions

    page.keyboard.insert_text(" #pagebreak() Furtheraway")
    page.wait_for_function("() => window.__pvText().includes('Furtheraway')", timeout=PREVIEW_TIMEOUT)
    page.wait_for_function("() => document.querySelector('#preview').scrollTop > window.positions[0] + 100")
    still(page, n=3)
    assert page.evaluate(VIS_PAGE) == 3


def test_outline_clicks_never_land_on_the_page_one_toc_and_scroll_stays_monotonic(page):
    register(page, "e2e_scroll_outline")
    create_doc(page, "Outline wrapped doc")
    put_source(page, OUTLINE_AND_WRAPPED)
    expect(page.locator("#preview .pvPage[data-done] canvas").first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#ol .pg")).to_have_count(3, timeout=PREVIEW_TIMEOUT)
    still(page)

    # Every sidebar outline click must land on the real heading page, never on page 1's #outline()
    rows = page.locator("#ol .doc")
    for idx, want_page in ((0, 2), (2, 4), (1, 3), (0, 2)):
        rows.nth(idx).click()
        page.wait_for_function("(want) => (" + VIS_PAGE + ")() === want", arg=want_page, timeout=15_000)
        still(page)
        assert page.evaluate(VIS_PAGE) == want_page

    # Scrolling the editor down from top to bottom must move the preview monotonically to the end
    page.evaluate("() => { document.querySelector('#cm .cm-scroller').scrollTop = 0; document.getElementById('preview').scrollTop = 0 }")
    still(page)
    ebox = page.locator("#cm .cm-scroller").bounding_box()
    assert ebox
    page.mouse.move(ebox["x"] + ebox["width"] / 2, ebox["y"] + ebox["height"] / 2)
    prev = 0
    for _ in range(10):
        before = page.locator("#cm .cm-scroller").evaluate("el => el.scrollTop")
        page.mouse.wheel(0, 250)
        page.wait_for_function("""before => {
          const ed = document.querySelector('#cm .cm-scroller')
          return ed.scrollTop > before || ed.scrollTop + ed.clientHeight >= ed.scrollHeight - 2
        }""", arg=before)
        still(page)
        cur = page.evaluate("() => document.getElementById('preview').scrollTop")
        assert cur >= prev - 2, f"editor scroll moved preview backwards: {prev} -> {cur}"
        prev = cur
        if page.locator("#cm .cm-scroller").evaluate("el => el.scrollTop + el.clientHeight >= el.scrollHeight - 2"):
            break
    page.wait_for_function("""() => {
      const pv = document.getElementById('preview')
      return pv.scrollTop > 0 && pv.scrollHeight - pv.clientHeight - pv.scrollTop < 2
    }""", timeout=5_000)


def test_asymmetric_repeated_headings_keep_page_one_anchored_and_click_every_page(page):
    register(page, "e2e_sync_scroll_asym")
    create_doc(page, "Asymmetric repeated doc")
    put_source(page, ASYMMETRIC_REPEATED)
    expect(page.locator("#preview .pvPage[data-done] canvas").first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#preview .pvPage")).to_have_count(4, timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#ol .pg")).to_have_count(9, timeout=PREVIEW_TIMEOUT)
    still(page)

    # Scrolling through page 1's source lines must keep the preview on page 1 (not race to pages 2..4)
    page.evaluate("() => { document.querySelector('#cm .cm-scroller').scrollTop = 0; document.getElementById('preview').scrollTop = 0 }")
    still(page)
    ebox = page.locator("#cm .cm-scroller").bounding_box()
    assert ebox
    page.mouse.move(ebox["x"] + ebox["width"] / 2, ebox["y"] + ebox["height"] / 2)
    page.mouse.wheel(0, 350)
    page.wait_for_function("() => document.querySelector('#cm .cm-scroller').scrollTop > 300")
    still(page)
    assert page.evaluate(VIS_PAGE) == 1, "scrolling page 1 source raced preview past page 1"

    # Every repeated '= Conclusion' in the outline must land on its exact PDF page
    rows = page.locator("#ol .doc")
    for idx in range(rows.count()):
        want = int(rows.nth(idx).locator(".pg").inner_text())
        rows.nth(idx).click()
        page.wait_for_function("(want) => (" + VIS_PAGE + ")() === want", arg=want, timeout=15_000)
        still(page)
        assert page.evaluate(VIS_PAGE) == want
