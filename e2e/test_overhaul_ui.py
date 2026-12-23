"""Overhaul UI track: tab save races, tab-bar keyboard UI, presentation mode.

test_ui_save_failure_blocks_switch_and_keeps_dirty: a failing file-tab save
    must block the tab switch (flushTab -> False), keep the dirty text, and
    show the error instead of discarding it. After the backend recovers the
    switch succeeds and the dirty text survived.
test_ui_rapid_tab_switch_keeps_newest: two fast switches with a slow first
    fetch must leave the newest tab's text in the editor (generation guard:
    late responses never write into a newer tab).
test_ui_presentation_enter_navigate_exit: Present.enter shows one page at a
    time with a counter, arrows move, Escape exits and restores split view.
test_ui_tabs_roving_focus_and_mobile: desktop roving tabindex + arrows/Enter,
    labels not clipped, and a usable tab bar on a small viewport.
test_ui_toast_stack_bottom_right: stacked toasts sit bottom-right with action and close.
"""
import re

from helpers import create_doc, put_file, register, register_api, type_source, wait_doc_sync
from playwright.sync_api import expect

PREVIEW_TIMEOUT = 60_000


def _css_px(value):
    match = re.search(r"(-?\d+(?:\.\d+)?)px", value)
    assert match, value
    return float(match.group(1))


def _new_file_tab(page, name, content=""):
    pid = next(d['project_id'] for d in page.request.get('/api/docs').json()['own'] if d['title'].startswith('UI '))
    response = put_file(page.request, pid, name + '.typ', content)
    assert response.ok, response.text()
    page.locator('aside .doc.sub .t').filter(has_text=name + '.typ').click()  # tabs only list what was opened
    tab = page.locator('#tabs button.tab').filter(has_text=name + '.typ')
    expect(tab).to_be_visible()
    expect(tab).to_have_attribute('aria-selected', 'true')


def _wait_saved(page):
    expect(page.locator("#save")).to_contain_text("Saved", timeout=10_000)


def _wait_toasts_settled(page):
    page.evaluate("""async () => {
      const items = () => [...document.querySelectorAll('#toast .toast')]
      if (!items().length) throw new Error('no toasts')
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      for (let i = 0; i < 120; i++) {
        const settled = items().every(n => {
          const cs = getComputedStyle(n)
          return cs.opacity === '1' && cs.transform === 'none'
            && n.getAnimations().every(a => a.playState !== 'running' && a.playState !== 'pending')
        })
        if (settled) return
        await new Promise(r => requestAnimationFrame(r))
      }
      throw new Error('toasts did not settle')
    }""")


def _assert_shadow_fits_padding(layout):
    shadow = layout.get("shadow", "")
    assert shadow and shadow != "none", layout
    extents = re.findall(
        r"(-?\d+(?:\.\d+)?)px\s+(-?\d+(?:\.\d+)?)px\s+(-?\d+(?:\.\d+)?)px(?:\s+(-?\d+(?:\.\d+)?)px)?",
        shadow,
    )
    assert extents, layout
    for x, y, blur, spread in extents:
        x, y, blur = float(x), float(y), float(blur)
        grow = blur + max(float(spread or 0), 0)
        host = layout["host"]
        assert x + grow <= host["padRight"] + 0.5, layout
        assert -x + grow <= host["padLeft"] + 0.5, layout
        assert y + grow <= host["padBottom"] + 0.5, layout
        assert -y + grow <= host["padTop"] + 0.5, layout


def _assert_keyboard_toast_geometry(layout):
    clearance = _css_px(layout["clearance"])
    assert abs(layout["cardBottom"] - (layout["visibleHeight"] - clearance)) <= 2, layout
    assert abs(
        layout["maxHeight"] - (
            layout["visibleHeight"] - clearance - _css_px(layout["topClearance"])
            + layout["padTop"] + layout["padBottom"]
        )
    ) <= 2, layout
    assert layout["hostTop"] + layout["padTop"] >= 0, layout
    assert abs(layout["cardRight"] - (layout["hostRight"] - layout["padRight"])) <= 1.5, layout
    assert abs(layout["hostRight"] - layout["vw"]) <= 0.5, layout


def test_ui_save_failure_blocks_switch_and_keeps_dirty(page):
    page.route_web_socket("**/ws/file/**", lambda ws: ws.close(code=4403))  # no live room: the tabs save through the REST fallback
    register(page, "e2e_ui_tabsave")
    create_doc(page, "UI tabsave doc")
    _new_file_tab(page, "afile")
    type_source(page, "AAA one")
    _wait_saved(page)
    _new_file_tab(page, "bfile")
    type_source(page, "BBB two")
    _wait_saved(page)

    def _fail(route):
        if route.request.method == "PUT":
            route.fulfill(status=500, content_type="application/json", body='{"detail":"boom"}')
        else:
            route.continue_()

    page.route("**/api/projects/**/files/**", _fail)
    try:
        type_source(page, "BBB two plus dirty")
        page.locator("#tabs button.tab", has_text="afile.typ").click()
        # blocked: still on bfile, dirty text intact, error shown, nothing lost
        expect(page.locator("#tabs button.tab", has_text="bfile.typ")).to_have_attribute("aria-selected", "true")
        expect(page.locator("#cm .cm-content")).to_contain_text("plus dirty")
        expect(page.locator("#save")).to_contain_text("Error", timeout=10_000)
        expect(page.locator("#toast")).to_be_visible()
        expect(page.locator("#toast")).to_contain_text("bfile.typ")
    finally:
        page.unroute("**/api/projects/**/files/**", _fail)
    # recovered: switch works and the dirty text survived the blocked attempt
    page.locator("#tabs button.tab", has_text="afile.typ").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("AAA one")
    page.locator("#tabs button.tab", has_text="bfile.typ").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("plus dirty")


