"""Word and LaTeX in the export menu. The server's conversion is a stub (e2e/server.py)."""
from helpers import create_doc, register, type_source
from playwright.sync_api import expect


def _item(page, name):
    page.click("#exportBtn")
    return page.locator("#menu").get_by_role("menuitem", name=f"Export as {name}", exact=True)


def test_word_and_latex_download_directly_and_name_only_losses(page):
    register(page, "e2e_word")
    create_doc(page, "My report")
    type_source(page, "a broken picture")
    held = []
    page.route("**/export?format=docx", lambda route: held.append(route))
    button, toast = page.locator("#exportBtn"), page.locator("#toast .toast")
    with page.expect_download() as download:
        _item(page, "Word").click()
        expect(button).to_have_attribute("aria-busy", "true")
        for name in ("Word", "LaTeX"):  # no second export meanwhile
            expect(_item(page, name)).to_be_disabled()
            page.keyboard.press("Escape")
        page.click("#shareBtn")
        expect(page.locator("#sharePop")).to_be_visible()
        assert len(held) == 1
        held[0].continue_()
    assert download.value.suggested_filename == "My_report.docx"
    expect(toast).to_have_count(1)
    expect(toast.locator(".toastBody")).to_have_text("1 picture could not be exported. There is a note in its place in the file. "
                                                     "Some characters, for example emoji, only appear in LaTeX with another font.")
    expect(button).to_have_attribute("aria-busy", "false")
    expect(page.locator("#sharePop")).to_be_visible()  # the download closes no panel
    expect(page.locator("#exportPop")).to_be_hidden()
    toast.locator(".toastClose").click()

    type_source(page, "only drawings")
    with page.expect_download() as download:
        _item(page, "LaTeX").click()
    assert download.value.suggested_filename == "My_report.tex"
    expect(button).to_have_attribute("aria-busy", "false")
    expect(toast).to_have_count(0)  # drawings are pictures now: nothing is lost
