"""Presenting with two windows, the overview, the pen, a blank screen and the phone as remote."""
import re

from helpers import create_doc, open_project, put_source, register, register_api, wait_doc_sync
from playwright.sync_api import expect

# slide 1 has two steps, marked the way Touying and Polylux do it
DECK = """#set page(width: 320pt, height: 180pt, margin: 20pt)
#let step(n, s) = [
  #metadata((t: "NewSlide")) <pdfpc>
  #metadata((t: "Overlay", v: s)) <pdfpc>
  #metadata((t: "LogicalSlide", v: n)) <pdfpc>
]
#step(1, 0) = Alpha
#metadata[Greet *everyone*] <note>
#pagebreak()
#step(1, 1) = Alpha more
#pagebreak()
#step(2, 0) = Beta
#metadata((t: "Note", v: "Second note")) <pdfpc>
#pagebreak()
#step(3, 0) = Gamma"""
SHOWN = "n => { const p = [...document.querySelectorAll('#preview .pvPage')].filter(p => !p.hidden); return p.length === 1 && p[0].dataset.page === String(n) && !!p[0].dataset.done }"
DARK = "() => getComputedStyle(document.getElementById('presentCover')).backgroundColor === 'rgb(0, 0, 0)' && document.getElementById('presentCover').offsetHeight > 0"

REPLACE = "(el, s) => { const { view } = el.cmTile || el.cmView; view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: s } }) }"  # what a co-author does while the editor is hidden


def _deck(page, user, source=DECK, pages=4):
    register(page, user)
    create_doc(page, "Demo talk")
    put_source(page, source)
    expect(page.locator("#preview .pvPage")).to_have_count(pages, timeout=60_000)
    page.wait_for_function("window.__pvIdle()")
    page.click("#presentBtn")
    expect(page.locator("#presentBar")).to_be_attached()
    page.keyboard.press("Home")


def _audience(page):
    with page.expect_popup() as popped:
        page.keyboard.press("s")
    popup = popped.value
    popup.wait_for_function("() => document.body.classList.contains('present')")
    expect(page.locator("#presentAudience")).to_have_text("Full screen for the audience")
    return popup


def _stroke(page, box):
    page.mouse.move(box["x"] + box["width"] * .25, box["y"] + box["height"] * .5)
    page.mouse.down()
    page.mouse.move(box["x"] + box["width"] * .5, box["y"] + box["height"] * .6, steps=4)
    page.mouse.up()


def test_presenter_view_and_audience_stay_in_step(page):
    _deck(page, "e2e_talk1")
    popup = _audience(page)
    popup.wait_for_function(SHOWN, arg=1)
    popup.set_viewport_size({"width": 1600, "height": 1000})  # taller than this window: the slide fills it all the same
    popup.wait_for_function("() => { const r = document.querySelector('#preview .pvPage:not([hidden])').getBoundingClientRect(); return Math.abs(r.width - 1600) < 2 && Math.abs(r.top - (1000 - r.bottom)) < 2 }")
    expect(page.locator("#presentPlace")).to_have_text("Slide 1 of 3 · Step 1 of 2")
    expect(page.locator("#presentNotes")).to_have_text("Greet everyone")
    expect(page.locator("#presentNow canvas")).to_have_attribute("data-page", "1")
    expect(page.locator("#presentNextSlide canvas")).to_have_attribute("data-page", "2")
    expect(page.locator("#presentNextSlide h2")).to_have_text("Next step")

    popup.bring_to_front()
    popup.keyboard.press("o")  # keys pressed over there open the overview here
    popup.keyboard.press("Enter")
    expect(page.locator("#presentGrid")).to_have_count(0)
    page.keyboard.press("PageDown")
    popup.wait_for_function(SHOWN, arg=2)
    expect(page.locator("#presentNotes")).to_have_text("Greet everyone")  # a step without its own note
    popup.keyboard.press("ArrowRight")  # the audience's window has the focus now and then
    popup.wait_for_function(SHOWN, arg=3)
    expect(page.locator("#presentPlace")).to_have_text("Slide 2 of 3")
    expect(page.locator("#presentNotes")).to_have_text("Second note")
    expect(page.locator("#presentNow canvas")).to_have_attribute("data-page", "3")

    popup.mouse.move(500, 300)
    popup.click("#presentHint")
    popup.wait_for_function("() => !!document.fullscreenElement")
    expect(page.locator("#presentAudience")).to_be_hidden()  # nothing left to do
    popup.evaluate("() => document.exitFullscreen()")
    expect(page.locator("#presentAudience")).to_be_visible()

    page.set_viewport_size({"width": 1000, "height": 620})  # a smaller window: the slide shrinks with it
    page.wait_for_function("() => { const f = document.querySelector('#presentNow .pnFrame').getBoundingClientRect(), p = document.querySelector('#presentNow').getBoundingClientRect(); return f.left >= p.left && f.right <= p.right && f.top >= p.top && f.bottom <= p.bottom }")
    page.keyboard.press("b")
    popup.wait_for_function(DARK)
    expect(page.locator("#presentNow .pnBlank")).to_have_text("The audience sees black")
    page.keyboard.press("b")
    expect(popup.locator("#presentCover")).to_be_hidden()

    page.keyboard.press("t")
    expect(page.locator("#presentPause")).to_have_attribute("aria-label", "Start the timer")
    page.click("#presentReset")
    expect(page.locator("#presentClock")).to_have_text("0:00")

    # closing the audience's window keeps the talk going here, a new one shows the same slide
    popup.evaluate("window.close()")
    expect(page.locator("#presentAudience")).to_have_text("Open audience window")
    expect(page.locator("#presentPlace")).to_have_text("Slide 2 of 3")
    with page.expect_popup() as again:
        page.click("#presentAudience")
    again.value.wait_for_function(SHOWN, arg=3)
    with again.value.expect_event("close"):
        page.keyboard.press("Escape")
        page.keyboard.press("Escape")
    expect(page.locator("#presenter")).to_have_count(0)
    expect(page.locator("#vSplit")).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#preview .pvPage[data-done] canvas").first).to_be_visible()