def test_ui_rapid_tab_switch_keeps_newest(page):
    page.route_web_socket("**/ws/file/**", lambda ws: ws.close(code=4403))  # exercise the REST read, not a live room
    register(page, "e2e_ui_tabrace")
    create_doc(page, "UI tabrace doc")
    _new_file_tab(page, "afile", "AAA one")
    _new_file_tab(page, "bfile", "BBB two")
    page.locator("#tabs button.tab").first.click()
    expect(page.locator("#tabs button.tab").first).to_have_attribute("aria-selected", "true")

    # Hold the first response until B is visible, then await the actual switch handler.
    page.wait_for_function("window.__pvIdle()")
    pending = []
    page.route("**/files/afile.typ", lambda route: pending.append(route), times=1)
    a = page.locator("#tabs button.tab", has_text="afile.typ")
    b = page.locator("#tabs button.tab", has_text="bfile.typ")
    with page.expect_request("**/files/afile.typ"):
        a.evaluate("el => { window.firstSwitch = el.onclick() }")
    b.click()
    expect(page.locator("#cm .cm-content")).to_contain_text("BBB two")
    with page.expect_response("**/files/afile.typ") as late:
        pending[0].continue_()
    assert late.value.ok and late.value.text() == "AAA one"
    assert page.evaluate("window.firstSwitch") is False
    expect(b).to_have_attribute("aria-selected", "true")
    expect(page.locator("#cm .cm-content")).to_contain_text("BBB two")
    expect(page.locator("#cm .cm-content")).not_to_contain_text("AAA one")


