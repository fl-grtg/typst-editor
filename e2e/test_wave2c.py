"""2C: gallery creation (desktop) + tour."""
from helpers import full_sidebar, register
from playwright.sync_api import expect


def _skip_tour(page, name):
    register(page, name)
    expect(page.locator("#tourCard")).to_have_count(0)



def _new_from_gallery(page, card_text, title):
    full_sidebar(page)
    page.click("#new")
    expect(page.locator("#mHead")).to_have_text("New project")
    page.locator("#galGrid .pk", has_text=card_text).first.click()
    page.fill("#mInp", title)
    page.click("#mYes")
    expect(page.locator("#title")).to_have_text(title)
    expect(page.locator("#wsHead .fhd.project")).to_contain_text(title)


def test_gallery_paper_under_30s(page):
    _skip_tour(page, "e2e_gallery")
    _new_from_gallery(page, "Paper", "Gal Paper")
    expect(page.locator("#cm .cm-content")).to_contain_text("A Short Paper")


def test_welcome_gallery_shortcut_preselects_template(page):
    register(page, "welcome_slides")
    page.locator("#welcome").get_by_role("button", name="Slides").click()
    expect(page.locator('#galGrid [aria-pressed="true"]')).to_contain_text("Slides")
    page.fill("#mInp", "Talk")
    page.click("#mYes")
    expect(page.locator("#cm .cm-content")).to_contain_text("presentation-16-9")


def test_gallery_keyboard_selection_updates_preview_and_created_document(page):
    register(page, "gallery_keys")
    page.click("#new")
    page.press("#mInp", "Tab")
    page.keyboard.press("ArrowDown")
    expect(page.locator('#galGrid [aria-pressed="true"]')).to_have_text("Report")
    expect(page.locator(".galPreview")).to_contain_text("A4 with title + intro")
    page.keyboard.press("End")
    expect(page.locator(".galPreview")).to_contain_text("Title page + chapters")
    page.fill("#mInp", "Keyboard thesis")
    page.press("#mInp", "Enter")
    expect(page.locator("#cm .cm-content")).to_contain_text("Thesis Title")


def test_upload_typ_keeps_each_mode_and_creates_a_new_project(page):
    register(page, "gallery_upload")
    page.click("#new")
    dialog = page.get_by_role("dialog", name="New project")
    dialog.get_by_label("Project name").fill("My report")
    dialog.get_by_role("button", name="Report").click()
    dialog.get_by_role("button", name="Upload project").click()
    expect(page.locator("#mYes")).to_be_disabled()
    with page.expect_file_chooser() as chooser:
        dialog.get_by_role("button", name="Drop a file").click()
    chooser.value.set_files({"name": "Notes.typ", "mimeType": "text/plain", "buffer": b"= Imported notes"})
    expect(page.locator("#mInp")).to_have_value("Notes")
    dialog.get_by_role("button", name="Start from scratch").click()
    expect(page.locator("#mInp")).to_have_value("My report")
    expect(dialog.get_by_role("button", name="Report")).to_have_attribute("aria-pressed", "true")
    dialog.get_by_role("button", name="Upload project").click()
    page.fill("#mInp", "My notes")
    page.press("#mInp", "Enter")
    expect(page.locator("#wsHead .fhd.project")).to_contain_text("My notes")
    expect(page.locator("#cm .cm-content")).to_contain_text("Imported notes")


def test_invalid_replacement_blocks_import_and_cancel_resets_dialog(page):
    register(page, "gallery_invalid")
    page.click("#new")
    page.get_by_role("button", name="Upload project").click()
    picker = page.locator('#mCard input[type="file"]')
    picker.set_input_files({"name": "Draft.typ", "mimeType": "text/plain", "buffer": b"Draft"})
    expect(page.locator("#mYes")).to_be_enabled()
    picker.set_input_files({"name": "Notes.txt", "mimeType": "text/plain", "buffer": b"Notes"})
    expect(page.locator("#mCard [role=status]")).to_contain_text("Choose one ZIP")
    expect(page.locator("#mYes")).to_be_disabled()
    page.press("#mInp", "Enter")
    expect(page.locator("#modal")).to_be_visible()
    page.keyboard.press("Escape")
    page.click("#new")
    expect(page.locator("#galGrid")).to_be_visible()
    expect(page.locator("#mYes")).to_be_enabled()


def test_gallery_dialog_wide_and_scrollable(page):
    _skip_tour(page, "e2e_galwide")
    page.click("#new")
    expect(page.locator("#mHead")).to_have_text("New project")
    grid = page.locator("#galGrid")
    expect(grid).to_be_visible()
    assert grid.locator(".pk").count() == 7, "gallery shows all 7 templates"
    w = page.evaluate("document.getElementById('mCard').getBoundingClientRect().width")
    assert w >= 600, f"gallery dialog too narrow: {w}"
    overflow = page.evaluate("getComputedStyle(document.getElementById('galGrid')).overflowY")
    assert overflow == "auto", f"galGrid must scroll as fallback: {overflow}"
    box = page.evaluate("""const r=document.getElementById('mCard').getBoundingClientRect();
        ({x:r.x,y:r.y,w:r.width,h:r.height,iw:innerWidth,ih:innerHeight})""")
    assert box["x"] >= 0 and box["x"] + box["w"] <= box["iw"] + 1, f"dialog overflows horizontally: {box}"
    assert box["y"] >= 0 and box["y"] + box["h"] <= box["ih"] + 1, f"dialog overflows vertically: {box}"
    page.click("#mNo")  # close without creating
    expect(page.locator("#modal")).to_be_hidden()


def test_gallery_blank_and_thesis(page):
    _skip_tour(page, "e2e_galbt")
    _new_from_gallery(page, "Blank", "Gal Blank")
    expect(page.locator("#cm .cm-content")).to_be_visible()
    _new_from_gallery(page, "Thesis", "Gal Thesis")
    expect(page.locator("#cm .cm-content")).to_contain_text("Thesis Title")
