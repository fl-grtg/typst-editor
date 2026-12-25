"""Text on the preview pages: select, copy, comment, and selections shown live on the other side."""
import re

from playwright.sync_api import Page, expect

from e2e.helpers import open_project, put_file, register

MAIN = """#set page(width: 12cm, height: 9cm, header: [Annual sheet])
#let product = "Lumen"
= Report
The lamp #product saves energy in the harbour office.

#for city in ("Berlin", "Paris") [The team in #city measured twice. ]

- Replace all lamps

#include "chapter.typ"
"""
CHAPTER = "The staff noticed the difference at once."

# Screen box of a printed text, scrolled into view once: {x0, y0, x1, y1}.
_BOX = """([text, nth]) => {
  const P = window.__paper?.now()
  if (!P) return null
  const chars = [...text]; let i = -1
  for (let k = 0; k <= nth; k++) i = P.units.findIndex((_, j) => j > i && chars.every((c, n) => P.units[j + n]?.s === c))
  if (i < 0) return null
  const boxes = __paper.boxes(i, i + chars.length), pv = document.querySelector('#preview'), r = pv.getBoundingClientRect()
  let a = __paper.spot(boxes, false)
  if (a.top < r.top + 70 || a.bottom > r.bottom - 90) { pv.scrollTop += a.top - r.top - r.height / 2; a = __paper.spot(boxes, false) }
  const b = __paper.spot(boxes, true)
  return { x0: a.left, y0: (a.top + a.bottom) / 2, x1: b.right, y1: (b.top + b.bottom) / 2 }
}"""


def _box(page: Page, text: str, nth: int = 0) -> dict:
    page.wait_for_function("window.__pvIdle()")
    return page.wait_for_function(_BOX, arg=[text, nth]).json_value()


def _drag(page: Page, text: str, nth: int = 0, *, release: bool = True) -> str:
    box = _box(page, text, nth)
    page.mouse.move(box["x0"] + 0.5, box["y0"])
    page.mouse.down()
    page.mouse.move(box["x0"] + 8, box["y0"])
    page.mouse.move(box["x1"] - 0.3, box["y1"], steps=4)
    if release:
        page.mouse.up()
    return page.evaluate("window.__paper.text()")


def _marks(page: Page) -> list[str]:
    return page.evaluate("""() => __paper.marks.flatMap(m => m.places.map(o =>
        __paper.now().units.slice(o.from, o.to).map(u => u.s).join('')))""")


def _comment(page: Page, text: str) -> dict:
    page.click("#pvComment")
    expect(page.locator("#pvNew")).to_be_focused()
    page.keyboard.type(text)
    with page.expect_response(lambda r: r.url.endswith("/comments") and r.request.method == "POST") as sent:
        page.keyboard.press("Enter")
    assert sent.value.ok, sent.value.text()
    expect(page.locator("#pvCard")).to_be_hidden()
    data = sent.value.request.post_data_json
    assert data
    return data


def _project(page: Page) -> str:
    pid = page.request.post("/api/projects", data={"title": "Paper"}).json()["id"]
    assert page.request.post(f"/api/projects/{pid}/docs", data={"title": "Main", "content": MAIN}).ok
    assert put_file(page.request, pid, "chapter.typ", CHAPTER).ok
    return pid


def _open(page: Page) -> None:
    page.reload()
    page.wait_for_function("window.__booted === true")
    open_project(page, "Paper")
    page.wait_for_function("window.__paper.now()", timeout=60_000)


