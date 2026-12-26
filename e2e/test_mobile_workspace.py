"""Touch workflows on phones, including rotation and a shortened visual viewport."""

import pytest
from helpers import doc_project, put_file, register_api, wait_doc_sync
from playwright.sync_api import expect


@pytest.fixture
def phone(browser, base_url):
    with browser.new_context(base_url=base_url, locale="en-US", is_mobile=True, has_touch=True,
                             viewport={"width": 390, "height": 844}) as context:
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        yield page
        assert not errors


def _open(page, user):
    register_api(page, user)
    doc = page.request.post("/api/docs/create", data={"title": "Field notes", "content": "= Walk\n\nLake"})
    pid = doc_project(page.request, doc.json()["id"])
    assert put_file(page.request, pid, "parts/list.typ", "Packing list").ok
    page.goto("/")
    page.locator(".wDocTile", has_text="Field notes").tap()
    wait_doc_sync(page)
    expect(page.locator("#vEdit")).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#rightCol")).to_be_hidden()
    expect(page.locator("#cm .cm-content")).to_contain_text("Lake")


def _viewport(page, height=None):
    page.evaluate("""height => {
      if (height) Object.defineProperty(visualViewport, 'height', {value: height, configurable: true})
      else delete visualViewport.height
      visualViewport.dispatchEvent(new Event('resize'))
    }""", height)


def test_keyboard_keys_preserve_selection_and_preview(phone):
    _open(phone, "phone_typing")
    phone.tap("#vSplit")
    phone.locator(".cm-line", has_text="Lake").tap()
    phone.keyboard.press("End")
    _viewport(phone, 350)
    expect(phone.locator("#preview")).to_be_hidden()
    expect(phone.locator("#mobileDock")).to_be_hidden()
    assert phone.locator("#cm").bounding_box()["height"] > 200
    assert phone.locator("#hideKeyboard").bounding_box()["y"] + 42 <= 350
    phone.tap("#keySwitch")
    expect(phone.locator('#tools [data-fmt="bold"]')).to_be_in_viewport()
    expect(phone.locator("#typstKeys button").last).to_be_in_viewport()
    phone.locator("#typstKeys button", has_text="[]").tap()
    phone.keyboard.insert_text("side")
    expect(phone.locator(".cm-content")).to_contain_text("Lake[side]")
    phone.tap("#hideKeyboard")
    expect(phone.locator(".cm-content")).not_to_be_focused()
    _viewport(phone)
    expect(phone.locator("#preview")).to_be_visible()
    phone.tap("#vRead")
    expect(phone.locator("#leftCol")).to_be_hidden()
    phone.wait_for_function("window.__pvText().includes('side')", timeout=60_000)
    expect(phone.locator("#preview canvas").first).to_be_visible()
    phone.tap("#vEdit")
    expect(phone.locator(".cm-content")).to_contain_text("Lake[side]")


def test_split_drag_rotate_and_return_to_desktop(phone):
    _open(phone, "phone_split")
    phone.tap("#vSplit")
    expect(phone.locator("#preview canvas").first).to_be_visible(timeout=60_000)
    session = phone.context.new_cdp_session(phone)
    split = phone.locator("#vsplit").bounding_box()
    for kind, dy in [("touchStart", 0), ("touchMove", 55), ("touchEnd", 55)]:
        points = [] if kind == "touchEnd" else [{"x": 195, "y": split["y"] + 12 + dy}]
        session.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": points})
    assert phone.locator("#vsplit").bounding_box()["y"] > split["y"] + 40
    phone.set_viewport_size({"width": 844, "height": 390})
    expect(phone.locator("#split")).to_be_visible()
    expect(phone.locator("#vsplit")).to_be_hidden()
    assert phone.locator("#preview").bounding_box()["x"] >= 300
    phone.locator("#split").focus()
    for _ in range(16):
        phone.keyboard.press("ArrowRight")
    phone.tap("#mobileZoom")
    assert phone.locator("#pvTools").evaluate("el => el.scrollWidth <= el.clientWidth")
    expect(phone.locator("#followBtn")).to_be_in_viewport()
    expect(phone.locator("#fitBtn")).to_be_in_viewport()
    phone.set_viewport_size({"width": 1280, "height": 860})
    expect(phone.locator("header #vSplit")).to_have_attribute("aria-pressed", "true")
    expect(phone.locator("#mobileDock")).to_be_hidden()
    expect(phone.locator("#leftCol")).to_be_visible()


