"""Wave 2B (Editor): paths covering the track.

Format shortcut formats the doc, a second run is stable (idempotent), the
preview still renders a canvas, the Help button opens the link menu (GitHub,
issues, shortcut settings) and the Help menu mirrors it, the toolbar stays one
line (format-on-save + spellcheck live in Settings), spellcheck wiring is per
document, and line wrapping toggles between wrapped and horizontally scrolling
lines.
"""
import re

from helpers import create_doc, open_project, open_settings, register, type_source
from playwright.sync_api import expect

PREVIEW_TIMEOUT = 60_000  # first compile loads the WASM compiler

UNFORMATTED = "#let   x=1\n#let y   =   2\n\n=   Title\n\nText."


def test_9_format_shortcut_preview_shortcuts_spell(page):
    register(page, "e2e_format")
    create_doc(page, "Format doc")
    type_source(page, UNFORMATTED)
    page.keyboard.press("Alt+Shift+F")
    for bit in ("#let x = 1", "#let y = 2", "= Title"):
        expect(page.locator("#cm .cm-content")).to_contain_text(bit)
    before = page.locator("#cm .cm-content").inner_text()
    page.keyboard.press("Alt+Shift+F")  # second run: a no-op (nothing dispatched when stable)
    assert page.locator("#cm .cm-content").inner_text() == before
    expect(page.locator("#preview canvas").first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    expect(page.locator("#tools #fmtSave")).to_have_count(0)  # toolbar: format-on-save lives in Settings now
    expect(page.locator("#tools #spellSel")).to_have_count(0)  # toolbar stays one line: no spell select in it
    page.set_viewport_size({"width": 1920, "height": 900})
    assert page.locator("#tools").evaluate("n => n.getBoundingClientRect().height") < 60
    page.evaluate("() => window.openHelp()")  # Help = rounded link menu (the Help button)
    help = page.locator("#helpOverlay")
    expect(help).to_be_visible()
    assert help.evaluate("n => getComputedStyle(n).backdropFilter") == "none"  # compact anchored popover without fullscreen blur
    expect(page.locator("#helpCard")).to_contain_text("Report an issue")
    expect(page.locator("#helpCard")).to_contain_text("Keyboard shortcuts")
    expect(page.locator("#helpCard")).to_contain_text("Connect your agent")
    expect(page.locator("#helpCard .helpTips")).to_have_count(0)  # no keyboard tips block anymore
    github = page.locator('#helpCard a[href="https://github.com/fl-grtg/typst-editor"]')
    issues = page.locator('#helpCard a[href="https://github.com/fl-grtg/typst-editor/issues"]')
    expect(github.locator(".helpExt svg")).to_have_count(1)  # external links carry a right-edge marker
    expect(issues.locator(".helpExt svg")).to_have_count(1)
    label_box = github.locator(".helpLb").bounding_box()
    external_box = github.locator(".helpExt").bounding_box()
    assert external_box["x"] > label_box["x"] + label_box["width"]  # the marker sits on the far right
    expect(page.locator("#helpCard button.helpItem").locator(".helpExt")).to_have_count(0)  # internal links stay plain
    assert page.locator("#helpCard .helpHead button").evaluate("n => getComputedStyle(n).borderRadius") == "8px"  # square-ish hover, not a circle
    page.keyboard.press("Escape")
    expect(help).not_to_be_visible()
    page.evaluate("() => window.openHelp()")
    page.locator("#helpCard button.helpItem").filter(has_text="Connect your agent").click()  # opens API and agent settings
    pop = page.locator("#setPop")
    expect(pop).to_be_visible()
    expect(pop.locator('.setNavItem[data-category="api"]')).to_have_class(re.compile(r"\bactive\b"))
    expect(pop.locator(".agentRow")).to_contain_text("Paste this prompt into your agent.")
    pop.get_by_role("button", name="Close", exact=True).click()
    expect(pop).not_to_be_visible()
    page.locator('#menubar [data-menu="help"]').click()  # Help menu mirrors the same links
    help_menu = page.locator("#menu")
    expect(help_menu.locator(".ext svg")).to_have_count(2)  # GitHub entries carry the external marker too
    expect(help_menu.get_by_role("button", name="Keyboard shortcuts").locator(".ext")).to_have_count(0)
    help_menu.get_by_text("Keyboard shortcuts").click()
    pop = page.locator("#setPop")
    expect(pop).to_be_visible()
    expect(pop.locator('.setNavItem[data-category="shortcuts"]')).to_have_class(re.compile(r"\bactive\b"))
    expect(pop.locator('[data-shortcut-row="format"]')).to_contain_text("Format document")
    expect(pop.locator('.setNavItem[data-category="shortcuts"]')).to_have_count(1)
    expect(pop.locator("#spellSel")).to_have_count(1)
    pop.locator('.setNavItem[data-category="editor"]').click()  # editor controls live in the Editor view
    pop.locator("#fmtSave").check()  # format on save on: Ctrl+S saves formatted
    expect(pop.locator("#fmtSave")).to_be_checked()
    pop.get_by_role("button", name="Close", exact=True).click()  # settings overlays the editor: close before typing
    expect(pop).not_to_be_visible()
    type_source(page, UNFORMATTED)
    page.keyboard.press("ControlOrMeta+S")
    for bit in ("#let x = 1", "#let y = 2", "= Title"):
        expect(page.locator("#cm .cm-content")).to_contain_text(bit)
    pop = open_settings(page)  # typing closed the dialog: reopen for spellcheck
    pop.locator('.setNavItem[data-category="editor"]').click()
    pop.locator("#spellSel").click()
    page.get_by_role("menuitem", name="German").click()
    expect(pop.locator("#spellSel")).to_have_text("German")
    expect(page.locator('#cm .cm-content')).to_have_attribute('lang', 'de')
    assert page.eval_on_selector("#cm .cm-content", "n => n.getAttribute('spellcheck')") == "true"
    expect(page.locator('#cm .cm-content')).to_have_attribute('autocorrect', 'on')  # CodeMirror defaults these off; grammar extensions need the full set
    expect(page.locator('#cm .cm-content')).to_have_attribute('writingsuggestions', 'true')
    expect(page.locator('#cm .cm-content')).to_have_attribute('data-lt-active', 'true')
    pop.locator("#spellSel").click()
    page.get_by_role("menuitem", name="Off", exact=True).click()
    expect(page.locator('#cm .cm-content')).to_have_attribute('spellcheck', 'false')
    assert page.eval_on_selector("#cm .cm-content", "n => n.getAttribute('lang')") is None
    expect(page.locator('#cm .cm-content')).to_have_attribute('autocorrect', 'off')
    expect(page.locator('#cm .cm-content')).to_have_attribute('writingsuggestions', 'false')
    expect(page.locator('#cm .cm-content')).to_have_attribute('data-lt-active', 'false')
    page.eval_on_selector("#cm .cm-content", "n => { n.setAttribute('spellcheck', 'true'); n.setAttribute('data-lt-active', 'true') }")  # extension detach restores its old values
    expect(page.locator('#cm .cm-content')).to_have_attribute('spellcheck', 'false')
    expect(page.locator('#cm .cm-content')).to_have_attribute('data-lt-active', 'false')


def test_spell_auto_follows_typst_language_and_preserves_nested_prose(page):
    register(page, "spell_prose")
    create_doc(page, "Spelling")
    editor = page.locator("#cm .cm-content")
    for lang in ("de", "en"):
        type_source(page, f'#set text(lang: "{lang}")\n#let note = [#text(fill: blue)[Wortfehler]] <ziel>\n`Quelltext`')
        expect(editor).to_have_attribute("lang", lang)
        # CodeMirror can finish decorating the viewport after it sets the language.
        skipped = page.wait_for_function("""() => {
            const text = [...document.querySelectorAll('#cm .cm-content [spellcheck="false"]')]
                .map(el => el.textContent).join('')
            return ['note', 'blue', '<ziel>', 'Quelltext'].every(word => text.includes(word)) && text
        }""").json_value()
        assert "Wortfehler" not in skipped


def test_10_line_wrap_setting(page):
    register(page, "e2e_wrap")
    create_doc(page, "Wrap doc")
    type_source(page, "Wort " * 400)

    scroller = "#cm .cm-scroller"

    def widths():
        return page.eval_on_selector(scroller, "n => [n.scrollWidth, n.clientWidth]")

    scroll, client = widths()
    assert scroll <= client + 1  # wrapping is on by default

    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="editor"]').click()
    wrap = pop.locator("#wrapSet")
    expect(wrap).to_be_checked()
    wrap.click()
    expect(wrap).not_to_be_checked()
    assert page.eval_on_selector("#cmWrap", "n => n.classList.contains('wrapOff')")
    assert page.evaluate("() => localStorage.getItem('typst_wrap')") == "0"
    scroll, client = widths()
    assert scroll > client * 2  # long lines scroll horizontally
    page.eval_on_selector(scroller, "n => n.scrollLeft = 200")
    assert page.eval_on_selector(scroller, "n => n.scrollLeft") == 200

    page.reload()
    page.wait_for_function("window.__booted === true")
    assert page.eval_on_selector("#cmWrap", "n => n.classList.contains('wrapOff')")
    assert page.evaluate("() => localStorage.getItem('typst_wrap')") == "0"

    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="editor"]').click()
    wrap = pop.locator("#wrapSet")
    expect(wrap).not_to_be_checked()
    wrap.click()
    expect(wrap).to_be_checked()
    assert not page.eval_on_selector("#cmWrap", "n => n.classList.contains('wrapOff')")
    assert page.evaluate("() => localStorage.getItem('typst_wrap')") == "1"