def test_select_copy_and_comment_on_the_page(ctx):
    ctx.grant_permissions(["clipboard-read", "clipboard-write"])
    page = ctx.new_page()
    register(page, "paper_solo")
    _project(page)
    _open(page)

    assert _drag(page, "lamp Lumen saves") == "lamp Lumen saves"
    page.keyboard.press("ControlOrMeta+c")
    page.wait_for_function("navigator.clipboard.readText().then(t => t === 'lamp Lumen saves')")
    expect(page.locator("#cm .cmPaperSel").first).to_be_visible()  # the same passage in the source
    sent = _comment(page, "Which one?")
    assert (sent["quote"], sent["anchor_quote"]) == ("lamp Lumen saves", "lamp #product saves")

    _drag(page, "team in Paris")  # the second copy a loop printed
    assert _comment(page, "Only here")["occurrence"] == 2
    _drag(page, "noticed the difference")  # text of another file
    assert _comment(page, "Really?")["path"] == "chapter.typ"
    expect(page.locator("#title")).to_have_text("chapter.typ")
    expect(page.locator("#tabs button.tab[aria-selected=true]")).to_have_attribute("title", "/chapter.typ")  # the editor followed

    wanted = ["lamp Lumen saves", "noticed the difference", "team in Paris"]
    page.wait_for_function("window.__paper.marks.length === 3")
    assert sorted(_marks(page)) == wanted
    page.reload()  # the app opens the same document again by itself
    page.wait_for_function("window.__booted === true && window.__paper?.now()", timeout=60_000)
    page.wait_for_function("window.__paper.marks.length === 3")
    assert sorted(_marks(page)) == wanted

    box = _box(page, "Paris")
    page.mouse.click(box["x0"] + 4, box["y0"])
    expect(page.locator("#pvCard")).to_contain_text("Only here")
    page.locator("#pvCard .acts button").first.click()  # done
    expect(page.locator("#pvCard")).to_be_hidden()
    page.wait_for_function("window.__paper.marks.length === 2")

    box = _box(page, "harbour")  # a double-click selects the word
    page.mouse.dblclick(box["x0"] + 4, box["y0"])
    assert page.evaluate("window.__paper.text()") == "harbour"
    expect(page.locator("#cm .cmPaperSel")).to_have_text("harbour")
    expect(page.locator("#preview")).to_be_focused()  # Ctrl+C copies the word


def test_a_typed_comment_stays_until_it_is_sent_or_closed(ctx):
    page = ctx.new_page()
    register(page, "paper_draft")
    _project(page)
    _open(page)
    _drag(page, "lamp Lumen")
    _comment(page, "Which one?")
    page.wait_for_function("window.__paper.marks.length === 1")

    _drag(page, "harbour office")
    page.click("#pvComment")
    page.keyboard.type("Not sent yet")
    box = _box(page, "lamp Lumen")  # above the card
    page.mouse.click(box["x0"] + 4, box["y0"])  # ends the selection
    page.wait_for_function("!window.__paper.sel && !window.__paper.took")
    page.mouse.click(box["x0"] + 4, box["y0"])  # on a mark
    expect(page.locator("#pvNew")).to_be_focused()
    expect(page.locator("#pvNew")).to_have_text("Not sent yet")
    page.evaluate("window.__paper.unmapped()")  # the emergency renderer took over
    expect(page.locator("#pvNew")).to_have_text("Not sent yet")
    page.locator("#pvCard .barActs button").click()
    expect(page.locator("#pvCard")).to_be_hidden()


def test_a_click_elsewhere_only_closes_the_comment(ctx):
    page = ctx.new_page()
    register(page, "paper_close")
    _project(page)
    _open(page)
    _drag(page, "lamp Lumen")
    _comment(page, "Which one?")
    page.wait_for_function("window.__paper.marks.length === 1")
    card, mark = page.locator("#pvCard"), page.locator("#preview .pvMark")
    clicks = page.evaluate("window.__pvClicks || 0")

    def press(text: str) -> None:
        box = _box(page, text)
        page.wait_for_function("!window.__paper.took")
        page.mouse.move(box["x0"] + 4, box["y0"])
        page.mouse.click(box["x0"] + 4, box["y0"])

    box = _box(page, "Report")
    page.mouse.move(box["x0"] + 4, box["y0"])
    expect(mark).not_to_have_class("pvMark hot")
    box = _box(page, "lamp Lumen")
    page.mouse.move(box["x0"] + 4, box["y0"])
    expect(mark).to_have_class("pvMark hot")
    expect(page.locator("#preview")).to_have_class(re.compile(r"\bonMark\b"))

    tip = page.locator(".pvTip")
    expect(tip).to_contain_text("paper_close")
    expect(tip).to_contain_text("Which one?")

    press("lamp Lumen")
    expect(card).to_contain_text("Which one?")
    expect(tip).to_be_hidden()
    press("Report")  # above the card
    expect(card).to_be_hidden()
    press("lamp Lumen")
    expect(card).to_be_visible()
    page.locator("#cm .cm-line").first.click()  # in the editor
    expect(card).to_be_hidden()

    _drag(page, "harbour office")  # a new comment without text goes the same way
    page.click("#pvComment")
    expect(page.locator("#pvNew")).to_be_focused()
    press("Report")
    expect(card).to_be_hidden()
    page.wait_for_function("!window.__paper.sel")
    assert page.evaluate("window.__pvClicks || 0") == clicks  # none of them jumped to the source

    press("Report")  # nothing is open any more: this one does
    page.wait_for_function("n => (window.__pvClicks || 0) > n", arg=clicks)


