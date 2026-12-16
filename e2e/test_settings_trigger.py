"""Settings trigger: rail avatar opens the account menu (Settings + Sign out), and Settings has Sign out."""
from helpers import create_doc, open_settings, register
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

    pop.locator(".sTop button").first.click()
    expect(pop).not_to_be_visible()
    expect(rail).to_have_attribute("aria-expanded", "false")


def test_open_settings_helper_works_from_sidebar(page):
    register(page, "e2e_settings_area")
    create_doc(page, "Settings doc")
    pop = open_settings(page)
    expect(pop).to_be_visible()


def test_integration_tokens_are_masked_without_login_fields(page):
    register(page, "e2e_token_fields")
    page.evaluate("window.openSettingsCategory('integrations')")
    view = page.locator('#setPop .setView[data-category="integrations"]')
    expect(view.locator("#zoteroApiKey")).to_be_visible()
    expect(view.locator('input[type="password"]')).to_have_count(0)
    expect(view.locator("#gitEmail")).to_have_attribute("autocomplete", "off")
    for selector in ("#gitToken", "#zoteroApiKey"):
        field = view.locator(selector)
        expect(field).to_have_value("")
        expect(field).to_have_attribute("autocomplete", "off")
        field.fill("test-token")
        expect(field).to_have_css("-webkit-text-security", "disc")
        field.locator("..").locator(".vsEye").click()
        expect(field).to_have_css("-webkit-text-security", "none")
        expect(field).to_have_value("test-token")
        field.locator("..").locator(".vsClear").click()
        expect(field).to_have_value("")
        expect(field).to_have_css("-webkit-text-security", "disc")