def test_11_shortcut_settings_conflict_reset(page):
    register(page, "e2e_shortcuts")
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="shortcuts"]').click()
    fmt = pop.locator('[data-shortcut-row="format"]')
    save = pop.locator('[data-shortcut-row="save"]')
    categories = page.evaluate("() => Object.fromEntries([...document.querySelectorAll('[data-shortcut-row]')].map(r => [r.dataset.shortcutRow, r.closest('.grp').querySelector('h4').textContent]))")
    assert categories == {
        "commands": "Navigation", "files": "Navigation", "replace": "Navigation", "definition": "Navigation", "rename": "Navigation", "citations": "Navigation",
        "docSymbols": "Navigation", "projectSymbols": "Navigation", "references": "Navigation", "renderPerf": "Preview",
        "home": "Navigation", "allProjects": "Navigation", "currentProject": "Navigation", "projectComments": "Navigation", "modules": "Navigation", "trash": "Navigation",
        "search": "Navigation", "nextTab": "Navigation", "prevTab": "Navigation", "settings": "Navigation", "openHelp": "Navigation", "closeLayer": "Navigation",
        "toggleSidebar": "View", "toggleTheme": "View", "cycleView": "View", "viewEditor": "View", "viewSplit": "View", "viewPreview": "View", "viewWindow": "View",
        "presentation": "View", "toggleWrap": "View",
        "save": "Document", "newProject": "Document", "comment": "Document", "history": "Document", "share": "Document", "exportPdf": "Document",
        "find": "Edit", "findNext": "Edit", "findPrev": "Edit", "bold": "Edit", "italic": "Edit", "underline": "Edit", "format": "Edit",
        "findEnterNext": "Edit", "findEnterPrev": "Edit",
        "complete": "Editor", "toggleComment": "Editor", "moveLineUp": "Editor", "moveLineDown": "Editor", "copyLineUp": "Editor", "copyLineDown": "Editor",
        "deleteLine": "Editor", "toggleFold": "Editor", "foldAll": "Editor", "unfoldAll": "Editor", "accept": "Editor", "dedent": "Editor", "undo": "Editor", "redo": "Editor",
        "zoomIn": "Preview", "zoomOut": "Preview", "zoomReset": "Preview", "fitPage": "Preview", "follow": "Preview",
    }  # six categories, editable actions plus the fixed rows in their scope
    reset_all = pop.locator("[data-shortcut-reset-all]")
    expect(reset_all).to_be_visible()
    expect(reset_all).to_be_disabled()
    expect(reset_all).to_have_attribute("title", "Reset all shortcuts")
    search_box, reset_box = pop.evaluate("""el => ['[data-shortcut-search]', '[data-shortcut-reset-all]']
        .map(selector => el.querySelector(selector).getBoundingClientRect().toJSON())""")
    assert abs(search_box["height"] - reset_box["height"]) <= 1  # square button matches the search height
    assert reset_box["x"] >= search_box["x"] + search_box["width"] + 4  # sits right of the shortened search
    expect(fmt.locator(".shortcutKbd")).to_have_text("Alt+Shift+F")
    expect(save.locator(".shortcutKbd")).to_have_text("Ctrl+S")
    fmt_reset = fmt.locator('[data-shortcut-reset="format"]')
    expect(fmt_reset).to_have_text("")  # icon-only reset keeps hover text
    expect(fmt_reset.locator("svg")).to_have_count(1)
    expect(fmt_reset).to_have_attribute("title", "Reset to default")
    expect(fmt_reset).to_be_hidden()  # default shortcuts have nothing to reset
    fmt_clear = fmt.locator('[data-shortcut-clear="format"]')
    expect(fmt_clear).to_have_attribute("title", "Clear shortcut")
    expect(fmt_clear).to_be_visible()  # every bound shortcut can be cleared

    search = pop.locator("[data-shortcut-search]")
    search.fill("zoom")  # filter by action name
    expect(pop.locator('[data-shortcut-row="zoomReset"]')).to_be_visible()
    expect(pop.locator('[data-shortcut-row="save"]')).to_be_hidden()
    assert page.evaluate("() => { const g = [...document.querySelectorAll('#setPop .shortcutSettings .grp')].find(n => !n.hidden); return g.classList.contains('grpFirst') && getComputedStyle(g).borderTopWidth === '0px' }")  # first visible category has no divider above it
    search.fill("ctrl+s")  # filter by current key combination
    expect(pop.locator('[data-shortcut-row="save"]')).to_be_visible()
    expect(pop.locator('[data-shortcut-row="format"]')).to_be_hidden()
    search.fill("")
    search.click()
    page.keyboard.press("Control+S")  # pressing a combo in the search finds it instead of firing it
    expect(search).to_have_value("Ctrl+S")
    expect(pop.locator('[data-shortcut-row="save"]')).to_be_visible()
    expect(pop.locator('[data-shortcut-row="find"]')).to_be_hidden()
    expect(pop.locator('[data-shortcut-row="format"]')).to_be_hidden()
    search.fill("zzz-no-match")
    expect(pop.locator(".shortcutEmpty")).to_be_visible()
    search.press("Escape")  # Escape clears the filter before closing settings
    expect(search).to_have_value("")
    expect(pop).to_be_visible()
    expect(pop.locator('[data-shortcut-row="save"]')).to_be_visible()

    fmt.locator('[data-shortcut-change="format"]').click()  # leave the view while recording: state resets
    expect(fmt.locator(".shortcutKbd.recording")).to_be_visible()
    expect(fmt.locator(".shortcutKbd.recording")).to_have_attribute("title", "Click to cancel")
    expect(fmt.locator(".shortcutHint")).to_contain_text("Press the shortcut you want.")
    expect(fmt.locator("[data-shortcut-cancel]")).to_have_text("Cancel")  # the banner has its own cancel button
    pop.locator('.setNavItem[data-category="editor"]').click()
    pop.locator('.setNavItem[data-category="shortcuts"]').click()
    fmt = pop.locator('[data-shortcut-row="format"]')
    expect(fmt.locator(".shortcutKbd.recording")).to_have_count(0)
    expect(fmt.locator(".shortcutKbd")).to_have_text("Alt+Shift+F")

    fmt.locator('[data-shortcut-change="format"]').click()
    page.keyboard.press("Control+Alt+K")  # rebind and persist
    expect(fmt.locator(".shortcutKbd")).to_have_text("Ctrl+Alt+K")
    toast = page.locator("#toast")
    expect(toast.locator(".toastAction")).to_have_text("Undo")  # a changed binding can be undone
    toast.locator(".toastAction").click()  # undo keeps Settings open
    assert page.evaluate("() => !('format' in JSON.parse(localStorage.getItem('typst_shortcuts') || '{}'))")
    expect(pop).to_be_visible()
    fmt = pop.locator('[data-shortcut-row="format"]')
    expect(fmt.locator(".shortcutKbd")).to_have_text("Alt+Shift+F")
    fmt.locator('[data-shortcut-change="format"]').click()
    page.keyboard.press("Control+Alt+K")
    expect(fmt.locator(".shortcutKbd")).to_have_text("Ctrl+Alt+K")
    expect(reset_all).to_be_enabled()  # a custom binding enables the global reset
    fmt_reset = fmt.locator('[data-shortcut-reset="format"]')
    expect(fmt_reset).to_be_visible()
    assert fmt_reset.bounding_box()["x"] < fmt.locator(".shortcutKbd").bounding_box()["x"] < fmt.locator('[data-shortcut-clear="format"]').bounding_box()["x"]  # reset left, clear right of the field
    assert page.evaluate("() => { const r = document.querySelector('[data-shortcut-row=\"format\"]'); const k = r.querySelector('.shortcutKeys'); return k.firstElementChild.matches('[data-shortcut-reset]') && k.lastElementChild.matches('[data-shortcut-clear]') && k.children[1].matches('.shortcutKbd') }")
    assert page.eval_on_selector("[data-shortcut-search]", "n => getComputedStyle(n.closest('.shortcutSearch')).borderBottomWidth") == "0px"  # no line under the search
    assert page.eval_on_selector('[data-shortcut-row="format"]', "n => getComputedStyle(n).borderTopWidth") == "0px"  # rows are not divided
    assert page.evaluate("() => [...document.querySelectorAll('#setPop .shortcutSettings .grp')].slice(1).every(g => parseFloat(getComputedStyle(g).borderTopWidth) > 0)")  # categories are divided
    assert page.evaluate("() => JSON.parse(localStorage.getItem('typst_shortcuts'))['format']") == "mod+alt+k"
    page.reload()
    page.wait_for_function("window.__booted === true")
    expect(page.locator("#railAv")).to_be_visible()
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="shortcuts"]').click()
    fmt = pop.locator('[data-shortcut-row="format"]')
    save = pop.locator('[data-shortcut-row="save"]')
    expect(fmt.locator(".shortcutKbd")).to_have_text("Ctrl+Alt+K")

    fmt.locator('[data-shortcut-change="format"]').click()
    page.keyboard.press("Control+S")  # conflict with Save now
    notice = fmt.locator(".shortcutNotice")
    expect(notice).to_contain_text("Ctrl+S is already used by “Save now”.")  # the warning names the combo
    expect(notice).to_contain_text("“Use anyway” removes the other shortcut.")
    view_box = pop.locator(".shortcutSettings").bounding_box()
    note_box = notice.bounding_box()
    assert abs(note_box["x"] - view_box["x"]) <= 1  # the warning spans the list, not an extra indent
    assert abs(note_box["x"] + note_box["width"] - (view_box["x"] + view_box["width"])) <= 1
    assert 8 <= notice.locator(".shortcutNoticeText").bounding_box()["x"] - note_box["x"] <= 14  # warning text has a readable inset
    use_anyway = notice.locator("[data-shortcut-use]")
    discard = notice.locator("[data-shortcut-discard]")
    expect(use_anyway).to_have_attribute("title", "Removes the other shortcut")
    expect(discard).to_have_text("Discard")
    expect(discard).to_have_attribute("title", "Discard change")
    expect(fmt.locator(".shortcutKbd")).to_have_text("Ctrl+S")  # the attempted combo stays visible
    expect(fmt.locator(".shortcutKbd")).to_have_class(re.compile(r"\bpending\b"))
    page.keyboard.press("Escape")  # leave the conflict editor, not the settings
    expect(notice).to_have_count(0)
    expect(pop).to_be_visible()
    expect(fmt.locator(".shortcutKbd")).to_have_text("Ctrl+Alt+K")
    expect(fmt.locator(".shortcutKbd")).not_to_have_class(re.compile(r"\bpending\b"))
    fmt.locator('[data-shortcut-change="format"]').click()
    page.keyboard.press("Control+S")
    notice = fmt.locator(".shortcutNotice")
    notice.locator("[data-shortcut-discard]").click()  # discard keeps both bindings
    expect(notice).to_have_count(0)
    expect(pop).to_be_visible()
    expect(fmt.locator(".shortcutKbd")).to_have_text("Ctrl+Alt+K")
    expect(fmt.locator(".shortcutKbd")).not_to_have_class(re.compile(r"\bpending\b"))
    expect(save.locator(".shortcutKbd")).to_have_text("Ctrl+S")
    fmt.locator('[data-shortcut-change="format"]').click()
    page.keyboard.press("Control+S")
    notice = fmt.locator(".shortcutNotice")
    notice.locator("[data-shortcut-use]").click()  # use anyway: Save now is unbound
    expect(save.locator(".shortcutUnset")).to_have_text("Not set")
    expect(fmt.locator(".shortcutKbd")).to_have_text("Ctrl+S")
    toast = page.locator("#toast")
    expect(toast.locator(".toastAction")).to_have_text("Undo")
    toast.locator(".toastAction").click()  # undo restores the replaced binding too
    expect(pop).to_be_visible()  # undo never closes Settings
    fmt = pop.locator('[data-shortcut-row="format"]')
    save = pop.locator('[data-shortcut-row="save"]')
    expect(fmt.locator(".shortcutKbd")).to_have_text("Ctrl+Alt+K")
    expect(save.locator(".shortcutKbd")).to_have_text("Ctrl+S")
    fmt.locator('[data-shortcut-change="format"]').click()
    page.keyboard.press("Control+S")
    notice = fmt.locator(".shortcutNotice")
    notice.locator("[data-shortcut-use]").click()
    expect(save.locator(".shortcutUnset")).to_have_text("Not set")
    expect(fmt.locator(".shortcutKbd")).to_have_text("Ctrl+S")

    fmt.locator('[data-shortcut-reset="format"]').click()  # reset back to the default
    expect(fmt.locator(".shortcutKbd")).to_have_text("Alt+Shift+F")
    expect(fmt.locator('[data-shortcut-reset="format"]')).to_be_hidden()
    save.locator('[data-shortcut-reset="save"]').click()
    expect(save.locator(".shortcutKbd")).to_have_text("Ctrl+S")
    expect(save.locator('[data-shortcut-reset="save"]')).to_be_hidden()
    assert page.evaluate("() => localStorage.getItem('typst_shortcuts')") is None
    expect(reset_all).to_be_disabled()  # everything is default again

    fmt.locator('[data-shortcut-change="format"]').click()
    page.keyboard.press("Control+Alt+K")
    fmt.locator('[data-shortcut-reset="format"]').click()
    expect(fmt.locator(".shortcutKbd")).to_have_text("Alt+Shift+F")
    expect(page.locator("#toast .toastAction")).to_have_text("Undo")
    page.locator("#toast .toastAction").hover()
    page.locator("#toast .toastAction").click()  # undo a reset restores the custom binding
    expect(pop).to_be_visible()  # undo keeps Settings open
    fmt = pop.locator('[data-shortcut-row="format"]')
    expect(fmt.locator(".shortcutKbd")).to_have_text("Ctrl+Alt+K")
    fmt.locator('[data-shortcut-reset="format"]').click()
    expect(fmt.locator(".shortcutKbd")).to_have_text("Alt+Shift+F")

    zoom = pop.locator('[data-shortcut-row="zoomReset"]')
    zoom.locator('[data-shortcut-change="zoomReset"]').click()
    expect(zoom.locator(".shortcutKbd.recording")).to_be_visible()
    zoom.locator('[data-shortcut-change="zoomReset"]').click()  # clicking the field cancels recording
    expect(zoom.locator(".shortcutKbd")).to_have_text("Ctrl+0")
    close_layer = pop.locator('[data-shortcut-row="closeLayer"]')
    expect(close_layer.locator(".shortcutKbd")).to_have_text("Esc")
    expect(close_layer.locator(".shortcutFixed")).to_have_attribute("title", "Fixed key")
    expect(close_layer.locator("[data-shortcut-clear]")).to_have_count(0)
    expect(close_layer.locator("[data-shortcut-reset]")).to_have_count(0)
    expect(close_layer.locator("[data-shortcut-change]")).to_have_count(0)
    zoom.locator('[data-shortcut-change="zoomReset"]').click()
    page.keyboard.press("Escape")  # fixed rows do not conflict: Esc can be recorded, then reset away
    expect(zoom.locator(".shortcutNotice")).to_have_count(0)
    expect(zoom.locator(".shortcutKbd")).to_have_text("Esc")
    zoom.locator('[data-shortcut-reset="zoomReset"]').click()
    expect(zoom.locator(".shortcutKbd")).to_have_text("Ctrl+0")
    expect(zoom.locator(".shortcutKbd.recording")).to_have_count(0)
    expect(zoom.locator(".shortcutHint")).to_have_count(0)

    zoom.locator('[data-shortcut-change="zoomReset"]').click()
    page.evaluate("() => document.dispatchEvent(new KeyboardEvent('keydown', {key: 'r', ctrlKey: true, bubbles: true, cancelable: true}))")
    notice = zoom.locator(".shortcutNotice")
    expect(notice).to_contain_text("Ctrl+R is reserved by the browser.")  # browser keys warn in place too
    expect(notice).to_contain_text("Choose a different shortcut.")
    expect(notice.locator("[data-shortcut-use]")).to_have_count(0)  # a browser key cannot be used anyway
    expect(zoom.locator(".shortcutKbd")).to_have_text("Ctrl+R")  # the attempted combo stays visible
    expect(zoom.locator(".shortcutKbd")).to_have_class(re.compile(r"\bpending\b"))
    notice.locator("[data-shortcut-discard]").click()
    expect(zoom.locator(".shortcutKbd")).to_have_text("Ctrl+0")

    zoom.locator('[data-shortcut-change="zoomReset"]').click()
    page.keyboard.press("Backspace")  # Backspace is recorded, not a clear command
    expect(zoom.locator(".shortcutKbd")).to_have_text("⌫")
    zoom_clear = zoom.locator('[data-shortcut-clear="zoomReset"]')
    expect(zoom_clear).to_be_visible()  # a bound shortcut can still be cleared
    expect(zoom_clear).to_be_enabled()
    content = pop.locator(".setContent")  # a settings change re-renders without jumping to the top
    before = content.evaluate("n => { n.scrollTop = n.scrollHeight; return n.scrollTop }")
    assert before > 0
    zoom.locator('[data-shortcut-reset="zoomReset"]').click()
    expect(zoom.locator(".shortcutKbd")).to_have_text("Ctrl+0")
    after = content.evaluate("n => n.scrollTop")
    assert abs(after - before) <= 2, (before, after)
    save.locator('[data-shortcut-change="save"]').click()
    page.keyboard.press("Alt+Shift+F")  # conflict with Format's default
    notice = save.locator(".shortcutNotice")
    expect(notice).to_contain_text("Format document")
    notice.locator("[data-shortcut-use]").click()
    expect(fmt.locator(".shortcutUnset")).to_have_text("Not set")
    fmt.locator('[data-shortcut-reset="format"]').click()  # reset conflicts with Save's custom binding
    notice = fmt.locator(".shortcutNotice")
    expect(notice).to_contain_text("Save now")
    notice.locator("[data-shortcut-use]").click()
    expect(fmt.locator(".shortcutKbd")).to_have_text("Alt+Shift+F")
    expect(save.locator(".shortcutUnset")).to_have_text("Not set")
    save.locator('[data-shortcut-reset="save"]').click()
    expect(save.locator(".shortcutKbd")).to_have_text("Ctrl+S")

    save_clear = save.locator('[data-shortcut-clear="save"]')
    expect(save_clear).to_be_visible()
    expect(save_clear).to_have_attribute("title", "Clear shortcut")
    save_clear.click()  # clear removes the binding entirely
    expect(save.locator(".shortcutUnset")).to_have_text("Not set")
    expect(save_clear).to_be_visible()  # the clear button stays, grayed out
    expect(save_clear).to_be_disabled()
    expect(save.locator('[data-shortcut-reset="save"]')).to_be_visible()
    assert page.evaluate("() => JSON.parse(localStorage.getItem('typst_shortcuts'))['save']") == ""
    search = pop.locator("[data-shortcut-search]")
    search.fill("not set")  # unset shortcuts are searchable by state
    expect(save).to_be_visible()
    expect(pop.locator('[data-shortcut-row="format"]')).to_be_hidden()
    search.fill("")
    search.click()
    page.keyboard.press("Control+Shift+X")  # any combo is accepted in the search, even an unbound one
    expect(search).to_have_value("Ctrl+Shift+X")
    expect(pop.locator(".shortcutEmpty")).to_be_visible()
    search.fill("")
    search.click()
    page.keyboard.press("Control+Alt+T")  # a modified combo stays searchable
    expect(search).to_have_value("Ctrl+Alt+T")
    expect(pop.locator(".shortcutEmpty")).to_be_visible()
    search.fill("")
    search.click()
    page.keyboard.press("Control+S")  # an unset shortcut's default combo is still findable while searching
    expect(search).to_have_value("Ctrl+S")
    expect(save).to_be_visible()
    expect(pop.locator('[data-shortcut-row="find"]')).to_be_hidden()
    search.fill("")
    save.locator('[data-shortcut-reset="save"]').click()
    expect(save.locator(".shortcutKbd")).to_have_text("Ctrl+S")

    pop.locator('.setNavItem[data-category="appearance"]').click()  # German key names: Strg, Umschalt, Eingabe, Bild ↑/↓
    page.click("#langSel")
    page.get_by_role("menuitem", name="Deutsch").click()
    pop.locator('.setNavItem[data-category="shortcuts"]').click()
    expect(pop.locator('[data-shortcut-row="save"] .shortcutKbd')).to_have_text("Strg+S")
    expect(pop.locator('[data-shortcut-row="findEnterNext"] .shortcutKbd')).to_have_text("↵")  # keys show their glyph, not a word
    expect(pop.locator('[data-shortcut-row="findEnterPrev"] .shortcutKbd')).to_have_text("Umschalt+↵")
    expect(pop.locator('[data-shortcut-row="accept"] .shortcutKbd')).to_have_text("⇥")
    expect(pop.locator('[data-shortcut-row="dedent"] .shortcutKbd')).to_have_text("Umschalt+⇥")
    expect(pop.locator('[data-shortcut-row="complete"] .shortcutKbd')).to_have_text("Strg+␣")
    next_tab = pop.locator('[data-shortcut-row="nextTab"] .shortcutKbd')
    prev_tab = pop.locator('[data-shortcut-row="prevTab"] .shortcutKbd')
    expect(next_tab).to_have_text("Strg+Alt+Bild↓")
    expect(prev_tab).to_have_text("Strg+Alt+Bild↑")
    expect(next_tab.locator(".shortcutKeyWithArrow .shortcutArrow svg")).to_have_count(1)  # the arrow is the same icon as on arrow keys
    expect(prev_tab.locator(".shortcutKeyWithArrow .shortcutArrow svg")).to_have_count(1)
    for row_id in ("findEnterNext", "findEnterPrev", "accept", "dedent", "complete", "zoomIn", "zoomOut"):
        expect(pop.locator(f'[data-shortcut-row="{row_id}"] .shortcutIcon svg')).to_have_count(1)
    expect(pop.locator('[data-shortcut-row="zoomIn"] .shortcutKbd')).to_have_text("Strg++")
    expect(pop.locator('[data-shortcut-row="zoomOut"] .shortcutKbd')).to_have_text("Strg+−")
    expect(pop.locator('[data-shortcut-row="zoomReset"] .shortcutKbd')).to_have_text("Strg+0")
    expect(pop.locator('[data-shortcut-row="save"] [data-shortcut-reset="save"]')).to_have_attribute("title", "Auf Standard zurücksetzen")
    search = pop.locator("[data-shortcut-search]")
    expect(search).to_have_attribute("placeholder", "Tastenkürzel oder Kombination suchen…")
    search.fill("Bild ↓")  # search matches the localized key names
    expect(pop.locator('[data-shortcut-row="nextTab"]')).to_be_visible()
    expect(pop.locator('[data-shortcut-row="save"]')).to_be_hidden()
    search.fill("Eingabe")  # spelled-out key names still find glyph bindings
    expect(pop.locator('[data-shortcut-row="findEnterNext"]')).to_be_visible()
    expect(pop.locator('[data-shortcut-row="nextTab"]')).to_be_hidden()
    search.fill("")
    search.click()
    page.keyboard.press("Control+Alt+PageDown")  # typed combos use the localized key names
    expect(search).to_have_value("Strg+Alt+Bild ↓")
    expect(pop.locator('[data-shortcut-row="nextTab"]')).to_be_visible()
    expect(pop.locator('[data-shortcut-row="save"]')).to_be_hidden()
    search.press("Escape")
    expect(search).to_have_value("")
    expect(pop.locator('[data-shortcut-row="save"]')).to_be_visible()
    save_clear = pop.locator('[data-shortcut-row="save"] [data-shortcut-clear="save"]')
    expect(save_clear).to_have_attribute("title", "Kürzel entfernen")
    save_clear.click()
    expect(pop.locator('[data-shortcut-row="save"] .shortcutUnset')).to_have_text("Nicht belegt")
    expect(save_clear).to_be_visible()
    expect(save_clear).to_be_disabled()
    search = pop.locator("[data-shortcut-search]")
    search.fill("nicht gesetzt")  # localized unset search words
    expect(pop.locator('[data-shortcut-row="save"]')).to_be_visible()
    expect(pop.locator('[data-shortcut-row="format"]')).to_be_hidden()
    search.fill("")
    search.click()
    page.keyboard.press("Control+S")  # unset defaults use the localized key labels too
    expect(search).to_have_value("Strg+S")
    expect(pop.locator('[data-shortcut-row="save"]')).to_be_visible()
    expect(pop.locator('[data-shortcut-row="format"]')).to_be_hidden()
    search.fill("")
    pop.locator('[data-shortcut-row="save"] [data-shortcut-reset="save"]').click()
    expect(pop.locator('[data-shortcut-row="save"] .shortcutKbd')).to_have_text("Strg+S")

    reset_all = pop.locator("[data-shortcut-reset-all]")
    expect(reset_all).to_have_attribute("title", "Alle Kürzel zurücksetzen")
    expect(reset_all).to_be_disabled()  # no custom shortcuts left
    fmt = pop.locator('[data-shortcut-row="format"]')
    fmt.locator('[data-shortcut-change="format"]').click()
    page.keyboard.press("Control+Alt+K")
    expect(fmt.locator(".shortcutKbd")).to_have_text("Strg+Alt+K")
    expect(reset_all).to_be_enabled()
    fmt.locator('[data-shortcut-change="format"]').click()
    page.keyboard.press("Control+S")
    notice = fmt.locator(".shortcutNotice")
    expect(notice).to_contain_text("Strg+S ist belegt durch „Jetzt speichern“.")
    expect(notice).to_contain_text("„Trotzdem verwenden“ entfernt das andere Kürzel.")
    expect(notice.locator("[data-shortcut-discard]")).to_have_text("Verwerfen")
    expect(notice.locator("[data-shortcut-use]")).to_have_text("Trotzdem verwenden")
    page.keyboard.press("Escape")  # dismisses only the warning
    expect(notice).to_have_count(0)
    expect(pop).to_be_visible()
    expect(fmt.locator(".shortcutKbd")).to_have_text("Strg+Alt+K")
    reset_all.click()  # one click restores every default at once, after a confirmation
    expect(page.locator("#modal")).to_be_visible()
    expect(page.locator("#mHead")).to_contain_text("Alle Tastenkürzel auf die Standardwerte zurücksetzen?")
    expect(page.locator("#mYes")).to_have_text("Alle zurücksetzen")
    page.locator("#mYes").click()
    expect(fmt.locator(".shortcutKbd")).to_have_text("Alt+Umschalt+F")
    expect(reset_all).to_be_disabled()
    assert page.evaluate("() => localStorage.getItem('typst_shortcuts')") is None


