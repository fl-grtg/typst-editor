"""Project folders in the sidebar, the open-tabs bar and the document preview beside file tabs."""
import re

from playwright.sync_api import expect

from e2e.helpers import expand_project, file_paths, hover_click, put_file, register, type_source, wait_until


def _project(page):
    doc = page.request.get("/api/docs").json()["own"][0]
    return doc["id"], doc["project_id"]


def _setup(page, name):
    register(page, name)
    page.request.post("/api/docs/create", data={"title": "Main", "content": '#import "lib/style.typ": accent\n#text(fill: accent)[Hello]'})
    did, pid = _project(page)
    assert put_file(page.request, pid, "lib/style.typ", "#let accent = red").ok
    assert put_file(page.request, pid, "other.typ", "x").ok
    assert page.request.post(f"/api/projects/{pid}/folders", data={"path": "empty/inner"}).ok
    page.reload()
    expand_project(page, "Main")
    return did, pid


def test_sidebar_tree_and_tabs_only_list_opened_files(page):
    did, pid = _setup(page, "tree_user")
    folder = page.locator("aside .fhd.folder")
    expect(folder.filter(has_text="lib")).to_have_count(1)
    expect(folder.filter(has_text="inner")).to_have_count(1)  # empty folder, 2nd level
    expect(page.locator("aside .doc.sub", has_text="style.typ")).to_have_count(1)
    page.locator("aside .doc.sub", has_text="Main").first.click()
    expect(page.locator("#title")).to_have_text("Main")
    expect(page.locator("#tabs button.tab")).to_have_count(1)  # nothing else was opened
    page.locator("aside .doc.sub", has_text="style.typ").click()
    expect(page.locator("#tabs button.tab")).to_have_count(2)
    expect(page.locator("#tabs button.tab", has_text="other.typ")).to_have_count(0)
    # the document preview stays visible next to the file
    expect(page.locator("#rightCol")).to_be_visible()
    expect(page.locator("#pvFor")).to_have_text("Preview: Main.typ")
    expect(page.locator("#preview .pvPage").first).to_be_visible()
    # closing hides the tab only
    page.locator("#tabs .tabw", has_text="style.typ").hover()
    page.locator("#tabs .tabw", has_text="style.typ").locator("button.tx").click()
    expect(page.locator("#tabs button.tab")).to_have_count(1)
    assert file_paths(page.request, pid) == ["lib/style.typ", "other.typ"]
    # no add / delete in the tab bar anymore
    expect(page.locator("#tabs .tadd")).to_have_count(0)


def test_close_tabs_without_moving_the_pointer(page):
    _setup(page, "close_in_place")
    for name in ("Main", "style.typ", "other.typ"):
        page.locator("aside .doc.sub", has_text=name).first.click()
        expect(page.locator("#tabs .on .tn")).to_contain_text(name)

    # Scroll the active tab out of view; closing a neighbor must not reveal it.
    page.locator("#tabs").evaluate("bar => { bar.style.maxWidth = '150px'; bar.scrollLeft = 0 }")
    first = page.locator("#tabs .tabw").first
    first.locator(".tn").hover()
    first.locator(".ti").hover(force=True)
    for remaining, next_name in ((2, "style.typ"), (1, "other.typ"), (0, "")):
        expect(first.locator(".tx")).to_have_css("opacity", "1")  # the tab that moved under the resting pointer is hovered a moment later
        page.mouse.down()
        page.mouse.up()
        expect(page.locator("#tabs .tabw:visible")).to_have_count(remaining)
        if remaining:
            expect(first.locator(".tn")).to_have_text(next_name)
    expect(page.locator("#welcome")).to_be_visible()


def test_tab_bar_redraw_does_not_swallow_a_click(page):
    _setup(page, "redraw_pressed")
    for name in ("Main", "other.typ"):
        page.locator("aside .doc.sub", has_text=name).first.click()
        expect(page.locator("#tabs .on .tn")).to_contain_text(name)
    bar, tab = page.locator("#tabs"), page.locator("#tabs .tabw").first
    # A redraw that must not scroll to the active tab still does not when it had to wait.
    bar.evaluate("bar => { bar.style.maxWidth = '100px'; bar.scrollLeft = 0 }")
    tab.hover()
    page.mouse.down()
    page.evaluate("window.setLang('fr')")
    page.locator("#cm").hover()
    page.mouse.up()
    expect(tab.locator(".tx")).to_have_attribute("aria-label", re.compile("Fermer"))
    assert bar.evaluate("bar => bar.scrollLeft") == 0
    tab.hover()
    tab.locator(".tx").hover()
    page.mouse.down()
    page.evaluate("window.setLang('de')")  # redraws the tab bar, as a changed file list does
    page.mouse.up()
    expect(page.locator("#tabs .tabw")).to_have_count(1)
    expect(page.locator("#tabs .tabw .tn")).to_have_text("other.typ")
    expect(page.locator("#tabs .tx")).to_have_attribute("aria-label", re.compile("schließen"))  # the redraw came after all


