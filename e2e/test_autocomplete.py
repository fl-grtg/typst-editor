"""Completion lists must follow edits while the popup stays open."""
import re

import pytest
from helpers import create_doc, doc_project, put_file, register, still, type_source
from playwright.sync_api import expect


def _wait_listed(page, path):
    """An uploaded file reaches the open page through a server event; completions and compiles know it from then on."""
    expect(page.locator(f'#wsFiles [data-package-key="file::{path}"]')).to_be_attached()


@pytest.mark.parametrize(("initial", "suffix", "wanted", "stale"), [
    ("#", "sho", "#show", "#set"),
    ("#set pad(", "x", "x", "y"),
    ('#set page(paper: "', "a4", '"a4"', '"a3"'),
    ('#include "', "plot", "plot.typ", "photo.typ"),
])
def test_completion_list_updates_while_typing(page, initial, suffix, wanted, stale):
    register(page, f"autocomplete_{suffix}")
    create_doc(page, "Completions")
    if initial.startswith('#include'):
        doc_id = page.locator('.doc.cur').get_attribute('data-package-key').split(':')[1]
        for name in ('plot.typ', 'photo.typ'):
            response = put_file(page.request, doc_project(page.request, doc_id), name, 'Included text')
            assert response.ok, response.text()
            _wait_listed(page, name)
        type_source(page, '= Files ready')
        expect(page.locator('#preview .pvPage[data-done]').first).to_be_visible(timeout=60_000)
    type_source(page, initial)
    page.keyboard.press('Control+Space')
    labels = page.locator('.cm-tooltip-autocomplete .cm-completionLabel')
    old = labels.filter(has_text=re.compile(r'^' + re.escape(stale) + r'$'))
    target = labels.filter(has_text=re.compile(r'^' + re.escape(wanted) + r'$'))
    expect(old).to_be_visible()
    page.keyboard.type(suffix)
    expect(target).to_be_visible()
    expect(old).to_have_count(0)
    for _ in suffix:
        page.keyboard.press('Backspace')
    expect(old).to_be_visible()


def test_include_and_import_offer_quoted_paths_before_the_opening_quote(page):
    register(page, "complete_paths")
    create_doc(page, "Files")
    doc_id = page.locator('.doc.cur').get_attribute('data-package-key').split(':')[1]
    response = put_file(page.request, doc_project(page.request, doc_id), "chapters/intro.typ", "Introduction")
    assert response.ok, response.text()
    _wait_listed(page, "chapters/intro.typ")
    type_source(page, "= Ready")
    expect(page.locator("#preview .pvPage[data-done]").first).to_be_visible(timeout=60_000)
    selected = page.locator(".cm-tooltip-autocomplete li[aria-selected] .cm-completionLabel")
    for keyword in ("include", "import"):
        type_source(page, "#" + keyword[:-1])
        expect(selected).to_have_text("#" + keyword)
        page.keyboard.press("Tab")
        expect(selected).to_have_text("chapters/intro.typ")
        page.keyboard.press("Tab")
        expect(page.locator("#cm .cm-content")).to_have_text(f'#{keyword} "chapters/intro.typ"')
        type_source(page, "#" + keyword)
        page.keyboard.press("Space")
        expect(selected).to_have_text("chapters/intro.typ")
        page.keyboard.press("Escape")


@pytest.mark.parametrize("accept_name", [True, False])
def test_ref_supplement_opens_values_without_manual_trigger(page, accept_name):
    register(page, f"ref_value_{accept_name}")
    create_doc(page, "Reference")
    type_source(page, "#ref()" if accept_name else "#ref(supplement)")
    page.keyboard.press("ArrowLeft")
    labels = page.locator(".cm-tooltip-autocomplete .cm-completionLabel")
    if accept_name:
        page.keyboard.insert_text("supp")
        expect(labels.first).to_have_text("supplement")
        page.keyboard.press("Tab")
        expect(page.locator("#cm .cm-content")).to_have_text("#ref(supplement: )")
    else:
        page.keyboard.type(":")
        expect(page.locator("#cm .cm-content")).to_have_text("#ref(supplement:)")
    expect(labels).to_have_text(["auto", "content", "function", "none"])
    expect(page.locator(".typ-hover.err")).to_have_count(0)
    if not accept_name:
        page.keyboard.press("Space")  # Tab during refresh must accept the new result
    page.keyboard.press("Tab")
    expect(page.locator("#cm .cm-content")).to_have_text("#ref(supplement: auto)")