def test_pinch_zooms_only_the_paper(phone):
    _open(phone, "phone_zoom")
    phone.tap("#vRead")
    expect(phone.locator("#preview canvas").first).to_be_visible(timeout=60_000)
    session = phone.context.new_cdp_session(phone)
    zoom = phone.evaluate("window.previewZoom.get()")
    assert phone.locator("#preview").evaluate("e => e.scrollWidth <= e.clientWidth")
    for kind, dx in [("touchStart", 60), ("touchMove", 108), ("touchEnd", 0)]:
        points = [{"x": 195 + offset, "y": 150} for offset in (-dx, dx)] if dx else []
        session.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": points})
    assert phone.evaluate("window.previewZoom.get()") > zoom
    assert phone.evaluate("visualViewport.scale") == 1
    expect(phone.locator("#mobileZoom")).to_have_text(f"{phone.evaluate('window.previewZoom.get()')}%")


def test_narrow_toolbar_keeps_overflow_actions_reachable(phone):
    phone.set_viewport_size({"width": 320, "height": 568})
    _open(phone, "phone_tools")
    phone.locator(".cm-line", has_text="Lake").tap()
    phone.keyboard.press("End")
    _viewport(phone, 310)
    expect(phone.locator("#moreTools")).to_be_in_viewport()
    assert phone.locator("#tools").evaluate("e => e.scrollWidth === e.clientWidth")
    expect(phone.locator('#tools [data-fmt="code"]')).to_be_hidden()
    phone.tap("#moreTools")
    _viewport(phone)
    phone.evaluate("window.dispatchEvent(new Event('resize'))")
    phone.get_by_role("menuitem", name="Code", exact=True).tap()
    expect(phone.locator(".cm-content")).to_contain_text("Lake``")
    expect(phone.locator(".cm-content")).to_be_focused()
    _viewport(phone, 310)
    phone.tap("#moreTools")
    phone.get_by_role("menuitem", name="Undo", exact=True).tap()
    expect(phone.locator(".cm-content")).not_to_contain_text("Lake``")


def test_context_tools_and_outline(phone):
    _open(phone, "phone_context")
    expect(phone.locator("#tools")).to_be_hidden()
    phone.tap("#mobileFormat")
    expect(phone.locator("#keySwitch")).to_be_visible()
    phone.tap("#vSplit")
    expect(phone.locator("#tools")).to_be_hidden()
    expect(phone.locator("#pvTools")).to_be_hidden()
    phone.tap("#mobileZoom")
    expect(phone.locator("#fitBtn")).to_be_in_viewport()
    phone.tap("#vRead")
    phone.tap("#mobileExport")
    expect(phone.locator("#menu.sheet")).to_contain_text("PDF")
    phone.tap("#menu .sheetHeader button")
    phone.tap("#navToggle")
    phone.locator("#ol .t", has_text="Walk").tap()
    expect(phone.locator("#side")).to_be_hidden()
    expect(phone.locator(".cm-content")).to_be_focused()
    expect(phone.locator("#vEdit")).to_have_attribute("aria-pressed", "true")
    phone.tap("#mobileInsert")
    phone.locator("#menu button", has_text="Insert symbol").tap()
    expect(phone.locator("#symPop")).to_be_in_viewport()


def test_swipe_dismiss_and_quick_file_switch(phone):
    _open(phone, "phone_swipe")
    phone.emulate_media(reduced_motion="reduce")
    session = phone.context.new_cdp_session(phone)

    def swipe(selector, dx, dy):
        rect = phone.locator(selector).bounding_box()
        x, y = rect["x"] + rect["width"] / 2, rect["y"] + rect["height"] / 2
        session.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
        for step in (0.25, 0.5, 1):
            session.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [
                {"x": x + step * dx, "y": y + step * dy}]})
        session.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})

    phone.tap("#navToggle")
    swipe("#wsFiles", -112, 3)
    expect(phone.locator("#side")).to_be_hidden()
    phone.tap("#menuMore")
    swipe("#menu .sheetHeader", 2, 90)
    expect(phone.locator("#menuShade")).to_be_hidden()
    phone.tap("#vRead")
    phone.tap("#menuMore")
    phone.locator("#menu button", has_text="Quick search").tap()
    phone.locator(".navPicker .navRow", has_text="list.typ").tap()
    expect(phone.locator("#cm")).to_be_visible()
    expect(phone.locator(".cm-content")).to_contain_text("Packing list")