def test_recompile_keeps_the_slide(page):
    _deck(page, "e2e_talk2")
    page.keyboard.press("End")
    expect(page.locator("#presentCount")).to_have_text("3 of 3")
    # a co-author's edit arrives over the live connection
    other = page.context.new_page()
    other.goto("/")
    open_project(other, "Demo talk")
    expect(other.locator("#title")).to_have_text("Demo talk")
    put_source(other, DECK + "\n#metadata[Fresh note] <note>\n#pagebreak()\n#step(4, 0) = Delta")
    expect(page.locator("#presentCount")).to_have_text("3 of 4", timeout=60_000)
    page.wait_for_function(SHOWN, arg=4)
    page.wait_for_function("window.Present.notes() === 'Fresh note'")
    other.close()


def test_overview_help_and_blocked_window(page):
    pages = "\n#pagebreak()\n".join(f"= Page {i}" for i in range(1, 61))
    _deck(page, "e2e_talk3", "#set page(width: 320pt, height: 180pt)\n" + pages, 60)
    box = page.locator("#presentBar").bounding_box()
    page.mouse.move(box["x"] + box["width"] - 12, box["y"] + box["height"] / 2)
    expect(page.locator("#presentBar")).to_have_class("near")  # the outer buttons are in reach, too
    page.keyboard.press("o")
    grid = page.locator("#presentGrid")
    expect(grid.locator("button")).to_have_count(60)
    expect(grid.locator("button").first).to_be_focused()
    expect(grid.locator("button canvas").first).to_be_visible()
    assert grid.locator("canvas").count() < 60, "far slides wait until they scroll near"
    page.keyboard.press("ArrowRight")
    page.keyboard.press("ArrowRight")
    page.keyboard.press("Enter")
    expect(grid).to_have_count(0)
    expect(page.locator("#presentCount")).to_have_text("3 of 60")
    page.keyboard.press("g")
    grid.locator("button").nth(49).click()
    expect(page.locator("#presentCount")).to_have_text("50 of 60")
    page.keyboard.press("o")
    page.keyboard.press("Escape")  # closes the overview, not the talk
    expect(grid).to_have_count(0)
    page.keyboard.press("?")
    expect(page.locator("#presentHelp")).to_contain_text("Laser pointer")
    page.keyboard.press("Escape")
    expect(page.locator("#presentHelp")).to_have_count(0)
    expect(page.locator("#presentBar")).to_be_attached()

    page.evaluate("window.open = () => null")
    page.keyboard.press("s")
    expect(page.locator("#toast")).to_contain_text("The browser blocked the audience window")
    expect(page.locator("#presentPlace")).to_have_text("Slide 50 of 60")  # the presenter view works without it
    page.keyboard.press("s")
    expect(page.locator("#presenter")).to_have_count(0)
    page.wait_for_function(SHOWN, arg=50)


