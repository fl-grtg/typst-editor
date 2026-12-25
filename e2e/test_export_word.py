"""Word and LaTeX in the export panel. The server's conversion is a stub (e2e/server.py)."""
from helpers import create_doc, register, type_source
from playwright.sync_api import expect


def _export(page, name):
    page.click("#exportBtn")
    page.locator("#menu").get_by_text(f"Export as {name}", exact=True).click()
    panel = page.locator("#exportPop")
    expect(panel).to_contain_text("The layout is approximate")
    expect(panel.locator("input, select")).to_have_count(0)
    with page.expect_download() as download:
        panel.get_by_role("button", name="Export", exact=True).click()
    return panel, download.value


def test_word_and_latex_export_say_what_to_check(page):
    register(page, "e2e_word")
    create_doc(page, "My report")
    type_source(page, "a drawing")
    panel, download = _export(page, "Word")
    assert download.suggested_filename == "My_report.docx"
    expect(panel.locator("li")).to_have_text(["Drawings with text, saved as pictures 2", "Letters or symbols that need another font in LaTeX"])
    panel.get_by_role("button", name="Close").click()
    expect(panel).to_be_hidden()
    type_source(page, "only text")
    panel, download = _export(page, "LaTeX")
    assert download.suggested_filename == "My_report.tex"
    expect(panel).to_be_hidden()  # nothing to check