def test_sidebar_refresh_does_not_swallow_a_click(page):
    _setup(page, "refresh_pressed")
    answers = []
    page.on("response", lambda r: r.url.endswith(("/api/projects", "/api/templates")) and answers.append(r))
    page.locator("aside .doc.sub", has_text="other.typ").hover()
    page.mouse.down()
    assert page.request.post("/api/docs/create", data={"title": "Second", "content": "x"}).ok

    def redraw_due():  # the refresh reads the new list, then the templates, then it redraws
        new = next((i for i, r in enumerate(answers) if r.url.endswith("/api/projects") and "Second" in r.text()), len(answers))
        return any(r.url.endswith("/api/templates") and r.text() for r in answers[new:])
    wait_until(page, redraw_due, "the sidebar refresh")
    page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))")
    page.mouse.up()
    expect(page.locator("#tabs .on .tn")).to_contain_text("other.typ")
    expect(page.locator("#nav .fhd.project b", has_text="Second")).to_have_count(1)


def test_unimported_module_shares_error_marks_and_counts(page):
    _setup(page, "module_errors")
    page.locator("aside .doc.sub", has_text="Main").first.click()
    page.locator("aside .doc.sub", has_text="other.typ").click()
    expect(page.locator("#cm .cm-content")).to_have_text("x")
    type_source(page, '#ref(<que\n\n/* Chapter */ #include "a.typ" #bibliography("b.bib")')
    expect(page.locator("#tabs .on .te")).to_have_text("1")
    page.wait_for_function("window.__pvIdle()")
    expect(page.locator("#eBadge")).to_have_text("1 error")
    expect(page.locator("#cm .cm-errLine")).to_have_text(["#ref(<que"])
    expect(page.locator("#cm .cm-line:not(.cm-errLine) :is(.cm-lintRange-error, .cm-lintPoint-error)")).to_have_count(0)
    page.locator("#tabs button.tab", has_text="Main.typ").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("accent")
    page.wait_for_function("window.__pvIdle()")
    expect(page.locator("#tabs button.tab", has_text="other.typ").locator(".te")).to_have_text("1")
    expect(page.locator("#eBadge")).to_have_text("1 error")
    page.click("#eBadge")
    page.locator("#pop .er", has_text="other.typ:1").click()
    expect(page.locator("#cm .cm-errLine")).to_have_text(["#ref(<que"])
    page.keyboard.press("Escape")
    type_source(page, '#text(\n#align(center)[Title]\n#let = 1;')
    expect(page.locator("#cm .cm-errLine")).to_have_text(["#text(", "#let = 1;"])
    type_source(page, "#let n = 1")
    expect(page.locator("#eBadge")).to_be_hidden()
    expect(page.locator("#tabs .te")).to_have_count(0)
    expect(page.locator("#cm .cm-errLine")).to_have_count(0)
    page.locator("#tabs button.tab", has_text="Main.typ").click()
    type_source(page, '#ref(<que\n#include "other.typ"\n#text[Hello]')
    expect(page.locator("#eBadge")).to_have_text("1 error")
    page.locator("#tabs button.tab", has_text="other.typ").click()
    expect(page.locator("#cm .cm-content")).to_have_text("#let n = 1")
    page.wait_for_function("window.__pvIdle()")
    expect(page.locator("#eBadge")).to_have_text("1 error")
    expect(page.locator("#tabs .on .te")).to_have_count(0)
    expect(page.locator("#tabs .te")).to_have_text("1")


def test_open_tabs_survive_reload_and_module_edit_updates_preview(page):
    did, pid = _setup(page, "tabs_reload")
    page.locator("aside .doc.sub", has_text="Main").first.click()
    page.locator("aside .doc.sub", has_text="style.typ").click()
    expect(page.locator("#tabs button.tab")).to_have_count(2)
    page.reload()
    expect(page.locator("#title")).to_have_text("Main")
    expect(page.locator("#tabs button.tab")).to_have_count(2)
    page.locator("#tabs button.tab", has_text="style.typ").click()
    expect(page.locator("#pvFor")).to_be_visible()
    expect(page.locator("#cm .cm-content")).to_have_text("#let accent = red")  # the module text is in before it is replaced
    type_source(page, "#let accent = blue")
    expect(page.locator("#preview .pvPage").first).to_be_visible()
    expect(page.locator("#eBadge")).to_be_hidden()