def test_pen_and_laser_reach_the_audience(page):
    _deck(page, "e2e_talk4")
    popup = _audience(page)
    expect(page.locator("#presentNow canvas")).to_have_attribute("data-page", "1")
    page.keyboard.press("p")
    now = page.locator("#presentNow .pnFrame").bounding_box()
    _stroke(page, now)
    line = popup.locator("#presentStage polyline")
    expect(line).to_have_count(1)
    first = [float(v) for v in line.get_attribute("points").split()[0].split(",")]
    assert abs(first[0] - 250) < 5 and abs(first[1] - 281) < 5  # the same spot of the slide in both windows
    page.click("#presentPens [data-color='#1f6feb']")
    _stroke(page, now)
    expect(line).to_have_count(2)
    expect(line.last).to_have_attribute("stroke", "#1f6feb")
    page.keyboard.press("ControlOrMeta+z")
    expect(line).to_have_count(1)

    page.keyboard.press("End")  # drawings belong to their slide
    expect(line).to_have_count(0)
    page.keyboard.press("Home")
    expect(line).to_have_count(1)
    page.keyboard.press("e")
    expect(line).to_have_count(0)
    page.keyboard.press("u")
    expect(line).to_have_count(1)

    page.keyboard.press("l")
    expect(page.locator("#presentPen")).to_have_attribute("aria-pressed", "false")
    page.mouse.move(now["x"] + now["width"] / 2, now["y"] + now["height"] / 2)
    dot = popup.locator("#presentStage .talkDot")
    expect(dot).to_be_visible()
    expect(dot).to_have_attribute("style", re.compile(r"left: (49\.|50)"))
    page.keyboard.press("l")
    expect(dot).to_be_hidden()
    page.mouse.down()  # pressing without a tool points just as long
    expect(dot).to_be_visible()
    page.mouse.up()
    expect(dot).to_be_hidden()


def test_phone_remote(page, browser, base_url):
    _deck(page, "e2e_talk5")
    page.keyboard.press("p")
    page.keyboard.press("p")
    page.locator("#presentRemote").focus()
    page.keyboard.press("Enter")
    expect(page.locator("#presentLink code")).to_contain_text("/?remote")
    expect(page.locator("#presentLink .rmCode svg")).to_be_visible()

    with browser.new_context(base_url=base_url, viewport={"width": 390, "height": 780}, has_touch=True, is_mobile=True) as ctx:
        phone = ctx.new_page()
        phone.goto("/?remote")  # signed out: the usual sign-in comes first
        phone.fill("#u", "e2e_talk5")
        phone.fill("#p", "pass1234pass")
        phone.click("#go")
        expect(phone.locator("#remote .rpPlace")).to_have_text("1 / 3 · Step 1 of 2")
        expect(phone.locator("#remote .rpNotes")).to_have_text("Greet everyone")
        expect(phone.locator("#remote .rpPic")).to_have_attribute("src", re.compile("^data:image/jpeg"))
        expect(page.locator("#presentLink")).to_have_count(0)  # connected: the code leaves the screen
        phone.tap("#remoteNext")
        page.wait_for_function(SHOWN, arg=2)
        phone.tap("#remoteNext")
        expect(phone.locator("#remote .rpPlace")).to_have_text("2 / 3")
        expect(phone.locator("#remote .rpNotes")).to_have_text("Second note")
        phone.tap("#remoteBack")
        page.wait_for_function(SHOWN, arg=2)
        phone.tap("#remoteBlack")
        page.wait_for_function(DARK)
        expect(phone.locator("#remoteBlack")).to_have_attribute("aria-pressed", "true")

    with browser.new_context(base_url=base_url) as ctx:
        stranger = ctx.new_page()
        register(stranger, "e2e_talk5b")
        stranger.goto("/?remote")
        expect(stranger.locator("#remote")).to_contain_text("No presentation with a remote is running for e2e_talk5b")
        page.keyboard.press("Escape")
        page.wait_for_function("async () => (await fetch('/api/talk')).status === 404")


def test_touch_swipes_and_points(browser, base_url):
    with browser.new_context(base_url=base_url, viewport={"width": 390, "height": 780}, has_touch=True, is_mobile=True) as ctx:
        phone = ctx.new_page()
        register_api(phone, "e2e_talk6")
        assert phone.request.post("/api/docs/create", data={"title": "Demo talk", "content": DECK}).ok
        phone.goto("/")
        phone.locator(".wDocTile", has_text="Demo talk").tap()
        wait_doc_sync(phone)
        phone.tap("#vRead")
        expect(phone.locator("#preview .pvPage")).to_have_count(4, timeout=60_000)
        phone.wait_for_function("window.__pvIdle()")
        phone.evaluate("window.Present.enter()")
        expect(phone.locator("#presentCount")).to_have_text("1 of 31/2")
        expect(phone.locator("#presentPresenter")).to_be_hidden()  # one screen, no second window
        assert phone.evaluate("document.getElementById('presentBar').getBoundingClientRect().width <= innerWidth")
        cdp = ctx.new_cdp_session(phone)

        def touch(kind, x=None, y=390):
            cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [] if x is None else [{"x": x, "y": y}]})

        for kind, x in (("touchStart", 300), ("touchMove", 200), ("touchMove", 100), ("touchEnd", None)):
            touch(kind, x)
        phone.wait_for_function(SHOWN, arg=2)
        touch("touchStart", 250)
        dot = phone.locator("#presentStage .talkDot")
        expect(dot).to_be_visible()  # a resting finger points
        touch("touchMove", 100)
        touch("touchEnd")
        expect(dot).to_be_hidden()
        assert phone.evaluate("window.Present.page()") == 2, "pointing is no swipe"
        for kind, x in (("touchStart", 300), ("touchMove", 200), ("touchMove", 100), ("touchEnd", None)):
            touch(kind, x, 100)  # beside the slide, right after pointing
        phone.wait_for_function(SHOWN, arg=3)
        touch("touchStart", 250)
        expect(dot).to_be_visible()
        finger, palm = {"x": 250, "y": 390, "id": 0}, {"x": 60, "y": 100, "id": 1}
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [finger, palm]})
        # the palm leaves first: the protocol can only lift all fingers at once
        phone.evaluate("() => document.body.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [new Touch({ identifier: 1, target: document.body, clientX: 60, clientY: 100 })] }))")
        touch("touchEnd")
        assert phone.evaluate("window.Present.page()") == 3, "a palm is no swipe"


