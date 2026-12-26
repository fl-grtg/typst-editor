"""Interface size (Settings > Appearance): the app scales, everything still lands where it belongs."""

import pytest
from helpers import open_settings, preview_click, register_api, still, wait_doc_sync, wait_until
from playwright.sync_api import expect

WALK = "\n\n".join(f"Line {n} of the walk." for n in range(80))
SOURCE = f"= Start\n\n{WALK}\n\n= Harbour\n\n{WALK}"

# Header buttons and the title that cover each other or leave the window.
CLASHES = """() => {
  const all = [...document.querySelectorAll('header button, #title')].filter(e => e.offsetWidth && !e.closest('#docInfo') && getComputedStyle(e).visibility !== 'hidden')
  const box = e => e.getBoundingClientRect(), out = []
  for (const a of all) {
    const p = box(a)
    if (p.left < 0 || p.right > innerWidth) out.push(a.id + ' off screen')
    for (const b of all) if (a !== b && !a.contains(b) && !b.contains(a)) {
      const q = box(b)
      if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1) out.push(a.id + ' over ' + b.id)
    }
  }
  return out
}"""


def _open(page, user, size=150):
    register_api(page, user)
    assert page.request.post("/api/docs/create", data={"title": "Field notes", "content": SOURCE}).ok
    page.add_init_script(f"localStorage.typst_ui ||= '{size}'")
    page.goto("/")
    page.locator(".wDocTile", has_text="Field notes").click()
    wait_doc_sync(page)
    expect(page.locator("#cm .cm-content")).to_contain_text("Start")


@pytest.mark.parametrize("width,size", [(900, 100), (1100, 100), (1280, 150)])
def test_title_bar_keeps_the_title_and_its_buttons_apart(page, width, size):
    page.set_viewport_size({"width": width, "height": 720})
    _open(page, f"e2e_size_bar_{width}", size)
    expect(page.locator("#title")).to_have_text("Field notes")
    expect(page.locator("#title")).to_be_visible()
    page.wait_for_function("document.querySelector('#title').getBoundingClientRect().width > 60")
    page.wait_for_function("check => !eval(check)().length", arg=CLASHES)


def test_size_is_applied_on_release_and_survives_a_reload(page):
    page.set_viewport_size({"width": 1280, "height": 720})
    _open(page, "e2e_size_reload", 100)
    bar = "document.querySelector('header').getBoundingClientRect().height"
    before = page.evaluate(bar)
    # The account data arrives in the middle of the drag. It redraws the settings, but not the slider under the pointer.
    held, dragging = [], []
    page.route("**/api/sessions", lambda route: route.continue_() if dragging else held.append(route))
    open_settings(page).locator('.setNavItem[data-category="appearance"]').click()
    slider = page.locator("#uiSizeSet")
    wait_until(page, lambda: held, "the session list request")
    # measured in one step in the page: other data may redraw the row right now
    box = page.evaluate("document.querySelector('#uiSizeSet').getBoundingClientRect().toJSON()")
    page.mouse.move(box["x"] + box["width"] / 3, box["y"] + box["height"] / 2)
    page.mouse.down()
    page.mouse.move(box["x"] + box["width"] + 20, box["y"] + box["height"] / 2, steps=3)
    dragging.append(True)
    with page.expect_response("**/api/sessions"):
        for route in held:
            route.continue_()
    value = page.locator("#setPop .settingRange", has=slider).locator(".val")
    expect(value).to_have_text("150 %")
    assert page.evaluate(bar) == before  # still dragging: only the number follows
    page.mouse.up()
    page.wait_for_function(f"Math.abs({bar} - {before * 1.5}) < 1")
    expect(slider).to_be_in_viewport()
    expect(page.locator("#setPop .sTop button").last).to_be_in_viewport()
    page.reload()
    page.wait_for_function(f"Math.abs({bar} - {before * 1.5}) < 1")
    page.wait_for_function("matchMedia('(max-width: 1100px)').matches === false && document.querySelector('#menuMore').offsetWidth > 0")  # 1280 px show what 853 px show at 100 %


def test_completion_list_opens_at_the_cursor(page):
    page.set_viewport_size({"width": 1280, "height": 720})
    _open(page, "e2e_size_complete")
    page.locator("#cm .cm-line", has_text="Line 2 of").first.click()
    page.keyboard.press("End")
    page.keyboard.type(" #te")
    expect(page.locator(".cm-tooltip-autocomplete li").first).to_be_visible()
    page.wait_for_function("""() => {
      const list = document.querySelector('.cm-tooltip-autocomplete').getBoundingClientRect(), caret = document.querySelector('#cm .cm-cursor-primary').getBoundingClientRect()
      return Math.abs(list.left - caret.left) < 60 && Math.min(Math.abs(list.top - caret.bottom), Math.abs(caret.top - list.bottom)) < 12
    }""")


def test_outline_and_preview_jumps_land_on_the_heading(page):
    page.set_viewport_size({"width": 1280, "height": 720})
    _open(page, "e2e_size_jump")
    still(page, n=1)
    page.locator("#ol .doc", has_text="Harbour").click()
    seen = """() => {
      const line = [...document.querySelectorAll('#cm .cm-line')].find(l => l.textContent === '= Harbour'), r = line?.getBoundingClientRect(), s = document.querySelector('#cm .cm-scroller').getBoundingClientRect()
      return !!r && r.top >= s.top && r.bottom <= s.bottom
    }"""
    page.wait_for_function(seen)
    still(page, "#cm .cm-scroller")
    assert page.evaluate(seen)
    # and back from the page: a click on the printed first heading
    preview_click(page, 1, .15, .095)
    page.wait_for_function("""() => {
      const line = [...document.querySelectorAll('#cm .cm-line')].find(l => l.textContent === '= Start'), s = document.querySelector('#cm .cm-scroller').getBoundingClientRect(), r = line?.getBoundingClientRect()
      return !!r && r.top >= s.top - 1 && r.bottom <= s.bottom
    }""")


def test_phone_menu_and_view_switch_stay_on_screen(browser, base_url):
    with browser.new_context(base_url=base_url, locale="en-US", is_mobile=True, has_touch=True, viewport={"width": 360, "height": 740}) as context:
        page = context.new_page()
        _open(page, "e2e_size_phone")
        for view in ("vSplit", "vRead", "vEdit"):
            page.locator(f"#mobileDock #{view}").tap()
            expect(page.locator(f"#{view}")).to_have_attribute("aria-pressed", "true")
            expect(page.locator(f"#mobileDock #{view}")).to_be_in_viewport(ratio=1)
        assert page.evaluate("innerWidth") == 360  # wider content would widen the page and pass for an open keyboard
        page.locator("#menuMore").tap()
        expect(page.locator("#menu .sheetHeader")).to_be_in_viewport(ratio=1)
        page.wait_for_function("() => { const r = document.querySelector('#menu').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1 }")