def test_create_folder_module_in_folder_and_rename_folder_through_the_ui(page):
    register(page, "folder_ui")
    page.request.post("/api/docs/create", data={"title": "Main", "content": "Hello"})
    did, pid = _project(page)
    page.reload()
    head = page.locator("aside .project-group").filter(has_text="Main").first.locator(".fhd.project")
    head.hover()
    head.locator("button.mini").first.click()
    page.locator("#menu button").filter(has_text="New folder").click()
    page.locator("aside input.renameInput").fill("chapters")
    page.keyboard.press("Enter")
    folder = page.locator("aside .fhd.folder", has_text="chapters")
    expect(folder).to_have_count(1)
    # new file inside the folder
    folder.hover()
    folder.locator("button.mini").first.click()
    page.locator("#menu button").filter(has_text="New module").click()
    page.locator("#submenu button").filter(has_text=".typ").first.click()
    page.locator("aside input.renameInput").fill("intro")
    page.keyboard.press("Enter")
    expect(page.locator("#tabs button.tab", has_text="intro.typ")).to_have_count(1)
    assert file_paths(page.request, pid) == ["chapters/intro.typ"]
    expect(page.locator("#pvFor")).to_have_text("Preview: Main.typ")
    # rename the folder: the open tab follows
    hover_click(folder, folder.locator("button[data-side-menu]"))
    page.locator("#menu [role=menuitem]", has_text="Rename").click()
    page.locator("aside input.renameInput").fill("parts")
    page.keyboard.press("Enter")  # no reference into the folder changes: renamed at once
    expect(page.locator("aside .fhd.folder", has_text="parts")).to_have_count(1)
    assert file_paths(page.request, pid) == ["parts/intro.typ"]
    expect(page.locator("#tabs button.tab", has_text="intro.typ")).to_have_count(1)
    expect(page.locator("#tabs button.tab[aria-selected=true]", has_text="intro.typ")).to_have_count(1)


def test_drag_entries_into_a_folder_and_back_to_the_project_root(page):
    did, pid = _setup(page, "folder_dnd")
    names = lambda: file_paths(page.request, pid)  # noqa: E731
    row = page.locator("aside .doc.sub", has_text="other.typ")
    page.locator("aside .fhd.folder", has_text="lib").scroll_into_view_if_needed()
    row.drag_to(page.locator("aside .fhd.folder", has_text="lib"))
    # drag & drop is a plain move: no reference dialog to confirm
    expect(page.locator("aside .doc.sub[title='lib/other.typ']")).to_have_count(1)
    assert names() == ["lib/other.typ", "lib/style.typ"]
    page.locator("aside .doc.sub[title='lib/other.typ']").drag_to(page.locator("aside .project-group").filter(has_text="Main").first.locator(".fhd.project"))
    expect(page.locator("aside .doc.sub[title='other.typ']")).to_have_count(1)
    assert names() == ["lib/style.typ", "other.typ"]


def test_file_rows_and_empty_hints_are_drop_areas_for_their_folder(page):
    did, pid = _setup(page, "folder_drop_areas")
    for name in ("empty", "inner"):
        label = page.locator("aside .fhd.folder", has_text=name).first.locator("b")
        if label.get_attribute("aria-expanded") == "false":
            label.click()
    # the empty hint belongs to the innermost folder: dropping on it moves the file there
    page.locator("aside .doc.sub", has_text="other.typ").drag_to(page.locator("aside .folderEmpty").first)
    expect(page.locator("aside .doc.sub[title='empty/inner/other.typ']")).to_have_count(1)
    assert file_paths(page.request, pid) == ["empty/inner/other.typ", "lib/style.typ"]
    # dropping on a file row targets the folder that file lives in, not the file
    page.locator("aside .doc.sub[title='lib/style.typ']").drag_to(page.locator("aside .doc.sub[title='empty/inner/other.typ']"))
    expect(page.locator("#modal")).to_contain_text("Move only")  # the document quotes style.typ: the move asks first
    page.click("#mYes")
    expect(page.locator("aside .doc.sub[title='empty/inner/style.typ']")).to_have_count(1)
    assert file_paths(page.request, pid) == ["empty/inner/other.typ", "empty/inner/style.typ"]


def test_last_tab_closes_to_the_plain_welcome_screen(page):
    register(page, "welcome_close")
    page.request.post("/api/docs/create", data={"title": "Only", "content": "x"})
    page.reload()
    if page.locator("#tabs button.tab").count() == 0:
        page.locator("#nav .fhd.project b", has_text="Only").first.click()
    expect(page.locator("#tabs button.tab")).to_have_count(1)
    page.locator("#tabs button.tab").last.click(button="right")
    page.locator("#menu button").filter(has_text="Close tab").click()
    expect(page.locator("#welcome")).to_be_visible()
    expect(page.locator("#mid")).to_be_hidden()  # no empty editor and preview behind the start page
    expect(page.locator("#welcome .wDocTile")).to_have_count(2)  # Only + Tutorial as contents lines
    page.locator("#welcome .wDocTile", has_text="Only").click()
    expect(page.locator("#title")).to_have_text("Only")
    expect(page.locator("#welcome")).to_be_hidden()