def test_an_unsent_reply_survives_the_end_of_its_comment(ctx):
    page = ctx.new_page()
    register(page, "paper_reply")
    _project(page)
    _open(page)
    _drag(page, "harbour office")
    _comment(page, "Which one?")
    page.wait_for_function("window.__paper.marks.length === 1")
    box = _box(page, "harbour")
    page.wait_for_function("!window.__paper.took")
    page.mouse.click(box["x0"] + 4, box["y0"])
    reply = page.locator("#pvCard [data-comment-input]")
    reply.click()
    page.keyboard.type("Not sent yet")
    page.locator("#pvCard .acts button").first.click()  # done, the mark goes
    page.wait_for_function("window.__paper.marks.length === 0")
    expect(reply).to_have_text("Not sent yet")
    reply.press("Enter")  # sent: nothing holds the card open any more
    expect(page.locator("#pvCard")).to_be_hidden()


def test_a_selection_opens_its_file_and_a_click_only_ends_it(ctx):
    page = ctx.new_page()
    register(page, "paper_files")
    _project(page)
    _open(page)
    tab, mark = page.locator("#tabs button.tab[aria-selected=true]"), page.locator("#cm .cmPaperSel")

    _drag(page, "noticed the difference")  # written in the included chapter
    expect(tab).to_have_attribute("title", "/chapter.typ")
    expect(mark).to_have_text("noticed the difference")
    assert page.evaluate("window.__paper.text()") == "noticed the difference"

    clicks, box = page.evaluate("window.__pvClicks || 0"), _box(page, "harbour")
    page.mouse.click(box["x0"] + 4, box["y0"])  # ends the selection, no jump to the source
    page.wait_for_function("!window.__paper.sel")
    expect(mark).to_have_count(0)
    expect(tab).to_have_attribute("title", "/chapter.typ")
    assert page.evaluate("window.__pvClicks || 0") == clicks

    start, end = _box(page, "Replace"), _box(page, "noticed")  # from the document into the chapter
    page.mouse.move(start["x0"] + 0.5, start["y0"])
    page.mouse.down()
    page.mouse.move(end["x1"] - 0.3, end["y1"], steps=4)
    page.mouse.up()
    expect(tab).not_to_have_attribute("title", "/chapter.typ")
    expect(mark.first).to_contain_text("Replace all lamps")
    expect(mark.last).to_contain_text("chapter.typ")

    head, goal = _box(page, "Annual"), _box(page, "saves energy")  # from the page header into the text
    page.mouse.move(head["x0"] + 0.5, head["y0"])
    page.mouse.down()
    page.mouse.move(goal["x1"] - 0.3, goal["y1"], steps=4)
    page.mouse.up()
    text = page.evaluate("window.__paper.text()")
    assert text.startswith("Annual sheet") and text.endswith("saves energy"), text