def test_function_completion_continues_into_empty_arguments(page):
    register(page, "argument_gaps")
    create_doc(page, "Function calls")
    labels = page.locator(".cm-tooltip-autocomplete .cm-completionLabel")
    # Ctrl+Space keeps the automatic list visible but unselectable during refresh.
    choices = page.locator(".cm-tooltip-autocomplete:not(.cm-tooltip-autocomplete-disabled) .cm-completionLabel")
    for name, expected in [("ref", "<intro>"), ("align", "center"), ("image", "width")]:
        type_source(page, f"= Intro <intro>\n#{name}")
        page.keyboard.press("Control+Space")
        choices.filter(has_text=re.compile(f"^{name}$")).first.click()
        expect(page.locator("#cm .cm-content")).to_contain_text(f"#{name}()")
        target = labels.filter(has_text=re.compile(f"^{expected}$")).first
        expect(target).to_be_visible()
        page.keyboard.press("Escape")
        expect(labels).to_have_count(0)
        page.keyboard.press("ArrowRight")
        page.keyboard.press("ArrowLeft")
        page.wait_for_timeout(300)  # navigating back must not reopen the completion list
        expect(labels).to_have_count(0)
        page.keyboard.press("Control+Space")
        expect(target).to_be_visible()
        page.keyboard.press("Escape")


@pytest.mark.parametrize(("source", "param"), [
    ("#table(columns: 2,\n  [A], [B])", "align"),
    ("#text(12pt)", "fill"),
])
def test_positional_separator_waits_for_intent(page, source, param):
    register(page, "argument_" + param)
    create_doc(page, "Arguments")
    type_source(page, source)
    page.keyboard.press("ArrowLeft")
    page.keyboard.type(",")
    editor = page.locator("#cm .cm-content")
    expect(editor).to_have_text(source[:-1] + ",)")
    labels = page.locator(".cm-tooltip-autocomplete .cm-completionLabel")
    for key in (None, "Space", "ArrowLeft"):
        if key:
            page.keyboard.press(key)
        page.wait_for_timeout(300)  # wait past CodeMirror's automatic completion delay
        expect(labels).to_have_count(0)
    page.keyboard.press("Control+Space")
    target = labels.filter(has_text=re.compile(f"^{param}$"))
    expect(target).to_be_visible()
    page.keyboard.press("Escape")
    page.keyboard.type(param[:3])
    expect(target).to_be_visible()


@pytest.mark.parametrize(("source", "param"), [
    ('#set text(lang: "de", size: 12pt)', "fill"),
    ("#box(width: 20pt)", "height"),
])
def test_named_arguments_continue_after_comma(page, source, param):
    register(page, "named_" + param)
    create_doc(page, "Options")
    type_source(page, source)
    page.keyboard.press("ArrowLeft")
    page.keyboard.type(",")
    target = page.locator(".cm-tooltip-autocomplete .cm-completionLabel").filter(has_text=re.compile(f"^{param}$"))
    expect(target).to_be_visible()
    page.keyboard.press("Escape")
    page.keyboard.press("ArrowRight")
    page.keyboard.press("ArrowLeft")
    expect(target).to_be_visible()


def test_error_tip_after_pause_on_unknown_call(page):
    register(page, "unknown_call")
    create_doc(page, "Errors")
    type_source(page, "#unbekannt()")
    page.mouse.move(5, 5)
    expect(page.locator("#cm .cm-errLine")).to_be_visible(timeout=30_000)
    tip = page.locator(".typ-hover.err")
    expect(tip).to_contain_text("unbekannt")
    def stays_visible_while_hovering(target):
        original = tip.element_handle()
        target.hover()
        page.wait_for_timeout(800)  # neither lint hover nor crossing the gap may hide or replace the tip
        assert original.is_visible()

    word = page.locator(".cm-errLine").get_by_text("unbekannt", exact=True)
    stays_visible_while_hovering(word)
    expect(page.locator(".cm-tooltip-lint:empty")).to_have_count(0)
    stays_visible_while_hovering(tip)
    page.mouse.move(5, 5)
    page.keyboard.press("Enter")
    expect(tip).to_have_count(0)
    word.hover()
    expect(tip).to_be_visible()
    stays_visible_while_hovering(tip)
    page.mouse.move(5, 5)
    expect(tip).to_have_count(0)


def test_selection_takes_priority_over_error_lines(page):
    register(page, "select_errors")
    create_doc(page, "Selection")
    type_source(page, "First line\n#ref()\n#badName")
    lines = page.locator("#cm .cm-errLine")
    expect(lines.first).to_be_visible(timeout=30_000)
    page.keyboard.press("Control+a")
    expect(page.locator("#cm .cm-quietError")).to_have_count(lines.count())
    expect(lines.first).to_have_css("background-color", "rgba(0, 0, 0, 0)")
    expect(page.locator(".typ-hover.err")).to_have_count(0)
    page.keyboard.press("ArrowLeft")
    expect(page.locator("#cm .cm-quietError")).to_have_count(0)
    expect(lines.first).to_be_visible()