def test_12_shortcut_safety_and_behavior(page):
    register(page, "e2e_shortcuts_safe")
    create_doc(page, "Shortcut safety")
    type_source(page, UNFORMATTED)

    # A repeated key is still handled (and its browser default is suppressed).
    assert page.evaluate("() => !document.dispatchEvent(new KeyboardEvent('keydown', {key: 's', ctrlKey: true, repeat: true, bubbles: true, cancelable: true}))")

    # Non-Latin layouts fall back to the physical key: Cyrillic key + code KeyF formats.
    page.evaluate("() => document.dispatchEvent(new KeyboardEvent('keydown', {key: 'а', code: 'KeyF', altKey: true, shiftKey: true, bubbles: true, cancelable: true}))")
    for bit in ("#let x = 1", "#let y = 2", "= Title"):
        expect(page.locator("#cm .cm-content")).to_contain_text(bit)

    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="shortcuts"]').click()
    fmt = pop.locator('[data-shortcut-row="format"]')
    search = pop.locator("[data-shortcut-search]")

    # Clicking another field cancels recording before it can swallow typed text.
    fmt.locator('[data-shortcut-change="format"]').click()
    expect(fmt.locator(".shortcutKbd.recording")).to_be_visible()
    search.click()
    page.keyboard.type("zoom")
    expect(search).to_have_value("zoom")
    expect(fmt.locator(".shortcutHint")).to_have_count(0)
    expect(fmt.locator(".shortcutKbd")).to_have_text("Alt+Shift+F")
    search.fill("")

    # Esc is recordable even though its fixed row stays read-only; reset restores the format default.
    fmt.locator('[data-shortcut-change="format"]').click()
    expect(fmt.locator(".shortcutHint")).to_contain_text("Press the shortcut you want.")
    page.keyboard.press("Escape")
    expect(fmt.locator(".shortcutNotice")).to_have_count(0)
    expect(fmt.locator(".shortcutKbd")).to_have_text("Esc")
    fmt.locator('[data-shortcut-reset="format"]').click()
    expect(fmt.locator(".shortcutKbd.recording")).to_have_count(0)
    expect(fmt.locator(".shortcutKbd")).to_have_text("Alt+Shift+F")

    # Clearing a binding offers undo in the toast. Hovering pauses its 8 s timer while we act.
    fmt.locator('[data-shortcut-clear="format"]').click()
    toast = page.locator("#toast")
    toast.locator(".toastAction").hover()
    expect(fmt.locator(".shortcutUnset")).to_have_text("Not set")
    expect(toast.locator(".toastAction")).to_have_text("Undo")
    toast.locator(".toastAction").click()
    assert page.evaluate("() => !('format' in JSON.parse(localStorage.getItem('typst_shortcuts') || '{}'))")
    expect(pop).to_be_visible()  # undo keeps Settings open
    fmt = pop.locator('[data-shortcut-row="format"]')
    expect(fmt.locator(".shortcutKbd")).to_have_text("Alt+Shift+F")

    # '=' and '+' are the same zoom key: rebinding zoomReset to Ctrl+= conflicts with zoomIn.
    zoom = pop.locator('[data-shortcut-row="zoomReset"]')
    zoom.locator('[data-shortcut-change="zoomReset"]').click()
    page.evaluate("() => document.dispatchEvent(new KeyboardEvent('keydown', {key: '=', ctrlKey: true, bubbles: true, cancelable: true}))")
    expect(zoom.locator(".shortcutNotice")).to_contain_text("Zoom preview in")
    page.keyboard.press("Escape")
    expect(zoom.locator(".shortcutNotice")).to_have_count(0)
    expect(zoom.locator(".shortcutKbd")).to_have_text("Ctrl+0")

    find = pop.locator('[data-shortcut-row="find"]')
    find.locator('[data-shortcut-change="find"]').click()
    page.keyboard.press("Control+Alt+F")
    expect(find.locator(".shortcutKbd")).to_have_text("Ctrl+Alt+F")

    # Reset all asks first; cancelling keeps the custom binding.
    reset_all = pop.locator("[data-shortcut-reset-all]")
    reset_all.click()
    expect(page.locator("#modal")).to_be_visible()
    expect(page.locator("#mHead")).to_contain_text("Reset all shortcuts to their defaults?")
    page.locator("#mNo").click()
    expect(find.locator(".shortcutKbd")).to_have_text("Ctrl+Alt+F")
    reset_all.click()
    page.locator("#mYes").click()
    expect(find.locator(".shortcutKbd")).to_have_text("Ctrl+F")

    # A rebound shortcut really fires outside Settings.
    find.locator('[data-shortcut-change="find"]').click()
    page.keyboard.press("Control+Alt+F")
    expect(find.locator(".shortcutKbd")).to_have_text("Ctrl+Alt+F")
    pop.get_by_role("button", name="Close", exact=True).click()
    expect(pop).not_to_be_visible()
    page.click("#cm .cm-content")
    page.keyboard.press("Control+Alt+F")
    expect(page.locator("#find")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator("#find")).not_to_be_visible()

    # A cleared shortcut no longer fires.
    open_settings(page)
    pop.locator('.setNavItem[data-category="shortcuts"]').click()
    find = pop.locator('[data-shortcut-row="find"]')
    find.locator('[data-shortcut-clear="find"]').click()
    expect(find.locator(".shortcutUnset")).to_have_text("Not set")
    pop.get_by_role("button", name="Close", exact=True).click()
    page.click("#cm .cm-content")
    page.keyboard.press("Control+F")
    expect(page.locator("#find")).not_to_be_visible()
    page.keyboard.press("Escape")

    # A cleared binding no longer advertises its old key in the menu (undo restores it).
    open_settings(page)
    pop.locator('.setNavItem[data-category="shortcuts"]').click()
    save = pop.locator('[data-shortcut-row="save"]')
    save.locator('[data-shortcut-clear="save"]').click()
    expect(save.locator(".shortcutUnset")).to_have_text("Not set")
    # Hover pauses the undo toast timer; the intervening clicks go through DOM clicks so the pointer (and pause) stays put.
    page.locator("#toast .toastAction").hover()
    pop.get_by_role("button", name="Close", exact=True).evaluate("b => b.click()")
    page.locator('#menubar [data-menu="file"]').evaluate("b => b.click()")
    save_item = page.locator("#menu button").filter(has_text="Save now")
    expect(save_item).to_have_count(1)
    expect(save_item.locator(".kbd")).to_have_count(0)
    page.keyboard.press("Escape")
    expect(page.locator("#toast .toastAction")).to_be_visible()
    page.locator("#toast .toastAction").click()
    open_settings(page)
    pop.locator('.setNavItem[data-category="shortcuts"]').click()
    expect(pop.locator('[data-shortcut-row="save"] .shortcutKbd')).to_have_text("Ctrl+S")
    pop.get_by_role("button", name="Close", exact=True).click()

    # Opening Help again while it is open keeps the original focus restore target.
    page.locator("#navToggle").focus()
    page.evaluate("() => window.openHelp()")
    expect(page.locator("#helpOverlay")).to_be_visible()
    page.evaluate("() => window.openHelp()")
    page.wait_for_timeout(60)
    expect(page.locator("#helpOverlay")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator("#helpOverlay")).not_to_be_visible()
    assert page.evaluate("() => document.activeElement && document.activeElement.id") == "navToggle"

    # Switching the language clears a stale localized shortcut filter.
    open_settings(page)
    pop.locator('.setNavItem[data-category="shortcuts"]').click()
    search = pop.locator("[data-shortcut-search]")
    search.fill("ctrl+s")
    expect(pop.locator('[data-shortcut-row="save"]')).to_be_visible()
    pop.locator('.setNavItem[data-category="appearance"]').click()
    page.click("#langSel")
    page.get_by_role("menuitem", name="Deutsch").click()
    pop.locator('.setNavItem[data-category="shortcuts"]').click()
    expect(search).to_have_value("")
    expect(pop.locator('[data-shortcut-row="save"]')).to_be_visible()
    expect(pop.locator('[data-shortcut-row="save"] .shortcutKbd')).to_have_text("Strg+S")