def test_the_header_leads_into_the_text_in_the_popped_out_window(ctx):
    page = ctx.new_page()
    register(page, "paper_popout")
    _project(page)
    _open(page)
    with ctx.expect_page() as opened:
        page.click("#pvWinBtn")
    window = opened.value
    page.wait_for_function("window.__pvIdle()")
    spots = """() => {
      const P = __paper.now(), at = text => P.units.findIndex((_, j) => [...text].every((c, n) => P.units[j + n]?.s === c))
      const a = __paper.spot(__paper.boxes(at('Annual'), at('Annual') + 6), false), b = __paper.spot(__paper.boxes(at('saves'), at('saves') + 5), true)
      return a && b && a.top > 0 ? [a.left + .5, (a.top + a.bottom) / 2, b.right - .3, (b.top + b.bottom) / 2] : null
    }"""
    x0, y0, x1, y1 = page.wait_for_function(spots).json_value()
    window.mouse.move(x0, y0)
    window.mouse.down()
    window.mouse.move(x1, y1, steps=4)
    window.mouse.up()
    text = page.evaluate("window.__paper.text()")
    assert text.startswith("Annual sheet") and text.endswith("Lumen saves"), text
    expect(page.locator("#cm .cmPaperSel").first).to_be_visible()
    window.mouse.click(x1, y1)
    page.wait_for_function("!window.__paper.sel")


def test_selections_show_live_on_the_other_side(browser, base_url):
    one, two = (browser.new_context(base_url=base_url, locale="en-US") for _ in range(2))
    try:
        alice, bob = one.new_page(), two.new_page()
        register(alice, "paper_alice")
        register(bob, "paper_bob")
        pid = _project(alice)
        assert alice.request.post(f"/api/projects/{pid}/members", data={"username": "paper_bob", "role": "editor"}).ok
        for page in (alice, bob):
            _open(page)
        alice.bring_to_front()
        _drag(alice, "harbour office", release=False)  # still dragging
        expect(alice.locator("#cm .cmPaperSel")).to_have_text("harbour office")
        expect(bob.locator("#cm .peerSel")).to_have_text("harbour office")
        expect(bob.locator("#preview .pvPeerName")).to_have_text("paper_alice")
        alice.mouse.up()

        line = alice.locator("#cm .cm-line", has_text="Replace all lamps")  # and from the editor to the pages
        line.dblclick(position={"x": 40, "y": 8})
        expect(alice.locator("#cm .cmPaperSel")).to_have_count(0)
        expect(alice.locator("#preview .pvSel")).to_have_count(1)
        expect(bob.locator("#preview .pvPeer")).to_have_count(1)
    finally:
        one.close()
        two.close()


def test_touch_hold_selects_a_word_and_a_handle_extends_it(browser, base_url):
    with browser.new_context(base_url=base_url, locale="en-US", is_mobile=True, has_touch=True,
                             viewport={"width": 390, "height": 780}) as context:
        page = context.new_page()
        register(page, "paper_touch")
        _project(page)
        page.reload()
        page.wait_for_function("window.__booted === true")
        page.locator(".wDocTile", has_text="Paper").tap()
        page.locator("#vRead").tap()
        page.wait_for_function("window.__paper.now()", timeout=60_000)
        session = context.new_cdp_session(page)

        def touch(kind: str, *at: float) -> None:
            session.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [{"x": at[0], "y": at[1]}] if at else []})

        box = _box(page, "energy")
        touch("touchStart", box["x0"] + 6, box["y0"])
        page.wait_for_function("window.__paper.text() === 'energy'")
        touch("touchEnd")
        expect(page.locator("#pvComment")).to_be_visible()
        grip, goal = page.locator('.pvGrip[data-end="1"]').bounding_box(), _box(page, "harbour")
        x, y = grip["x"] + 22, grip["y"] + 17
        touch("touchStart", x, y)
        for step in range(1, 7):
            touch("touchMove", x + (goal["x1"] - x) * step / 6, y + (goal["y1"] + 12 - y) * step / 6)
        touch("touchEnd")
        assert page.evaluate("window.__paper.text()") == "energy in the harbour"
        expect(page.locator("#pvComment")).to_be_visible()
