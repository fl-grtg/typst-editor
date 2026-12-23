"""Wave 2D: settings language without reload + visible keyboard focus."""
from helpers import create_doc, open_settings, register, wait_doc_sync
from playwright.sync_api import expect


def _open_settings(page):
    page.wait_for_function("window.__booted === true")  # app ready (no document is open at the start)
    return open_settings(page)


def test_2d_lang_switch_no_reload(page):
    register(page, "e2e_2d_lang")
    pop = _open_settings(page)
    expect(pop.locator(".setNavItem").first).to_have_attribute("aria-current", "page")
    expect(pop.locator(".setNavItem").first).to_have_attribute("data-category", "account")
    search = pop.locator("#setSearch")
    search.fill("Language")
    page.evaluate("() => { window.__noReload2d = 41 }")
    lang = pop.locator("#langSel")
    expect(lang).to_be_visible()
    languages = [
        ("de", "Deutsch", "Einstellungen"), ("en", "English", "Settings"),
        ("es", "Español", "Configuración"), ("fr", "Français", "Paramètres"),
        ("it", "Italiano", "Impostazioni"), ("nl", "Nederlands", "Instellingen"),
        ("pl", "Polski", "Ustawienia"),
    ]
    for code, name, title in languages:
        lang.click()
        menu = page.locator("#menu")
        expect(menu.get_by_role("menuitem")).to_have_count(len(languages))
        option = menu.get_by_role("menuitem", name=name, exact=True)
        expect(option).to_have_attribute("lang", code)
        option.click()
        expect(lang).to_have_text(name)
        expect(search).to_have_value("")
        expect(pop.locator(".sTop b")).to_have_text(title)
        expect(page.locator("html")).to_have_attribute("lang", code)
        assert page.evaluate("() => window.__noReload2d") == 41  # marker survives: no reload
        assert page.evaluate("() => window.curLang()") == code
        assert page.evaluate("() => localStorage.getItem('typst_lang')") == code
    expect(search).to_have_attribute("placeholder", "Szukaj w ustawieniach")
    page.reload()
    expect(page.locator("html")).to_have_attribute("lang", "pl")
    page.goto("/?lang=fr")
    expect(page.locator("html")).to_have_attribute("lang", "fr")
    assert page.evaluate("() => shellCommon('unexpectedError', 'fallback')") == "Une erreur s’est produite"
    assert page.evaluate("() => shellCommon('retryLast', 'fallback')") == "Veuillez réessayer votre dernière action"
    page.goto("/?lang=unsupported")
    expect(page.locator("html")).to_have_attribute("lang", "pl")
    assert page.evaluate("() => shellCommon('unexpectedError', 'fallback')") == "Coś poszło nie tak"
    assert page.evaluate("() => shellCommon('retryLast', 'fallback')") == "Spróbuj ponownie wykonać ostatnią czynność"


def test_regional_browser_language_at_login(browser, base_url):
    with browser.new_context(base_url=base_url, locale="es-MX") as ctx:
        page = ctx.new_page()
        page.goto("/")
        expect(page.locator("html")).to_have_attribute("lang", "es")
        expect(page.locator("#go")).to_have_text("Iniciar sesión")
        assert page.evaluate("() => shellCommon('unexpectedError', 'fallback')") == "Algo salió mal"
        assert page.evaluate("() => shellCommon('retryLast', 'fallback')") == "Vuelve a intentar tu última acción"


def test_language_switch_preserves_save_status_and_spellcheck(page):
    register(page, "e2e_lang_doc")
    create_doc(page, "Draft")
    wait_doc_sync(page)
    expect(page.locator("#save")).to_have_text("Saved")
    pop = _open_settings(page)
    pop.locator('.setNavItem[data-category="editor"]').click()
    pop.locator("#spellSel").click()
    page.get_by_role("menuitem", name="Italian", exact=True).click()
    expect(page.locator("#cm .cm-content")).to_have_attribute("lang", "it")
    pop.locator('.setNavItem[data-category="appearance"]').click()
    pop.locator("#langSel").click()
    page.get_by_role("menuitem", name="Français", exact=True).click()
    expect(page.locator("#save")).to_have_text("Enregistré")
    expect(page.locator("#wsDot")).to_have_attribute("title", "Enregistré · Enregistrer maintenant")
    expect(page.locator("#tabs")).to_have_attribute("aria-label", "Fichiers du document")
    expect(page.locator("#title")).to_have_text("Draft")
    expect(page.locator("#role")).to_have_text("Propriétaire")
    expect(page.locator("#fitBtn")).to_have_accessible_name("Ajuster à la largeur")
    expect(page.locator("#fitPageBtn")).to_have_accessible_name("Afficher la page entière")
    expect(page.locator("#cm .cm-content")).to_have_attribute("lang", "it")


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