def test_small_screen_drawer_and_nested_actions(phone):
    phone.set_viewport_size({"width": 320, "height": 568})
    _open(phone, "phone_drawer")
    phone.tap("#vRead")
    phone.tap("#navToggle")
    expect(phone.locator("#drawerClose")).to_be_in_viewport()
    expect(phone.locator("#wsFiles .folder b", has_text="parts")).to_have_attribute("aria-expanded", "true")
    phone.locator("#wsFiles .doc .t", has_text="list.typ").tap()
    expect(phone.locator("#side")).to_be_hidden()
    expect(phone.locator("#navToggle")).to_have_attribute("aria-expanded", "false")
    expect(phone.locator(".cm-content")).to_contain_text("Packing list")
    phone.locator("#tabs .tab", has_text="Field").tap()
    expect(phone.locator(".cm-content")).to_contain_text("Lake")
    phone.tap("#menuMore")
    phone.locator("#menu [aria-haspopup=menu]", has_text="View").tap()
    phone.locator("#menu [aria-haspopup=menu]", has_text="Appearance").tap()
    for _ in range(2):
        phone.locator("#menu [aria-label=Back]").tap()
    phone.locator("#menu [role=menuitem]", has_text="Find").tap()
    phone.fill("#fQ", "Lake")
    expect(phone.locator("#fX")).to_be_in_viewport()
    phone.tap("#fX")
    phone.tap("#navToggle")
    phone.tap(".sbRail [data-rail=docs]")
    expect(phone.locator("#nav")).to_be_visible()
    expect(phone.locator("#reviewRail")).to_be_enabled()
    phone.tap("#reviewRail")
    expect(phone.locator("#reviewSide")).to_be_visible()
    phone.tap(".sbRail [data-rail=ws]")
    expect(phone.locator("#wsFiles")).to_be_visible()
    phone.tap(".sbRail [data-rail=home]")
    expect(phone.locator("#side")).to_be_hidden()
    expect(phone.locator("#welcome")).to_be_visible()
    phone.tap("#navToggle")
    for selector in (".sbRail [data-rail=ws]", "#reviewRail"):
        button = phone.locator(selector)
        expect(button).to_be_in_viewport()
        expect(button).to_be_disabled()
        expect(button).to_have_attribute("aria-pressed", "false")
    expect(phone.locator("#nav")).to_be_visible()
    assert phone.evaluate("document.documentElement.scrollWidth === innerWidth")


def test_phone_settings_search_back_and_direct_access(phone):
    phone.set_viewport_size({"width": 320, "height": 568})
    register_api(phone, "phone_settings")
    phone.goto("/")
    phone.tap("#navToggle")
    phone.tap("#userMain")
    settings = phone.locator("#setPop")
    search = settings.locator("#setSearch")
    expect(search).to_be_visible()
    expect(settings.locator(".setContent")).to_be_hidden()
    search.fill("line wrap")
    _viewport(phone, 300)
    result = settings.locator('.setNavItem[data-category="editor"]')
    expect(result).to_be_in_viewport()
    expect(result.locator("mark")).to_have_text("Line wrap")
    search.press("Enter")
    _viewport(phone)
    expect(settings.locator("#wrapSet")).to_be_visible()
    expect(settings.locator('label[for="wrapSet"] mark')).to_be_in_viewport()
    expect(settings.get_by_role("heading", level=2)).to_be_focused()
    width = settings.get_by_role("slider", name="Spaces per tab")
    width.tap(position={"x": width.bounding_box()["width"] - 8, "y": 20})
    expect(width).to_have_attribute("aria-valuetext", "8 spaces")
    phone.keyboard.press("Escape")
    expect(result).to_be_focused()
    expect(search).to_have_value("line wrap")
    phone.keyboard.press("Escape")
    expect(search).to_have_value("")
    expect(result).to_be_focused()
    search.fill("zoom")
    settings.get_by_role("button", name="Clear search", exact=True).tap()
    expect(search).to_be_focused()
    expect(search).to_have_value("")
    expect(settings.locator("mark.qhit")).to_have_count(0)
    settings.locator('[data-category="appearance"].setNavItem').tap()
    settings.locator('[data-mode="dark"]').tap()
    expect(phone.locator("html")).to_have_attribute("data-theme", "dark")
    settings.locator("#langSel").tap()
    menu = phone.locator("#menu")
    expect(menu).to_be_visible()
    assert menu.bounding_box()["width"] == settings.locator("#langSel").bounding_box()["width"]
    phone.get_by_role("menuitem", name="Deutsch").tap()
    expect(settings.locator(".sTop b")).to_have_text("Darstellung")
    settings.locator(".sTop button:last-child").tap()
    expect(phone.locator("#userMain")).to_be_focused()
    expect(phone.locator(".sbRail [data-rail=ws]")).to_contain_text("Aktuelles Projekt")
    phone.tap("#drawerClose")
    phone.evaluate("window.openSettingsCategory('integrations')")
    expect(settings.locator("#gitEmail")).to_be_visible()
    settings.locator("#gitEmail").fill("draft@example.org")
    settings.locator(".setBack").tap()
    settings.locator('.setNavItem[data-category="integrations"]').tap()
    expect(settings.locator("#gitEmail")).to_have_value("draft@example.org")
    phone.set_viewport_size({"width": 1200, "height": 800})
    expect(settings.locator(".setNav")).to_be_visible()
    expect(settings.locator("#gitEmail")).to_have_value("draft@example.org")
    settings.get_by_role("button", name="Schließen", exact=True).tap()
    expect(phone.locator("#app")).not_to_have_attribute("inert", "")