def test_a_talk_that_ended_does_not_come_back_on_the_phone(page):
    _deck(page, "e2e_talk7")
    held = []
    page.route("**/api/talk", lambda route: held.append(route) if route.request.method == "PUT" else route.continue_())
    with page.expect_request(lambda r: r.method == "PUT" and r.url.endswith("/api/talk")):
        page.locator("#presentRemote").focus()
        page.keyboard.press("Enter")
    with page.expect_response(lambda r: r.request.method == "DELETE"):
        page.evaluate("Present.exit()")
        page.evaluate("Present.isOn() && Present.exit()")
        expect(page.locator("#presentBar")).to_have_count(0)
    with page.expect_response(lambda r: r.request.method == "DELETE"):  # the late update is taken back
        held[0].continue_()
    assert page.request.get("/api/talk").status == 404


def test_a_narrow_window_keeps_the_audience(page):
    _deck(page, "e2e_talk8")
    popup = _audience(page)
    page.set_viewport_size({"width": 683, "height": 700})
    page.keyboard.press("End")
    popup.wait_for_function(SHOWN, arg=4)
    expect(page.locator("#presentPresenter")).to_be_visible()
    page.set_viewport_size({"width": 1280, "height": 720})
    page.keyboard.press("Home")
    popup.wait_for_function(SHOWN, arg=1)
    page.set_viewport_size({"width": 683, "height": 700})
    page.click("#presentExit")
    expect(page.locator("#mobileDock #viewSeg")).to_be_attached()  # the phone layout waited for the end of the talk


def test_an_accident_does_not_end_the_talk(page):
    _deck(page, "e2e_talk9")
    popup = _audience(page)
    page.keyboard.press("End")
    page.evaluate("() => { window.__same = true }")
    page.keyboard.press("F5")  # what many clickers send for "start"
    popup.keyboard.press("F5")
    page.bring_to_front()
    page.keyboard.press("Escape")
    expect(page.locator("#toast")).to_contain_text("Esc again")
    popup.wait_for_function(SHOWN, arg=4)
    assert page.evaluate("window.__same") is True
    page.keyboard.press("Escape")
    expect(page.locator("#presentBar")).to_have_count(0)
    page.click("#presentBtn")
    page.wait_for_function(SHOWN, arg=4)  # goes on where it stopped


def test_a_slide_missing_for_a_moment_comes_back(page):
    _deck(page, "e2e_talk10")
    page.keyboard.press("End")
    page.wait_for_function(SHOWN, arg=4)
    page.locator("#cm .cm-content").evaluate(REPLACE, DECK.split("#step(2, 0)")[0])
    page.wait_for_function("() => window.Present.pages() < 4", timeout=60_000)
    page.locator("#cm .cm-content").evaluate(REPLACE, DECK)
    page.wait_for_function("() => window.Present.pages() === 4", timeout=60_000)
    page.wait_for_function(SHOWN, arg=4)


def test_remote_works_again_after_the_connection_broke(page):
    _deck(page, "e2e_talk11")
    with page.expect_response(lambda r: r.request.method == "PUT" and r.url.endswith("/api/talk")) as put:
        page.locator("#presentRemote").focus()
        page.keyboard.press("Enter")
    talk = put.value.request.post_data_json["id"]
    page.route("**/api/events", lambda route: route.fulfill(status=502))
    with page.expect_response("**/api/events"):
        page.evaluate("dispatchEvent(new Event('online'))")  # connects anew
    with page.expect_response(lambda r: r.url.endswith("/api/events") and r.ok):
        page.unroute("**/api/events")
    assert page.request.post("/api/talk/command", data={"id": talk, "command": "next"}).ok
    page.wait_for_function(SHOWN, arg=2)