def test_13_shortcut_fallbacks_and_fixed_rows(page):
    register(page, "e2e_sc_fallback")
    create_doc(page, "Shortcut fallbacks")
    type_source(page, "abc")

    # Tab is recordable, while the fixed Tab row itself stays read-only.
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="shortcuts"]').click()
    accept = pop.locator('[data-shortcut-row="accept"]')
    expect(accept.locator(".shortcutFixed")).to_have_attribute("title", "Fixed key")
    expect(accept.locator("[data-shortcut-change]")).to_have_count(0)
    expect(accept.locator("[data-shortcut-clear]")).to_have_count(0)
    zoom = pop.locator('[data-shortcut-row="zoomReset"]')
    zoom.locator('[data-shortcut-change="zoomReset"]').click()
    page.keyboard.press("Tab")
    expect(zoom.locator(".shortcutNotice")).to_have_count(0)
    expect(zoom.locator(".shortcutKbd")).to_have_text("⇥")
    zoom.locator('[data-shortcut-reset="zoomReset"]').click()
    expect(zoom.locator(".shortcutKbd")).to_have_text("Ctrl+0")
    pop.get_by_role("button", name="Close", exact=True).click()

    # The fixed editor binding still indents and dedents.
    page.click("#cm .cm-content")
    page.keyboard.press("Control+Home")
    page.keyboard.press("Tab")
    assert page.evaluate(r"() => /^\s+abc/.test(document.querySelector('#cm .cm-line').textContent)")
    assert page.evaluate("() => document.querySelector('#cm').contains(document.activeElement)")
    page.keyboard.press("Shift+Tab")
    assert page.evaluate("() => /^abc/.test(document.querySelector('#cm .cm-line').textContent)")

    # A modifier-less F-key works inside the editor; it is not mistaken for typing.
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="shortcuts"]').click()
    fmt = pop.locator('[data-shortcut-row="format"]')
    fmt.locator('[data-shortcut-change="format"]').click()
    page.keyboard.press("F3")
    expect(fmt.locator(".shortcutKbd")).to_have_text("F3")
    pop.get_by_role("button", name="Close", exact=True).click()
    type_source(page, UNFORMATTED)
    page.keyboard.press("F3")
    for bit in ("#let x = 1", "#let y = 2", "= Title"):
        expect(page.locator("#cm .cm-content")).to_contain_text(bit)

    # Escape is fixed and still closes Settings.
    pop = open_settings(page)
    expect(pop).to_be_visible()
    page.keyboard.press("Escape")
    expect(pop).not_to_be_visible()

    # The menubar proxy respects context guards instead of running blindly.
    page.click("#cm .cm-content")
    assert page.evaluate("() => window.scRunShortcut('openHelp')") is False
    expect(page.locator("#helpOverlay")).not_to_be_visible()