def test_large_completion_list_supports_page_navigation(page):
    register(page, "autocomplete_pages")
    create_doc(page, "Browse completions")
    type_source(page, "#")  # already opens the list; Ctrl+Space would restart completion
    options = page.locator(".cm-tooltip-autocomplete:not(.cm-tooltip-autocomplete-disabled) ul")
    expect(options.locator("li").nth(15)).to_be_attached()
    selected = options.locator("[aria-selected] .cm-completionLabel")
    expect(selected).to_be_in_viewport()
    first = selected.inner_text()
    page.keyboard.press("PageDown")
    expect(selected).not_to_have_text(first)
    expect(selected).to_be_in_viewport()
    page.keyboard.press("PageUp")
    expect(selected).to_have_text(first)
    expect(page.locator("#cm .cm-content")).to_have_text("#")


def test_completion_takes_priority_over_compiler_feedback(page):
    register(page, "autocomplete_error")
    create_doc(page, "Completion priority")
    type_source(page, "#includ")
    page.keyboard.press("Control+Space")
    choice = page.locator(".cm-tooltip-autocomplete li[aria-selected]")
    expect(choice).to_contain_text("#include")
    expect(page.locator("#cm .cm-errLine")).to_be_visible(timeout=30_000)
    tip = page.locator(".typ-hover.err")
    expect(page.locator("#cm .cm-errLine")).to_have_css("background-color", "rgba(0, 0, 0, 0)")
    page.keyboard.press("Escape")
    page.locator("#cm .cm-errLine").first.hover()
    expect(tip).to_contain_text("includ")
    page.keyboard.press("Control+Space")
    expect(choice).to_be_visible()
    expect(tip).to_have_count(0)
    page.keyboard.press("Tab")
    expect(page.locator("#cm .cm-content")).to_have_text("#include")


def test_bibliography_keys_complete_refs_and_cites(page):
    register(page, 'autocomplete_bib')
    create_doc(page, 'Citations')
    doc_id = page.locator('.doc.cur').get_attribute('data-package-key').split(':')[1]
    response = put_file(page.request, doc_project(page.request, doc_id), 'bibliography.bib', '@book{smith2020, title={Test}, year={2020}}')
    assert response.ok, response.text()
    _wait_listed(page, 'bibliography.bib')
    type_source(page, '#bibliography("bibliography.bib")\n\n')
    still(page)  # the compile collects the citation keys

    item = page.locator('.cm-tooltip-autocomplete:not(.cm-tooltip-autocomplete-disabled) li').filter(
        has=page.locator('.cm-completionLabel', has_text=re.compile(r'^smith2020$')))
    for source, inserted in [('@', '@smith2020'), ('#cite(<', '#cite(<smith2020>')]:
        type_source(page, '#bibliography("bibliography.bib")\n\n' + source)
        page.keyboard.press('Control+Space')
        expect(item).to_have_count(1)
        item.click()
        expect(page.locator('#cm .cm-content')).to_contain_text(inserted)
    page.keyboard.type(')')
    expect(page.locator('#preview .pvPage[data-done]').first).to_be_visible(timeout=60_000)


def test_package_import_offers_names_then_versions(page):
    page.route("**/api/packages", lambda route: route.fulfill(json=[
        {"name": "cetz", "description": "Drawing", "versions": ["0.6.0", "0.5.2", "0.4.0"], "unsupported": ["0.6.0"]},
        {"name": "tidy", "description": "Documentation", "versions": ["0.4.3"]}]))
    register(page, "complete_packages")
    create_doc(page, "Packages")
    type_source(page, '#import "@')
    options = page.locator(".cm-tooltip-autocomplete li")
    expect(options).to_have_text([re.compile("^@preview/")])
    page.keyboard.press("Tab")
    expect(options).to_have_count(2)
    page.keyboard.type("c")
    expect(options).to_have_text([re.compile("^cetz")])
    page.keyboard.press("Tab")
    expect(options).to_have_text(["0.5.2", "0.4.0", re.compile(r"^0\.6\.0")])
    page.keyboard.press("Tab")
    page.keyboard.type(": canvas")
    expect(page.locator("#cm .cm-content")).to_have_text('#import "@preview/cetz:0.5.2": canvas')