def test_ui_presentation_enter_navigate_exit(page):
    register(page, "e2e_ui_present")
    create_doc(page, "UI present doc")
    type_source(page, "= P1\n\n#pagebreak()\n\n= P2")
    # The initial one-page preview can still be visible while the slides compile.
    expect(page.locator("#preview .pvPage")).to_have_count(2, timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#preview .pvPage[data-done] canvas").first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    assert page.evaluate("window.Present.pages()") == 2
    # cursor follow may have scrolled the preview to page 2 (the cursor sits on "= P2"); the presentation starts at the first visible page
    page.evaluate("() => { const pv = document.getElementById('preview'); pv.scrollTop = 0 }")
    assert page.evaluate("window.Present.enter()") is True
    expect(page.locator("body")).to_have_class(re.compile(r"\bpresent\b"))
    expect(page.locator("#presentBar")).to_be_visible()
    expect(page.locator("#presentBar")).to_have_attribute("role", "toolbar")
    expect(page.locator("#presentCount")).to_have_text("1 of 2")
    page.keyboard.press("ArrowRight")
    expect(page.locator("#presentCount")).to_have_text("2 of 2")
    page.keyboard.press("ArrowLeft")
    expect(page.locator("#presentCount")).to_have_text("1 of 2")
    page.keyboard.press("Escape")
    expect(page.locator("body")).not_to_have_class(re.compile(r"\bpresent\b"))
    expect(page.locator("#presentBar")).to_be_hidden()
    expect(page.locator("#vSplit")).to_have_class(re.compile(r"\bon\b"))
    page.click("#presentBtn")
    expect(page.locator("#presentBar")).to_be_visible()
    page.mouse.move(640, 710)
    page.locator("#presentExit").focus()
    page.click("#presentExit")
    expect(page.locator("#presentBar")).not_to_be_visible()


def test_ui_tabs_roving_focus_and_mobile(page):
    register(page, "e2e_ui_tabs")
    create_doc(page, "UI tabs doc")
    _new_file_tab(page, "afile")
    tabs = page.locator("#tabs button.tab")
    # roving tabindex: only the selected tab is in the tab order
    expect(tabs.nth(1)).to_have_attribute("tabindex", "0")
    expect(tabs.nth(0)).to_have_attribute("tabindex", "-1")
    tabs.nth(1).focus()
    page.keyboard.press("ArrowLeft")
    expect(tabs.nth(0)).to_be_focused()
    page.keyboard.press("Enter")  # native activation switches back to main
    expect(tabs.nth(0)).to_have_attribute("aria-selected", "true")
    # labels not clipped (line box fits the glyphs, descenders included)
    box = page.evaluate(
        "() => { const n = document.querySelector('#tabs .tn');"
        " const cs = getComputedStyle(n);"
        " return { lh: parseFloat(cs.lineHeight), fs: parseFloat(cs.fontSize) }; }"
    )
    assert box["lh"] >= box["fs"], f"tab label line-height clips descenders: {box}"
    # small viewport: bar stays usable, touch-size tabs, delete affordance visible
    page.set_viewport_size({"width": 390, "height": 844})
    expect(page.locator("#tabs")).to_be_visible()
    h = page.evaluate("() => document.querySelector('#tabs button.tab').getBoundingClientRect().height")
    assert h >= 40, f"mobile tab hit target too small: {h}"
    page.locator("#tabs button.tab", has_text="afile.typ").click()
    expect(page.locator("#tabs .tabw.on button.tx")).to_be_visible()


def test_ui_toast_stack_bottom_right(page):
    register(page, "e2e_toaststack")
    create_doc(page, "UI toast doc")
    page.evaluate("""() => {
      window.__toastAction = 0
      window.__toastAnnouncements = []
      const live = document.getElementById('toastLiveAssertive')
      new MutationObserver(() => {
        const text = live.textContent
        if (text && window.__toastAnnouncements[window.__toastAnnouncements.length - 1] !== text) window.__toastAnnouncements.push(text)
      }).observe(live, { childList: true, characterData: true, subtree: true })
      window.toast({
        title: 'Sync complete',
        description: 'All files are up to date',
        type: 'success',
        action: { label: 'View', onClick: () => { window.__toastAction += 1 } },
        duration: 0,
      })
      window.toast({ title: 'Could not save', description: 'Check your connection and try again.', kind: 'error', duration: 0 })
    }""")
    expect(page.locator("#toast .toast")).to_have_count(2)
    expect(page.locator("#toast")).to_contain_text("Sync complete")
    expect(page.locator("#toast")).to_contain_text("Check your connection and try again.")
    _wait_toasts_settled(page)
    expect(page.locator("#toastLiveAssertive")).to_have_text("Could not save. Check your connection and try again.")
    assert page.evaluate("window.__toastAnnouncements") == [
        "Sync complete. All files are up to date. Action: View",
        "Could not save. Check your connection and try again.",
    ]
    live = page.evaluate("""() => {
      const polite = document.getElementById('toastLivePolite')
      const assertive = document.getElementById('toastLiveAssertive')
      return {
        polite: { role: polite.getAttribute('role'), live: polite.getAttribute('aria-live'), text: polite.textContent },
        assertive: { role: assertive.getAttribute('role'), live: assertive.getAttribute('aria-live') },
      }
    }""")
    assert live["polite"] == {"role": "status", "live": "polite", "text": ""}, live
    assert live["assertive"] == {"role": "alert", "live": "assertive"}, live
    layout = page.evaluate("""() => {
      const hostEl = document.getElementById('toast')
      const host = hostEl.getBoundingClientRect(), cs = getComputedStyle(hostEl)
      return {
        vw: innerWidth, vh: innerHeight, bodyClass: document.body.className,
        host: {
          top: host.top, right: host.right, bottom: host.bottom, width: host.width,
          padLeft: parseFloat(cs.paddingLeft), padRight: parseFloat(cs.paddingRight),
          padTop: parseFloat(cs.paddingTop), padBottom: parseFloat(cs.paddingBottom),
        },
        css: {
          maxHeight: parseFloat(cs.maxHeight),
          bottom: cs.getPropertyValue('--toast-bottom'),
          clearance: cs.getPropertyValue('--toast-clearance'),
          topClearance: cs.getPropertyValue('--toast-top-clearance'),
          maxWidth: cs.getPropertyValue('--toast-width'),
        },
        shadow: getComputedStyle(hostEl.querySelector('.toast')).boxShadow,
        items: [...document.querySelectorAll('#toast .toast')].map(n => {
          const r = n.getBoundingClientRect()
          return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width }
        }),
      }
    }""")
    first, second = layout["items"]
    host = layout["host"]
    css = layout["css"]
    # Cards keep their visual insets while the host leaves room for the card shadow.
    assert abs(layout["vw"] - second["right"] - host["padRight"]) <= 1.5, layout
    assert abs(layout["vh"] - second["bottom"] - _css_px(css["bottom"])) <= 1.5, layout
    assert abs(host["right"] - layout["vw"]) <= 0.5, layout
    assert abs(host["padLeft"] - host["padRight"]) <= 0.5, layout
    assert abs(host["padTop"] - host["padBottom"]) <= 0.5, layout
    assert host["padLeft"] > 0 and host["padTop"] > 0, layout
    assert abs(css["maxHeight"] - (layout["vh"] - _css_px(css["clearance"]) - _css_px(css["topClearance"]) + host["padTop"] + host["padBottom"])) <= 2, layout
    _assert_shadow_fits_padding(layout)
    assert abs(first["right"] - second["right"]) <= 1
    assert abs(first["x"] - second["x"]) <= 1
    assert second["y"] > first["y"]
    assert second["y"] - first["bottom"] >= 4
    assert first["width"] <= _css_px(css["maxWidth"]) + 0.5
    action_context = page.evaluate("""() => {
      const button = document.querySelector('#toast .toastAction')
      const ids = (button.getAttribute('aria-describedby') || '').split(/\\s+/).filter(Boolean)
      return ids.map(id => {
        const node = document.getElementById(id)
        return { id, text: node ? node.textContent : null }
      })
    }""")
    assert [entry["text"] for entry in action_context] == ["Sync complete", "All files are up to date"], action_context
    page.locator("#toast .toastAction").click()
    assert page.evaluate("window.__toastAction") == 1
    expect(page.locator("#toast .toast")).to_have_count(1)
    expect(page.locator("#toast")).to_contain_text("Could not save")
    page.locator("#toast .toastClose").click()
    expect(page.locator("#toast .toast")).to_have_count(0)
    expect(page.locator("#toast")).to_be_hidden()


def test_ui_toast_focus_restore(page):
    register(page, "e2e_toastfocus")
    create_doc(page, "UI toast focus doc")

    # Closing a focused toast returns focus to the element that had it before.
    page.evaluate("""() => {
      const editor = document.querySelector('#cm .cm-content') || document.querySelector('#cm')
      editor.focus()
      window.toast({ title: 'Focus returns', close: true, duration: 0 })
    }""")
    page.locator("#toast .toastClose").focus()
    page.keyboard.press("Enter")
    expect(page.locator("#toast .toast")).to_have_count(0)
    assert page.evaluate("""() => document.activeElement === (document.querySelector('#cm .cm-content') || document.querySelector('#cm'))""")

    # Pointer clicks skip focus restoration, even when the previous target is gone.
    page.evaluate("""() => {
      const target = document.createElement('button')
      target.id = 'toastFocusTarget'
      document.body.appendChild(target)
      target.focus()
      window.toast({ title: 'Pointer closes', close: true, duration: 0 })
      target.remove()
    }""")
    page.locator("#toast .toastClose").click()
    expect(page.locator("#toast .toast")).to_have_count(0)
    assert page.evaluate("() => document.activeElement === document.body")

    # Keyboard dismissal with a disconnected return target falls back to the editor.
    page.evaluate("""() => {
      const target = document.createElement('button')
      target.id = 'toastDetachedTarget'
      document.body.appendChild(target)
      target.focus()
      window.toast({ title: 'Detached keyboard', close: true, duration: 0 })
      target.remove()
    }""")
    page.locator("#toast .toastClose").focus()
    page.keyboard.press("Enter")
    expect(page.locator("#toast .toast")).to_have_count(0)
    assert page.evaluate("""() => document.activeElement === (document.querySelector('#cm .cm-content') || document.querySelector('#cm'))""")

    # Removing a focused toast hands focus to a button on the remaining toast.
    page.evaluate("""() => {
      window.toast({ title: 'First persistent', duration: 0 })
      window.toast({ title: 'Second persistent', duration: 0 })
    }""")
    closes = page.locator("#toast .toastClose")
    expect(closes).to_have_count(2)
    closes.nth(0).focus()
    page.keyboard.press("Enter")
    expect(page.locator("#toast .toast")).to_have_count(1)
    assert page.evaluate("() => document.activeElement === document.querySelector('#toast .toast .toastClose')")
    page.locator("#toast .toastClose").click()
    expect(page.locator("#toast .toast")).to_have_count(0)

    # A toast created while focus is already inside the stack keeps the external return target.
    page.evaluate("""() => {
      const target = document.createElement('button')
      target.id = 'toastReturnTarget'
      target.textContent = 'Return target'
      document.body.appendChild(target)
      target.focus()
      window.toast({ title: 'Chained first', close: true, duration: 0 })
    }""")
    closes = page.locator("#toast .toastClose")
    expect(closes).to_have_count(1)
    closes.nth(0).focus()
    page.evaluate("() => window.toast({ title: 'Chained second', close: true, duration: 0 })")
    expect(closes).to_have_count(2)
    page.keyboard.press("Tab")
    assert page.evaluate("() => document.activeElement === document.querySelectorAll('#toast .toastClose')[1]")
    page.evaluate("() => document.querySelector('#toast .toast .toastClose').click()")
    expect(page.locator("#toast .toast")).to_have_count(1)
    assert page.evaluate("() => document.activeElement === document.querySelector('#toast .toastClose')")
    page.keyboard.press("Enter")
    expect(page.locator("#toast .toast")).to_have_count(0)
    assert page.evaluate("() => document.activeElement === document.getElementById('toastReturnTarget')")


def test_ui_toast_welcome_keyboard_mobile(browser, base_url):
    with browser.new_context(base_url=base_url, locale="en-US", is_mobile=True, has_touch=True,
                             viewport={"width": 390, "height": 844}) as ctx:
        page = ctx.new_page()
        register_api(page, "e2e_toastwelcome")
        page.goto("/")
        page.wait_for_function("window.__booted === true")
        expect(page.locator("#welcome")).to_be_visible()
        expect(page.locator("body")).to_have_class(re.compile(r"\bwelcome\b"))
        page.evaluate("() => window.toast({ title: 'Welcome notice', description: 'Still visible above the keyboard', duration: 0 })")
        expect(page.locator("#toast .toast")).to_have_count(1)
        _wait_toasts_settled(page)
        base = page.evaluate("""() => {
          const hostEl = document.getElementById('toast')
          const host = hostEl.getBoundingClientRect(), cs = getComputedStyle(hostEl)
          const last = hostEl.querySelector('.toast:last-child').getBoundingClientRect()
          return {
            vw: innerWidth, vh: innerHeight, hostRight: host.right, padRight: parseFloat(cs.paddingRight),
            cardRight: last.right, cardBottom: last.bottom, bottom: cs.getPropertyValue('--toast-bottom'),
          }
        }""")
        assert abs(base["vh"] - base["cardBottom"] - _css_px(base["bottom"])) <= 1.5, base
        assert abs(base["cardRight"] - (base["hostRight"] - base["padRight"])) <= 1.5, base
        assert abs(base["hostRight"] - base["vw"]) <= 0.5, base
        page.evaluate("""() => {
          Object.defineProperty(visualViewport, 'height', { value: 350, configurable: true })
          visualViewport.dispatchEvent(new Event('resize'))
        }""")
        page.wait_for_function("() => document.body.classList.contains('keyboard')")
        expect(page.locator("#welcome")).to_be_visible()
        welcome = page.evaluate("""() => {
          const hostEl = document.getElementById('toast'), host = hostEl.getBoundingClientRect(), cs = getComputedStyle(hostEl)
          hostEl.scrollTop = hostEl.scrollHeight
          const last = hostEl.querySelector('.toast:last-child').getBoundingClientRect()
          return {
            vw: innerWidth, visibleHeight: visualViewport.height, hostTop: host.top, hostRight: host.right, maxHeight: parseFloat(cs.maxHeight),
            clearance: cs.getPropertyValue('--toast-clearance'), topClearance: cs.getPropertyValue('--toast-top-clearance'),
            padRight: parseFloat(cs.paddingRight), padTop: parseFloat(cs.paddingTop), padBottom: parseFloat(cs.paddingBottom),
            cardRight: last.right, cardBottom: last.bottom,
          }
        }""")
        _assert_keyboard_toast_geometry(welcome)


def test_ui_toast_welcome_landscape_mobile(browser, base_url):
    with browser.new_context(base_url=base_url, locale="en-US", is_mobile=True, has_touch=True,
                             viewport={"width": 844, "height": 390}) as ctx:
        page = ctx.new_page()
        register_api(page, "e2e_toastwelcomewide")
        page.goto("/")
        page.wait_for_function("window.__booted === true")
        expect(page.locator("#welcome")).to_be_visible()
        page.evaluate("() => window.toast({ title: 'Landscape welcome', description: 'Keeps the base inset', duration: 0 })")
        expect(page.locator("#toast .toast")).to_have_count(1)
        _wait_toasts_settled(page)
        layout = page.evaluate("""() => {
          const hostEl = document.getElementById('toast'), host = hostEl.getBoundingClientRect(), cs = getComputedStyle(hostEl)
          const last = hostEl.querySelector('.toast').getBoundingClientRect()
          return {
            vw: innerWidth, vh: innerHeight, hostRight: host.right, maxHeight: parseFloat(cs.maxHeight),
            bottom: cs.getPropertyValue('--toast-bottom'), clearance: cs.getPropertyValue('--toast-clearance'),
            topClearance: cs.getPropertyValue('--toast-top-clearance'),
            padRight: parseFloat(cs.paddingRight), padTop: parseFloat(cs.paddingTop), padBottom: parseFloat(cs.paddingBottom),
            cardRight: last.right, cardBottom: last.bottom,
          }
        }""")
        assert abs(layout["vh"] - layout["cardBottom"] - _css_px(layout["bottom"])) <= 1.5, layout
        assert abs(layout["cardRight"] - (layout["hostRight"] - layout["padRight"])) <= 1.5, layout
        assert abs(layout["hostRight"] - layout["vw"]) <= 0.5, layout
        assert abs(layout["maxHeight"] - (layout["vh"] - _css_px(layout["clearance"]) - _css_px(layout["topClearance"]) + layout["padTop"] + layout["padBottom"])) <= 2, layout


def test_ui_toast_mobile_layout(browser, base_url):
    with browser.new_context(base_url=base_url, locale="en-US", is_mobile=True, has_touch=True,
                             viewport={"width": 390, "height": 844}) as ctx:
        page = ctx.new_page()
        register_api(page, "e2e_toastmobile")
        doc = page.request.post("/api/docs/create", data={"title": "UI toast mobile", "content": "= Mobile\n\nBody"})
        assert doc.ok, doc.text()
        page.goto("/")
        page.locator(".wDocTile", has_text="UI toast mobile").tap()
        wait_doc_sync(page)
        expect(page.locator("#cm .cm-content")).to_contain_text("Body")
        page.evaluate("""() => {
          for (const [i, type] of ['success', 'error', 'warning', 'info'].entries()) {
            window.toast({
              title: 'Sync message ' + (i + 1),
              description: 'A longer description for toast number ' + (i + 1),
              type,
              action: i === 0 ? { label: 'View', onClick: () => {} } : undefined,
              duration: 0,
            })
          }
        }""")
        expect(page.locator("#toast .toast")).to_have_count(4)
        _wait_toasts_settled(page)
        layout = page.evaluate("""() => {
          const hostEl = document.getElementById('toast')
          const host = hostEl.getBoundingClientRect(), cs = getComputedStyle(hostEl)
          const firstEl = hostEl.querySelector('.toast')
          const first = firstEl.getBoundingClientRect(), firstCs = getComputedStyle(firstEl)
          const last = hostEl.querySelector('.toast:last-child').getBoundingClientRect()
          const closeEl = hostEl.querySelector('.toast .toastClose')
          const close = closeEl.getBoundingClientRect(), closeCs = getComputedStyle(closeEl)
          const dock = document.getElementById('mobileDock')
          const dockRect = dock ? dock.getBoundingClientRect() : null
          return {
            vw: innerWidth, vh: innerHeight,
            host: {
              top: host.top, right: host.right, bottom: host.bottom, width: host.width,
              padLeft: parseFloat(cs.paddingLeft), padRight: parseFloat(cs.paddingRight),
              padTop: parseFloat(cs.paddingTop), padBottom: parseFloat(cs.paddingBottom),
            },
            css: {
              maxHeight: parseFloat(cs.maxHeight),
              bottom: cs.getPropertyValue('--toast-bottom'),
              clearance: cs.getPropertyValue('--toast-clearance'),
              topClearance: cs.getPropertyValue('--toast-top-clearance'),
              maxWidth: cs.getPropertyValue('--toast-width'),
            },
            shadow: firstCs.boxShadow,
            itemWidth: first.width, itemRight: first.right, cardBottom: last.bottom,
            closeInset: first.right - close.right,
            closeInsetExpected: parseFloat(firstCs.borderRightWidth) + parseFloat(firstCs.paddingRight) + parseFloat(closeCs.marginRight),
            dockTop: dockRect && dockRect.height > 0 ? dockRect.top : null,
            buttonHeights: [...document.querySelectorAll('#toast button')].map(n => n.getBoundingClientRect().height),
          }
        }""")
        host = layout["host"]
        css = layout["css"]
        assert abs(layout["itemRight"] - (host["right"] - host["padRight"])) <= 1.5, layout
        assert abs((layout["vh"] - layout["cardBottom"]) - _css_px(css["bottom"])) <= 1.5, layout
        assert layout["dockTop"] is not None, layout
        assert layout["cardBottom"] <= layout["dockTop"] + 0.5, layout
        assert abs(host["right"] - layout["vw"]) <= 0.5, layout
        assert abs(host["padLeft"] - host["padRight"]) <= 0.5, layout
        assert abs(host["padTop"] - host["padBottom"]) <= 0.5, layout
        assert host["padLeft"] > 0 and host["padTop"] > 0, layout
        assert abs(css["maxHeight"] - (layout["vh"] - _css_px(css["clearance"]) - _css_px(css["topClearance"]) + host["padTop"] + host["padBottom"])) <= 2, layout
        _assert_shadow_fits_padding(layout)
        assert host["top"] >= 0, layout
        assert layout["itemWidth"] <= _css_px(css["maxWidth"]) + 0.5, layout
        assert abs(layout["closeInset"] - layout["closeInsetExpected"]) <= 1.5, layout
        assert layout["buttonHeights"] and min(layout["buttonHeights"]) >= 44, layout

        # A 320px phone must wrap long content and actions without horizontal clipping.
        page.set_viewport_size({"width": 320, "height": 568})
        page.evaluate("""() => window.toast({
          title: 'Sync complete with a longer title that wraps cleanly',
          description: 'All files are up to date and ready to share with collaborators.',
          type: 'success',
          action: { label: 'View changes', onClick: () => {} },
          duration: 0,
        })""")
        expect(page.locator("#toast .toast")).to_have_count(4)
        _wait_toasts_settled(page)
        narrow = page.evaluate("""() => {
          const hostEl = document.getElementById('toast'), host = hostEl.getBoundingClientRect(), cs = getComputedStyle(hostEl)
          return {
            vw: innerWidth, vh: innerHeight,
            host: {
              top: host.top, right: host.right, bottom: host.bottom, left: host.left,
              padLeft: parseFloat(cs.paddingLeft), padRight: parseFloat(cs.paddingRight),
              padTop: parseFloat(cs.paddingTop), padBottom: parseFloat(cs.paddingBottom),
              scrollWidth: hostEl.scrollWidth, clientWidth: hostEl.clientWidth,
            },
            items: [...hostEl.querySelectorAll('.toast')].map(n => {
              const r = n.getBoundingClientRect(), title = n.querySelector('.toastTitle'), csItem = getComputedStyle(n)
              return {
                left: r.left, right: r.right, top: r.top, bottom: r.bottom,
                borderRight: parseFloat(csItem.borderRightWidth), paddingRight: parseFloat(csItem.paddingRight),
                scrollWidth: n.scrollWidth, clientWidth: n.clientWidth,
                titleOverflow: title ? title.scrollWidth - title.clientWidth : 0,
                buttons: [...n.querySelectorAll('button')].map(b => {
                  const q = b.getBoundingClientRect(), csButton = getComputedStyle(b)
                  return {
                    cls: b.className, left: q.left, right: q.right, top: q.top, bottom: q.bottom,
                    width: q.width, height: q.height, marginRight: parseFloat(csButton.marginRight),
                  }
                }),
              }
            }),
          }
        }""")
        assert narrow["host"]["left"] >= 0 and narrow["host"]["right"] <= narrow["vw"] + 0.5, narrow
        assert narrow["host"]["top"] >= 0 and narrow["host"]["bottom"] <= narrow["vh"], narrow
        assert narrow["host"]["scrollWidth"] <= narrow["host"]["clientWidth"] + 1, narrow
        for item in narrow["items"]:
            assert item["left"] >= narrow["host"]["left"] + narrow["host"]["padLeft"] - 1, narrow
            assert item["right"] <= narrow["host"]["right"] - narrow["host"]["padRight"] + 1, narrow
            assert item["scrollWidth"] <= item["clientWidth"] + 1, narrow
            assert item["titleOverflow"] <= 1, narrow
            for button in item["buttons"]:
                assert button["left"] >= item["left"] - 1 and button["right"] <= item["right"] + 1, narrow
                assert button["height"] >= 44 and button["width"] >= 44, narrow
                if button["cls"] == "toastClose":
                    expected_inset = item["borderRight"] + item["paddingRight"] + button["marginRight"]
                    assert abs(item["right"] - button["right"] - expected_inset) <= 1.5, narrow
            if len(item["buttons"]) == 2:
                action, close = item["buttons"]
                assert action["cls"] == "toastAction" and close["cls"] == "toastClose", narrow
                assert action["left"] < close["left"], narrow
                assert abs(action["top"] - close["top"]) < close["height"], narrow
            for i, first_button in enumerate(item["buttons"]):
                for other_button in item["buttons"][i + 1:]:
                    overlap_x = first_button["left"] < other_button["right"] and other_button["left"] < first_button["right"]
                    overlap_y = first_button["top"] < other_button["bottom"] and other_button["top"] < first_button["bottom"]
                    assert not (overlap_x and overlap_y), narrow
        latest = narrow["items"][-1]
        assert latest["bottom"] <= narrow["host"]["bottom"] + 1 and latest["top"] >= narrow["host"]["top"] - 1, narrow

        # An action toast without a type icon gives the body the full first row.
        page.evaluate("""() => window.toast({
          title: 'Action without icon',
          action: { label: 'Open', onClick: () => {} },
          duration: 0,
        })""")
        expect(page.locator("#toast .toast")).to_have_count(4)
        _wait_toasts_settled(page)
        no_icon = page.evaluate("""() => {
          const item = document.querySelector('#toast .toast:last-child')
          const r = item.getBoundingClientRect(), cs = getComputedStyle(item)
          const body = item.querySelector('.toastBody').getBoundingClientRect()
          const buttons = [...item.querySelectorAll('button')].map(b => {
            const q = b.getBoundingClientRect()
            return { cls: b.className, left: q.left, right: q.right, top: q.top, bottom: q.bottom }
          })
          return {
            left: r.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft),
            right: r.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight),
            bodyLeft: body.left, bodyRight: body.right, bodyBottom: body.bottom,
            icon: !!item.querySelector('.toastIco'), buttons,
          }
        }""")
        assert not no_icon["icon"], no_icon
        assert abs(no_icon["bodyLeft"] - no_icon["left"]) <= 1 and abs(no_icon["bodyRight"] - no_icon["right"]) <= 1, no_icon
        action, close = no_icon["buttons"]
        assert action["cls"] == "toastAction" and close["cls"] == "toastClose", no_icon
        assert action["top"] > no_icon["bodyBottom"], no_icon
        assert action["left"] < close["left"], no_icon

        # Tapping a toast on touch must not freeze its auto-dismiss timer.
        page.evaluate("() => window.toast({ title: 'Tap dismisses', duration: 3000 })")
        tapped = page.locator("#toast .toast", has_text="Tap dismisses")
        expect(tapped).to_have_count(1)
        tapped.locator(".toastBody").tap()
        expect(tapped).to_have_count(0, timeout=5000)

def test_ui_toast_short_viewport_and_keyboard(browser, base_url):
    with browser.new_context(base_url=base_url, locale="en-US", is_mobile=True, has_touch=True,
                             viewport={"width": 390, "height": 844}) as ctx:
        page = ctx.new_page()
        register_api(page, "e2e_toastshort")
        doc = page.request.post("/api/docs/create", data={"title": "UI toast short", "content": "= Short\n\nBody"})
        assert doc.ok, doc.text()
        page.goto("/")
        page.locator(".wDocTile", has_text="UI toast short").tap()
        wait_doc_sync(page)
        expect(page.locator("#cm .cm-content")).to_contain_text("Body")
        page.evaluate("""() => {
          for (const [i, type] of ['success', 'error', 'warning', 'info'].entries()) {
            window.toast({
              title: 'Stack message ' + (i + 1),
              description: 'A longer description for stack toast number ' + (i + 1),
              type,
              duration: 0,
            })
          }
        }""")
        expect(page.locator("#toast .toast")).to_have_count(4)
        _wait_toasts_settled(page)

        # Short coarse-pointer landscape: the dock offset must also cap the stack height.
        page.set_viewport_size({"width": 667, "height": 360})
        page.wait_for_function("() => matchMedia('(pointer: coarse) and (max-width: 1000px) and (max-height: 540px)').matches")
        page.wait_for_function("() => document.getElementById('toast').classList.contains('overflowing')")
        short = page.evaluate("""() => {
          const hostEl = document.getElementById('toast')
          const host = hostEl.getBoundingClientRect(), cs = getComputedStyle(hostEl)
          const firstEl = hostEl.querySelector('.toast')
          const first = firstEl.getBoundingClientRect(), firstCs = getComputedStyle(firstEl)
          const closeEl = hostEl.querySelector('.toast .toastClose')
          const close = closeEl.getBoundingClientRect(), closeCs = getComputedStyle(closeEl)
          return {
            vh: innerHeight, overflowing: hostEl.classList.contains('overflowing'),
            host: { top: host.top, right: host.right, bottom: host.bottom, scrollHeight: hostEl.scrollHeight, clientHeight: hostEl.clientHeight },
            css: {
              maxHeight: parseFloat(cs.maxHeight), scrollbarWidth: cs.scrollbarWidth,
              padTop: parseFloat(cs.paddingTop), padBottom: parseFloat(cs.paddingBottom),
              bottom: cs.getPropertyValue('--toast-bottom'), clearance: cs.getPropertyValue('--toast-clearance'),
              topClearance: cs.getPropertyValue('--toast-top-clearance'), pointerEvents: cs.pointerEvents,
            },
            closeInset: first.right - close.right,
            closeInsetExpected: parseFloat(firstCs.borderRightWidth) + parseFloat(firstCs.paddingRight) + parseFloat(closeCs.marginRight),
          }
        }""")
        assert short["overflowing"] is True, short
        assert short["css"]["pointerEvents"] == "auto", short
        assert abs(
            short["css"]["maxHeight"] - (
                short["vh"] - _css_px(short["css"]["clearance"]) - _css_px(short["css"]["topClearance"])
                + short["css"]["padTop"] + short["css"]["padBottom"]
            )
        ) <= 2, short
        assert short["css"]["scrollbarWidth"] == "none", short
        assert short["host"]["top"] + short["css"]["padTop"] >= 0, short
        assert abs(short["closeInset"] - short["closeInsetExpected"]) <= 1, short
        # Appending while the stack overflows scrolls the newest toast into view.
        page.evaluate("() => window.toast({ title: 'Newest toast', description: 'Appears at the bottom of the stack', duration: 0 })")
        expect(page.locator("#toast .toast")).to_have_count(4)
        expect(page.locator("#toast .toast").last).to_contain_text("Newest toast")
        _wait_toasts_settled(page)
        scrolled = page.evaluate("""() => {
          const hostEl = document.getElementById('toast')
          const host = hostEl.getBoundingClientRect(), cs = getComputedStyle(hostEl)
          const last = hostEl.querySelector('.toast:last-child').getBoundingClientRect()
          return {
            vh: innerHeight, bottom: cs.getPropertyValue('--toast-bottom'),
            scrollTop: hostEl.scrollTop,
            maxScroll: hostEl.scrollHeight - hostEl.clientHeight,
            lastTop: last.top, lastBottom: last.bottom,
            innerTop: host.top + parseFloat(cs.paddingTop), innerBottom: host.bottom - parseFloat(cs.paddingBottom),
          }
        }""")
        assert scrolled["maxScroll"] > 0, scrolled
        assert scrolled["scrollTop"] >= scrolled["maxScroll"] - 2, scrolled
        assert abs((scrolled["vh"] - scrolled["lastBottom"]) - _css_px(scrolled["bottom"])) <= 1.5, scrolled
        assert scrolled["lastTop"] >= scrolled["innerTop"] - 1 and scrolled["lastBottom"] <= scrolled["innerBottom"] + 1, scrolled
        # Wheel input over the gap between cards scrolls the overflowing host.
        gap = page.evaluate("""() => {
          const hostEl = document.getElementById('toast')
          const items = [...hostEl.querySelectorAll('.toast')]
          const first = items[0].getBoundingClientRect(), second = items[1].getBoundingClientRect()
          return {
            x: (first.left + first.right) / 2, y: (first.bottom + second.top) / 2,
            gap: second.top - first.bottom, scrollTop: hostEl.scrollTop,
          }
        }""")
        assert gap["gap"] >= 4, gap
        page.mouse.move(gap["x"], gap["y"])
        page.mouse.wheel(0, -160)
        page.wait_for_function(f"() => document.getElementById('toast').scrollTop < {gap['scrollTop'] - 20}")

        # Keyboard: the card bottom tracks the visual viewport and max-height uses the clearance token.
        page.set_viewport_size({"width": 390, "height": 844})
        page.evaluate("""() => {
          Object.defineProperty(visualViewport, 'height', { value: 350, configurable: true })
          visualViewport.dispatchEvent(new Event('resize'))
        }""")
        page.wait_for_function("() => document.body.classList.contains('keyboard')")
        keyboard = page.evaluate("""() => {
          const hostEl = document.getElementById('toast')
          hostEl.scrollTop = hostEl.scrollHeight
          const host = hostEl.getBoundingClientRect(), cs = getComputedStyle(hostEl)
          const last = hostEl.querySelector('.toast:last-child').getBoundingClientRect()
          return {
            vw: innerWidth, visibleHeight: visualViewport.height, hostTop: host.top, hostRight: host.right, maxHeight: parseFloat(cs.maxHeight),
            clearance: cs.getPropertyValue('--toast-clearance'), topClearance: cs.getPropertyValue('--toast-top-clearance'),
            padRight: parseFloat(cs.paddingRight), padTop: parseFloat(cs.paddingTop), padBottom: parseFloat(cs.paddingBottom),
            cardRight: last.right, cardBottom: last.bottom,
          }
        }""")
        _assert_keyboard_toast_geometry(keyboard)
        # Closing the stack clears both the overflow class and host pointer capture.
        page.evaluate("() => [...document.querySelectorAll('#toast .toastClose')].forEach(b => b.click())")
        expect(page.locator("#toast .toast")).to_have_count(0)
        expect(page.locator("#toast")).to_be_hidden()
        cleared = page.evaluate("""() => {
          const hostEl = document.getElementById('toast')
          return { overflowing: hostEl.classList.contains('overflowing'), pointerEvents: getComputedStyle(hostEl).pointerEvents }
        }""")
        assert cleared == {"overflowing": False, "pointerEvents": "none"}, cleared


def test_ui_toast_shell_fallback(page):
    register(page, "e2e_toastshell")
    create_doc(page, "UI toast shell doc")
    # With the module helpers gone, the inline shell fallback owns error toasts:
    # same-message duplicates are suppressed, focus hands off between fallback cards and lands outside the stack.
    page.evaluate("""() => {
      const editor = document.querySelector('#cm .cm-content') || document.querySelector('#cm')
      if (editor) editor.focus()
      window.toast = null
      window.toastUnexpectedError = null
      const fire = message => window.dispatchEvent(new ErrorEvent('error', { message }))
      fire('Shell boom one')
      fire('Shell boom one')
      fire('Shell boom two')
    }""")
    expect(page.locator("#toast .toast")).to_have_count(2)
    expect(page.locator("#toast")).to_contain_text("Something went wrong: Shell boom one")
    expect(page.locator("#toast")).to_contain_text("Something went wrong: Shell boom two")
    expect(page.locator("#toastLiveAssertive")).to_have_text("Something went wrong: Shell boom two")
    closes = page.locator("#toast .toastClose")
    expect(closes).to_have_count(2)
    closes.nth(0).focus()
    page.keyboard.press("Enter")
    expect(page.locator("#toast .toast")).to_have_count(1)
    assert page.evaluate("() => document.activeElement === document.querySelector('#toast .toastClose')")
    page.keyboard.press("Enter")
    expect(page.locator("#toast .toast")).to_have_count(0)
    expect(page.locator("#toast")).to_be_hidden()
    assert page.evaluate("() => document.activeElement === (document.querySelector('#cm .cm-content') || document.querySelector('#cm'))")