def test_14_shortcut_registry_runs_app_actions(page):
    register(page, "e2e_sc_actions")
    create_doc(page, "Shortcut actions")

    # Rail tooltips carry the live combo, and the menu shows the same key.
    expect(page.locator('.sbRail [data-rail="trash"]')).to_have_attribute("title", "Trash (Alt+Shift+T)")
    expect(page.locator('.sbRail [data-rail="trash"]')).to_have_attribute("aria-keyshortcuts", "Alt+Shift+T")
    page.locator('#menubar [data-menu="view"]').click()
    toggle_item = page.locator("#menu button").filter(has_text="Toggle sidebar")
    expect(toggle_item.locator(".kbd")).to_have_text("Alt+Shift+S")
    page.keyboard.press("Escape")

    # Navigation and view actions run without touching the mouse.
    page.keyboard.press("Alt+Shift+T")
    expect(page.locator("#trashSide")).to_be_visible()
    page.keyboard.press("Alt+Shift+H")
    expect(page.locator("#title")).to_have_text("Welcome")
    expect(page.locator("#welcome")).to_be_visible()
    open_project(page, "Shortcut actions")

    page.keyboard.press("Alt+Shift+D")
    first_theme = page.evaluate("() => document.documentElement.getAttribute('data-theme')")
    page.keyboard.press("Alt+Shift+D")
    second_theme = page.evaluate("() => document.documentElement.getAttribute('data-theme')")
    assert first_theme in ("light", "dark")
    assert second_theme in ("light", "dark")
    assert first_theme != second_theme

    expect(page.locator("#navToggle")).to_have_attribute("aria-pressed", "true")
    page.keyboard.press("Alt+Shift+S")
    expect(page.locator("#navToggle")).to_have_attribute("aria-pressed", "false")
    page.keyboard.press("Alt+Shift+S")
    expect(page.locator("#navToggle")).to_have_attribute("aria-pressed", "true")

    page.keyboard.press("Alt+Shift+V")
    expect(page.locator("#vRead")).to_have_attribute("aria-pressed", "true")
    page.keyboard.press("Alt+Shift+V")
    expect(page.locator("#vEdit")).to_have_attribute("aria-pressed", "true")
    page.keyboard.press("Alt+Shift+V")
    expect(page.locator("#vSplit")).to_have_attribute("aria-pressed", "true")

    # Ctrl+K focuses the project search when that panel is open, and opens the full search from the collapsed rail.
    page.keyboard.press("Control+K")
    assert page.evaluate("() => document.activeElement && document.activeElement.id") == "wsQ"
    assert page.evaluate("() => document.getElementById('wsQ').selectionStart === 0 && document.getElementById('wsQ').selectionEnd === document.getElementById('wsQ').value.length")
    page.keyboard.press("Alt+Shift+S")
    expect(page.locator("#navToggle")).to_have_attribute("aria-pressed", "false")
    page.keyboard.press("Control+K")
    expect(page.locator("#side .sbPanel")).to_be_visible()
    expect(page.locator("#navToggle")).to_have_attribute("aria-pressed", "true")
    page.wait_for_function("document.activeElement && document.activeElement.id === 'q'")

    # Ctrl+, toggles Settings; ? jumps straight to the shortcut pane.
    page.keyboard.press("Control+,")
    pop = page.locator("#setPop")
    expect(pop).to_be_visible()
    page.keyboard.press("Control+,")
    expect(pop).not_to_be_visible()
    page.locator("#navToggle").focus()
    page.keyboard.press("?")
    expect(pop).to_be_visible()
    expect(pop.locator('.setNavItem[data-category="shortcuts"]')).to_have_class(re.compile(r"\bactive\b"))
    page.keyboard.press("Escape")
    expect(pop).not_to_be_visible()

    # CodeMirror line commands now come from the registry.
    type_source(page, "one\ntwo\nthree")
    page.keyboard.press("Control+Home")
    page.keyboard.press("Alt+ArrowDown")
    assert page.evaluate("() => [...document.querySelectorAll('#cm .cm-line')].map(n => n.textContent).slice(0, 3)") == ["two", "one", "three"]

    type_source(page, "alpha\nbeta")
    page.keyboard.press("Control+Home")
    page.keyboard.press("Control+/")
    assert page.evaluate("() => document.querySelector('#cm .cm-line').textContent") == "// alpha"
    page.keyboard.press("Control+/")
    assert page.evaluate("() => document.querySelector('#cm .cm-line').textContent") == "alpha"

    type_source(page, "#block[\n  one\n]\nafter")
    page.keyboard.press("Control+Home")
    expect(page.locator("#cm .foldMk.fold-open").first).to_be_attached()  # parsed: the block is foldable
    page.keyboard.press("Control+.")
    expect(page.locator("#cm .cm-foldPlaceholder").first).to_be_visible()
    page.keyboard.press("Control+.")
    expect(page.locator("#cm .cm-foldPlaceholder")).to_have_count(0)

    # Clearing moveLineDown really clears it: no hidden CodeMirror fallback remains.
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="shortcuts"]').click()
    row = pop.locator('[data-shortcut-row="moveLineDown"]')
    row.locator('[data-shortcut-clear="moveLineDown"]').click()
    expect(row.locator(".shortcutUnset")).to_have_text("Not set")
    page.keyboard.press("Escape")
    expect(pop).not_to_be_visible()
    type_source(page, "one\ntwo\nthree")
    page.keyboard.press("Control+Home")
    page.keyboard.press("Alt+ArrowDown")
    assert page.evaluate("() => [...document.querySelectorAll('#cm .cm-line')].map(n => n.textContent).slice(0, 3)") == ["one", "two", "three"]

    # Ctrl+G and Enter both step through find hits.
    type_source(page, "alpha beta alpha beta")
    page.keyboard.press("Control+F")
    expect(page.locator("#find")).to_be_visible()
    page.fill("#fQ", "alpha")
    expect(page.locator("#fN")).to_have_text("1/2")
    page.keyboard.press("Control+G")
    expect(page.locator("#fN")).to_have_text("2/2")
    page.keyboard.press("Enter")
    expect(page.locator("#fN")).to_have_text("1/2")
    page.keyboard.press("Escape")

    # Tab still indents through the fixed CodeMirror keymap.
    type_source(page, "abc")
    page.keyboard.press("Control+Home")
    page.keyboard.press("Tab")
    assert page.evaluate(r"() => /^\s+abc/.test(document.querySelector('#cm .cm-line').textContent)")

    # Reset zoom lands on 100 percent.
    page.click("#zPlus")
    page.keyboard.press("Control+0")
    expect(page.locator("#zoomV")).to_have_text("100%")
