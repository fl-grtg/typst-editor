"""Settings trigger: rail avatar opens the account menu (Settings + Sign out), and Settings has Sign out."""
import base64

from helpers import create_doc, open_settings, register, wait_until
from playwright.sync_api import expect


def test_rail_avatar_menu_opens_settings_and_has_sign_out(page):
    register(page, "e2e_settings_rail")
    create_doc(page, "Settings rail doc")
    page.click("#navToggle")
    rail = page.locator("#railAv")
    menu = page.locator('#menu[data-name="rail-account"]')
    pop = page.locator("#setPop")
    expect(rail).to_be_visible()
    expect(rail).to_have_attribute("aria-haspopup", "menu")
    expect(rail).to_have_attribute("aria-expanded", "false")
    expect(page.locator("#userBox")).to_be_hidden()

    page.click("#railAv")
    expect(menu).to_be_visible()
    expect(rail).to_have_attribute("aria-expanded", "true")
    expect(menu).to_contain_text("e2e_settings_rail")
    assert menu.bounding_box()["y"] + menu.bounding_box()["height"] <= rail.bounding_box()["y"]
    expect(menu.locator("button")).to_have_count(2)

    menu.locator("button").first.click()
    expect(pop).to_be_visible()
    expect(pop.locator(".setOut")).to_be_visible()

    pop.get_by_role("button", name="Close", exact=True).click()
    expect(pop).not_to_be_visible()
    expect(rail).to_have_attribute("aria-expanded", "false")


def test_open_settings_helper_works_from_sidebar(page):
    register(page, "e2e_settings_area")
    create_doc(page, "Settings doc")
    pop = open_settings(page)
    expect(pop).to_be_visible()


def test_avatar_reset_restores_initials_and_allows_new_picture(page):
    register(page, "avatar_reset")
    row = open_settings(page).locator(".avatarRow")
    avatar = row.get_by_role("img")
    reset = row.get_by_role("button", name="Reset")

    def upload(color):
        png = page.evaluate("""color => {
            const canvas = document.createElement('canvas')
            const ctx = canvas.getContext('2d')
            ctx.fillStyle = color
            ctx.fillRect(0, 0, canvas.width, canvas.height)
            return canvas.toDataURL().split(',')[1]
        }""", color)
        page.set_input_files("#avPick", {"name": "avatar.png", "mimeType": "image/png", "buffer": base64.b64decode(png)})
        expect(avatar).not_to_have_css("background-image", "none")
        expect(reset).to_be_enabled()
        return avatar.evaluate("el => getComputedStyle(el).backgroundImage")

    expect(avatar).to_have_text("AV")
    first = upload("red")
    reset.click()
    expect(reset).to_be_disabled()
    expect(avatar).to_be_visible()
    expect(avatar).to_have_text("AV")
    expect(avatar).to_have_css("background-image", "none")
    assert upload("blue") != first


def test_devices_can_be_renamed_and_signed_out_individually(page):
    register(page, "settings_devices")
    login = page.request.post("/api/login", data={"username": "settings_devices", "password": "pass1234pass"})
    assert login.ok
    pop = open_settings(page)
    pop.locator('button[data-category="sessions"]').click()
    current = pop.locator(".sessRow").first
    expect(current.locator(".val > .sessCurrent:first-child")).to_have_text("This device")
    other = pop.locator(".sessRow").nth(1)
    short_id = other.locator(".val code").inner_text()
    expect(other.locator(".sessName")).to_have_text(short_id)
    edit = other.locator(".sessRename")
    field = other.get_by_role("textbox", name="Rename device")
    edit.click()
    expect(field).to_be_focused()
    expect(field).to_have_value("")
    page.keyboard.insert_text("Work laptop")
    field.press("Enter")
    expect(other.locator(".sessName")).to_have_text("Work laptop")
    expect(other.locator(".val code")).to_have_text(short_id)
    assert page.request.get("/api/sessions").json()["sessions"][1]["name"] == "Work laptop"
    edit.click()
    expect(field).to_have_value("Work laptop")
    assert field.evaluate("i => i.selectionStart === 0 && i.selectionEnd === i.value.length")
    field.fill("Discard this")
    field.press("Escape")
    expect(field).to_be_hidden()
    expect(edit).to_be_focused()
    expect(other.locator(".sessName")).to_have_text("Work laptop")
    other.get_by_role("button", name="Sign out: Work laptop").click()
    expect(pop.locator(".sessRow")).to_have_count(1)
    expect(current.locator(".sessCurrent")).to_be_visible()