def test_mobile_device_name_save_cancel_and_reset(phone):
    phone.set_viewport_size({"width": 320, "height": 568})
    register_api(phone, "phone_name")
    phone.goto("/")
    phone.tap("#navToggle")
    phone.tap("#userMain")
    settings = phone.locator("#setPop")
    settings.locator('.setNavItem[data-category="sessions"]').tap()
    row = settings.locator(".sessRow")
    previous = row.locator(".sessName").inner_text()
    row.locator(".sessRename").tap()
    field = row.get_by_role("textbox", name="Rename device")
    expect(field).to_have_value("")
    expect(field).to_be_focused()
    phone.keyboard.insert_text("My phone")
    row.get_by_role("button", name="Save").tap()
    expect(row.locator(".sessName")).to_have_text("My phone")
    row.locator(".sessName").tap()
    field.fill("Not saved")
    row.get_by_role("button", name="Cancel").tap()
    expect(row.locator(".sessName")).to_have_text("My phone")
    row.locator(".sessRename").tap()
    field.fill("")
    field.press("Enter")
    expect(row.locator(".sessName")).to_have_text(previous)
    expect(row.locator(".sessCurrent")).to_be_visible()


def test_mobile_settings_help_and_keyboard(phone):
    phone.set_viewport_size({"width": 320, "height": 568})
    register_api(phone, "phone_help")
    key = {"id": "test", "name": "Notes", "agent_name": "Notes", "role": "reader", "mode": "propose"}
    phone.route("**/api/keys", lambda route: route.fulfill(json={"keys": [key]}))
    phone.goto("/?lang=de")
    phone.tap("#navToggle")
    phone.tap("#userMain")
    settings = phone.locator("#setPop")
    api = settings.locator('.setNavItem[data-category="api"]')
    api.tap()
    expect(settings.locator(".keyHookBtn")).to_be_visible()
    help_button = settings.locator('[aria-controls="keyHelpCard"]')
    help_button.tap()
    expect(settings.locator("#keyHelpCard a")).to_be_visible()
    expect(help_button).to_have_attribute("aria-expanded", "true")
    content = settings.locator(".setContent")
    assert content.evaluate("el => el.scrollWidth <= el.clientWidth")
    help_button.tap()
    expect(settings.locator("#keyHelpCard")).to_be_hidden()
    name = settings.get_by_label("Öffentlicher Agentenname")
    name.fill("Test")
    name.press("Enter")
    settings.locator('[data-setting-field="keyRole"]').tap()
    phone.locator("#menu button", has_text="nur prüfen").tap()
    expect(name).to_have_value("Test")
    settings.locator(".keyHookBtn").tap()
    url = settings.locator('#keyHookPop input')
    url.fill("https://example.org/")
    _viewport(phone, 280)
    expect(url).to_be_focused()
    assert url.bounding_box()["y"] + url.bounding_box()["height"] <= 280
    content.evaluate("el => el.scrollTo(0, 0)")
    expect(url).to_have_value("https://example.org/")
    phone.keyboard.press("Escape")
    expect(url).to_have_count(0)
    _viewport(phone)
    settings.locator(".setBack").tap()
    expect(api).to_be_in_viewport()
    expect(api).to_be_focused()


def test_gallery_keeps_actions_above_keyboard(phone):
    phone.set_viewport_size({"width": 320, "height": 568})
    register_api(phone, "phone_gallery")
    phone.goto("/")
    phone.tap(".wPrimary")
    phone.tap("#mInp")
    _viewport(phone, 300)
    phone.fill("#mInp", "Pocket book")
    for selector in ("#mYes", "#mNo"):
        box = phone.locator(selector).bounding_box()
        assert box["height"] >= 40
        assert box["y"] + box["height"] <= 300
    phone.tap("#mYes")
    _viewport(phone)
    expect(phone.locator("#title")).to_have_text("Pocket book")
    expect(phone.locator("#cm .cm-content")).to_be_visible()
