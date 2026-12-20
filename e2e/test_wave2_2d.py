"""Wave 2D: settings language without reload + visible keyboard focus."""
from helpers import open_settings, register
from playwright.sync_api import expect


def _open_settings(page):
    page.wait_for_function("window.__booted === true")  # app ready (no document is open at the start)
    return open_settings(page)


def test_2d_lang_switch_no_reload(page):
    register(page, "e2e_2d_lang")
    pop = _open_settings(page)
    expect(pop.locator(".setNavItem").first).to_have_attribute("aria-current", "page")
    expect(pop.locator(".setNavItem").first).to_have_attribute("data-category", "account")
    pop.locator('.setNavItem[data-category="appearance"]').click()
    page.evaluate("() => { window.__noReload2d = 41 }")
    lang = pop.locator("#langSel")
    expect(lang).to_be_visible()
    lang.click()
    expect(page.get_by_role("menuitem", name="English")).to_be_visible()
    page.get_by_role("menuitem", name="Deutsch").click()
    expect(pop.locator(".sTop b")).to_have_text("Einstellungen")
    assert page.evaluate("() => window.__noReload2d") == 41  # marker survives: no reload
    assert page.evaluate("() => document.documentElement.lang") == "de"
    assert page.evaluate("() => window.curLang && window.curLang()") == "de"
    assert page.evaluate("() => localStorage.getItem('typst_lang')") == "de"
    lang.click()
    page.get_by_role("menuitem", name="Englisch").click()
    expect(pop.locator(".sTop b")).to_have_text("Settings")
    assert page.evaluate("() => window.__noReload2d") == 41
    assert page.evaluate("() => localStorage.getItem('typst_lang')") == "en"


def test_2d_sessions_theme_and_focus(page):
    register(page, "e2e_2d_focus")
    pop = _open_settings(page)
    pop.locator('.setNavItem[data-category="appearance"]').click()
    page.evaluate("() => { window.__noReload2d = 7 }")
    # theme & palette switch without reload
    theme = pop.get_by_role("group", name="Theme")
    expect(theme.locator("button svg")).to_have_count(3)
    expect(theme).to_have_text("")
    theme.get_by_role("button", name="Light").click()
    expect(page.locator("html")).to_have_attribute("data-theme", "light")
    theme.get_by_role("button", name="Dark").click()
    expect(theme.get_by_role("button", pressed=True)).to_have_accessible_name("Dark")
    assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "dark"
    assert page.evaluate("() => window.__noReload2d") == 7
    palette = pop.get_by_role("group", name="Palette")
    palette.get_by_role("button", name="Paper").click()
    expect(palette.get_by_role("button", pressed=True)).to_have_accessible_name("Paper")
    expect(pop.locator(".paletteName")).to_have_text(["Dark", "Paper"])
    assert page.evaluate("() => document.documentElement.getAttribute('data-palette')") == "paper"
    assert page.evaluate("() => localStorage.getItem('typst_palette')") == "paper"
    assert page.evaluate("() => window.__noReload2d") == 7
    palette.get_by_role("button", name="Default").click()
    assert page.evaluate("() => document.documentElement.getAttribute('data-palette')") is None
    theme.get_by_role("button", name="System").click()
    assert page.locator("html").get_attribute("data-theme") is None
    # sessions list lives in its own category now: switch to it, check, switch back
    pop.locator('.setNavItem[data-category="sessions"]').click()
    expect(pop.locator(".sessRow").first).to_be_visible(timeout=10_000)
    expect(pop.get_by_text("No keys yet.", exact=True)).to_be_attached()
    pop.locator('.setNavItem[data-category="appearance"]').click()
    # Keyboard: focus the language menu, Tab moves on with a visible frame.
    pop.locator("#langSel").focus()
    expect(pop.locator("#langSel")).to_be_focused()
    box = page.evaluate(
        """() => { const s = getComputedStyle(document.activeElement);
            return { outline: s.outlineWidth + ' ' + s.outlineStyle, shadow: s.boxShadow } }"""
    )
    assert box["outline"] != "0px none" or box["shadow"] != "none", box
    page.keyboard.press("Tab")
    expect(theme.get_by_role("button", name="System")).to_be_focused()
    box2 = page.evaluate(
        """() => { const s = getComputedStyle(document.activeElement);
            return { outline: s.outlineWidth + ' ' + s.outlineStyle, shadow: s.boxShadow } }"""
    )
    assert box2["outline"] != "0px none" or box2["shadow"] != "none", box2