def test_device_rename_keeps_draft_and_focus_across_async_updates(page):
    register(page, "device_drafts")
    assert page.request.post("/api/login", data={"username": "device_drafts", "password": "pass1234pass"}).ok
    pending = []
    page.route("**/api/sessions/*", lambda route: pending.append(route))
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="sessions"]').click()
    rows = pop.locator(".sessRow")
    expect(rows).to_have_count(2)
    first, second = rows.first, rows.last
    first.locator(".sessRename").click()
    draft = first.locator("input")
    draft.fill("Work laptop")
    with page.expect_request("**/api/sessions/*"):
        draft.press("Enter")
    page.set_viewport_size({"width": 390, "height": 800})
    expect(pop.locator(".setBack")).to_be_visible()
    pending.pop().fulfill(status=500, json={"detail": "Try again"})
    expect(draft).to_have_value("Work laptop")
    with page.expect_request("**/api/sessions/*"):
        draft.press("Enter")
    second.locator(".sessRename").click()
    other = second.locator("input")
    other.fill("Home")
    pending.pop().fulfill(json={"name": "Work laptop"})
    expect(first.locator(".sessName")).to_have_text("Work laptop")
    expect(other).to_be_focused()
    other.press("ArrowLeft")
    page.set_viewport_size({"width": 1280, "height": 800})
    expect(pop.locator(".setBack")).to_have_count(0)
    expect(other).to_be_focused()
    assert other.evaluate("el => el.selectionStart") == 3


def test_tab_width_slider_and_spell_menu_keyboard(page):
    register(page, "settings_tab_width")
    pop = open_settings(page)
    expect(pop.locator("select")).to_have_count(0)
    pop.locator('.setNavItem[data-category="editor"]').click()
    width = pop.get_by_role("slider", name="Spaces per tab")
    expect(width).to_have_attribute("aria-valuetext", "2 spaces")
    width.press("End")
    expect(width).to_have_attribute("aria-valuetext", "8 spaces")
    width.locator("..").locator(".settingReset").click()
    expect(width).to_have_attribute("aria-valuetext", "2 spaces")
    width.press("ArrowRight")
    expect(width).to_have_attribute("aria-valuetext", "4 spaces")
    assert page.evaluate("localStorage.getItem('typst_tab')") == "4"
    spell = pop.locator("#spellSel")
    spell.press("ArrowDown")
    menu = page.locator("#menu")
    expect(menu.get_by_role("menuitem").first).to_be_focused()
    expect(menu.locator(".chk, [aria-checked]")).to_have_count(0)
    assert menu.bounding_box()["width"] == spell.bounding_box()["width"]
    page.keyboard.press("Escape")
    expect(menu).to_be_hidden()
    expect(spell).to_be_focused()
    spell.click()
    expect(menu).to_be_visible()
    pop.locator('.setNavItem[data-category="appearance"]').click()
    expect(menu).to_be_hidden()
    expect(spell).to_have_attribute("aria-expanded", "false")
    page.reload()
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="editor"]').click()
    expect(width).to_have_attribute("aria-valuetext", "4 spaces")


def test_custom_shortcuts_do_not_override_settings_picker_keys(page):
    page.add_init_script('localStorage.setItem("typst_shortcuts", JSON.stringify({zoomReset: "enter", zoomIn: "tab"}))')
    register(page, "picker_keys")
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="editor"]').click()
    spell = pop.locator("#spellSel")
    spell.press("Enter")
    expect(page.locator("#menu")).to_be_visible()
    page.keyboard.press("ArrowDown")
    page.keyboard.press("Enter")
    expect(spell).to_have_text("German")
    expect(spell).to_be_enabled()
    spell.press("Tab")
    expect(pop.get_by_role("link", name="LanguageTool")).to_be_focused()


def test_apple_shortcuts_show_separate_modifiers_and_distinguish_control(page):
    page.add_init_script("Object.defineProperty(navigator, 'platform', {value: 'MacIntel'})")
    register(page, "apple_shortcuts")
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="shortcuts"]').click()
    commands = pop.locator('[data-shortcut-row="commands"] .shortcutKbd')
    expect(commands.locator(".shortcutSep")).to_have_count(2)
    expect(commands.locator(".shortcutShift svg, .shortcutCommand svg")).to_have_count(2)
    expect(pop.locator('[data-shortcut-row="format"] .shortcutOption svg')).to_be_visible()
    completion = pop.locator('[data-shortcut-row="complete"]')
    expect(completion.locator(".shortcutControl svg")).to_be_visible()
    search = pop.locator("[data-shortcut-search]")
    search.press("Meta+Shift+P")
    expect(commands).to_be_visible()
    expect(completion).to_be_hidden()
    search.fill("ctrl")
    expect(commands).to_be_hidden()
    expect(completion).to_be_visible()


def test_settings_search_highlights_labels_and_keeps_form_values_private(page):
    register(page, "e2e_settings_search")
    pop = open_settings(page)
    search = pop.locator(".sTop").get_by_role("searchbox", name="Search settings")
    name = pop.locator('[data-setting-field="newName"]')
    name.click()
    name.fill("private-draft")
    search.fill("private-draft")
    expect(pop.locator(".setEmpty")).to_be_visible()
    expect(pop.locator(".setNavItem:visible")).to_have_count(0)
    clear = pop.get_by_role("button", name="Clear search", exact=True)
    clear.click()
    expect(search).to_have_value("")
    expect(search).to_be_focused()
    expect(clear).to_be_hidden()
    expect(pop.locator(".setEmpty")).to_be_hidden()

    search.fill("pREView zoo")
    expect(search).to_be_focused()
    expect(pop.locator(".setNav .active small mark")).to_have_text("Preview zoo")
    expect(pop.locator('label[for="pvZoomSet"] mark')).to_be_in_viewport()
    search.fill("API")
    expect(pop.locator(".setNav .active")).to_have_attribute("data-category", "api")
    pop.locator('.setNavItem[data-category="integrations"]').click()
    expect(pop.locator('label[for="zoteroApiKey"] mark')).to_have_text("API")
    expect(pop.locator(".setView.active #zoteroApiKey")).to_be_visible()
    page.keyboard.press("Escape")
    expect(pop.locator('.setNavItem[data-category="integrations"]')).to_be_focused()
    search.fill("account")
    expect(pop.locator(".setNav .active mark")).to_have_text("Account")
    expect(name).to_have_value("private-draft")
    search.press("Escape")
    expect(search).to_have_value("")
    expect(pop.locator("mark.qhit")).to_have_count(0)
    expect(pop.locator(".setOut")).to_be_visible()
    expect(pop.locator('.setNavItem[data-category="editor"]')).to_be_visible()


def test_global_search_can_reveal_locally_filtered_shortcuts(page):
    register(page, "shortcut_filters")
    pop = open_settings(page)
    shortcuts = pop.locator('.setNavItem[data-category="shortcuts"]')
    shortcuts.click()
    local = pop.locator("[data-shortcut-search]")
    local.fill("zoom")
    pop.locator('.setNavItem[data-category="account"]').click()
    pop.locator("#setSearch").fill("command palette")
    match = pop.locator('[data-shortcut-row="commands"] mark')
    expect(match).to_be_in_viewport()
    local.fill("zoom")
    expect(match).to_be_hidden()
    shortcuts.click()
    expect(match).to_be_in_viewport()


def test_integration_tokens_are_masked_without_login_fields(page):
    register(page, "e2e_token_fields")
    page.evaluate("window.openSettingsCategory('integrations')")
    view = page.locator('#setPop .setView[data-category="integrations"]')
    expect(view.locator("#zoteroApiKey")).to_be_visible()
    expect(view.locator('input[type="password"]')).to_have_count(0)
    expect(view.locator("#gitEmail")).to_have_attribute("autocomplete", "off")
    assert view.locator("#gitEmail").bounding_box()["width"] == view.locator("#gitToken").bounding_box()["width"]
    expect(view.locator("#gitHelpCard a")).to_have_count(0)
    for selector in ("#gitToken", "#zoteroApiKey"):
        field = view.locator(selector)
        action = view.locator("form").filter(has=page.locator(selector)).locator("button.primary")
        expect(field).to_have_value("")
        expect(action).to_be_disabled()
        field.fill("   ")
        expect(action).to_be_disabled()
        expect(field).to_have_attribute("autocomplete", "off")
        field.fill("test-token")
        expect(action).to_be_enabled()
        expect(field).to_have_css("-webkit-text-security", "disc")
        field.locator("..").locator(".vsEye").click()
        expect(field).to_have_css("-webkit-text-security", "none")
        expect(field).to_have_value("test-token")
        field.locator("..").locator(".vsClear").click()
        expect(field).to_have_value("")
        expect(action).to_be_disabled()
        expect(field).to_have_css("-webkit-text-security", "disc")


def test_zotero_connect_stays_readable_and_allows_retry(page):
    register(page, "e2e_zotero_retry")
    pending = []
    page.route("**/api/zotero/connect", lambda route: pending.append(route))
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="integrations"]').click()
    field = pop.locator("#zoteroApiKey")
    connect = pop.locator(".zoteroKeyForm > button")
    field.fill("test-key")
    background = connect.evaluate("b => getComputedStyle(b).backgroundColor")
    with page.expect_request("**/api/zotero/connect"):
        field.press("Enter")
    expect(connect).to_be_disabled()
    expect(field).not_to_be_editable()
    expect(connect).to_have_text("Connecting…")
    expect(connect).to_have_css("background-color", background)
    assert connect.evaluate("b => b.scrollWidth <= b.clientWidth")
    pending[0].fulfill(status=403, json={"detail": "Invalid API key"})
    expect(connect).to_be_enabled()
    expect(connect).to_have_text("Connect")
    expect(field).to_be_editable()
    expect(field).to_be_focused()
    expect(field).to_have_value("test-key")


def test_settings_data_arriving_late_keeps_an_open_menu(page):
    register(page, "e2e_set_late")
    held = []
    page.route("**/api/sessions", lambda route: held.append(route))
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="editor"]').click()
    pop.locator("#spellSel").click()
    german = page.get_by_role("menuitem", name="German")
    expect(german).to_be_visible()
    wait_until(page, lambda: held, "the sessions request")
    with page.expect_response("**/api/sessions"):
        held[0].continue_()
    page.evaluate("() => new Promise(done => setTimeout(done, 0))")  # the answer's handlers ran
    expect(german).to_be_visible()
    german.click()
    expect(pop.locator("#spellSel")).to_have_text("German")
    pop.locator('.setNavItem[data-category="sessions"]').click()
    expect(pop.get_by_text("This device")).to_be_visible()  # painted once the menu closed
