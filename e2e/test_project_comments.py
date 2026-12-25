from playwright.sync_api import expect

from e2e.helpers import modules_panel, open_project, put_file, register_api


def test_review_across_files(page):
    register_api(page, "review_owner")
    api = page.request
    pid = api.post("/api/projects", data={"title": "Review"}).json()["id"]
    docs = f"/api/projects/{pid}/docs"
    first = api.post(docs, data={"title": "Intro", "content": "Hello"}).json()["id"]
    second = api.post(docs, data={"folder": "Parts", "title": "Notes", "content": "One\nTwo"}).json()["id"]
    assert put_file(api, pid, "lib.typ", "Module").ok
    assert api.post(f"/api/docs/{first}/comments", data={"anchor": 1, "text": "Opening"}).ok
    assert api.post(f"/api/docs/{first}/comments", data={"anchor": 1, "path": "lib.typ", "text": "Library"}).ok
    assert api.post(f"/api/docs/{second}/comments", data={"anchor": 2, "text": "Check this", "quote": "Two"}).ok
    page.goto("/")
    expect(page.locator("#reviewRail")).to_be_enabled()
    page.click("#reviewRail")
    expect(page.locator("#toast")).to_contain_text("No project open")
    open_project(page, "Review")
    expect(page.locator("#reviewCount")).to_have_text("3")
    page.click("#reviewRail")
    panel = page.locator("#reviewSide")
    expect(panel.locator(".reviewFile")).to_have_count(3)
    intro = panel.locator(".reviewFile .stem", has_text="Intro")
    assert intro.evaluate("el => el.scrollWidth <= el.clientWidth")
    for query in ("parts/notes", "two"):
        page.fill("#reviewQ", query)
        expect(panel.locator(".cRow")).to_have_count(1)
    page.click("#vRead")
    expect(page.locator("#leftCol")).to_be_hidden()
    panel.locator(".cRow").click()
    expect(page.locator("#title")).to_have_text("Notes")
    expect(page.locator("#pop")).to_contain_text("Check this")
    expect(page.locator("#commentPopTitle")).to_contain_text("Line 2")
    expect(page.locator("#pop")).to_be_visible()
    page.click("#reviewQClear")
    opened = []
    page.on("request", lambda r: opened.append(r.url) if r.url.endswith(f"/api/docs/{first}") else None)
    panel.locator(".cRow", has_text="Library").click()
    expect(page.locator("#pop")).to_contain_text("Library")
    expect(page.locator("#pop")).to_be_visible()
    expect(panel.locator(".cRow.selected")).to_contain_text("Library")
    expect(page.locator('#tabs [aria-selected="true"]')).to_contain_text("lib.typ")
    assert not opened  # opening a module must not activate its comment's home document first
    page.click('#pop button[title="Done"]')
    expect(page.locator("#reviewCount")).to_have_text("2")
    page.click("#reviewStatus")
    status = page.locator("#menu").get_by_role("menuitemcheckbox")
    expect(status.locator(".mCount")).to_have_text(["2", "1", "3"])
    status.filter(has_text="Resolved").click()
    expect(panel.locator(".cRowT")).to_have_text(["Library"])
    page.click("#reviewFilterBtn")
    expect(page.locator("#reviewOptions .reviewOption", has_text="Intro").locator(".cCnt")).to_have_text("0")
    expect(page.locator("#reviewOptions .reviewOption", has_text="lib.typ").locator(".cCnt")).to_have_text("1")


def test_review_structured_files(page):
    register_api(page, "review_sources")
    api = page.request
    doc = api.post("/api/docs/create", data={"title": "Sources", "content": "Hello"}).json()["id"]
    pid = api.get(f"/api/docs/{doc}").json()["project_id"]
    files = {"data.csv": "a,b\n1,2", "data.tsv": "a\tb\n1\t2", "refs.bib": "@book{key,\ntitle={Book}\n}"}
    for path, content in files.items():
        assert put_file(api, pid, path, content).ok
        assert api.post(f"/api/docs/{doc}/comments", data={"path": path, "text": path, "anchor": 2}).ok
    page.goto("/")
    open_project(page, "Sources")
    expect(page.locator("#reviewCount")).to_have_text("3")
    page.click("#reviewRail")
    for path in files:
        page.locator("#reviewList .cRow", has_text=path).click()
        expect(page.locator("#pop")).to_contain_text(path)
        expect(page.locator("#pop")).to_be_visible()
        expect(page.locator("#commentPopTitle")).to_contain_text("Line 2")


def test_comment_on_text_files(page):
    register_api(page, "review_text")
    api = page.request
    doc = api.post("/api/docs/create", data={"title": "Plain", "content": "Hello"}).json()["id"]
    pid = api.get(f"/api/docs/{doc}").json()["project_id"]
    files = {"notes.txt": "One\nTwo", "data.csv": "a,b\n1,2", "refs.bib": "@book{key,\ntitle={Book}\n}"}
    for path, content in files.items():
        assert put_file(api, pid, path, content).ok
    page.goto("/")
    open_project(page, "Plain")
    for path in files:
        page.locator(f'#wsFiles [data-package-key="file::{path}"]').click()
        expect(page.locator("#tabs button.tab[aria-selected=true]")).to_have_attribute("title", f"/{path}")
        if path != "notes.txt":  # comments anchor to source lines, not to the table or entry view
            expect(page.locator("#cNew")).to_be_hidden()
            page.locator("#tools .fileTools:visible button:visible").first.click()
        page.click("#cm .cm-content")
        page.keyboard.press("ControlOrMeta+Home")
        page.keyboard.press("Shift+End")
        page.click("#cNew")
        page.fill("#popNew", f"About {path}")
        page.keyboard.press("Enter")
        expect(page.locator("#cBadge")).to_be_visible()
        saved = api.get(f"/api/docs/{doc}/comments", params={"path": path}).json()["comments"]
        assert [(c["text"], c["anchor"], c["quote"]) for c in saved] == [(f"About {path}", 1, files[path].split("\n")[0])]


def test_module_comment_from_personal_template(page):
    register_api(page, "review_template")
    api = page.request
    pid = api.post("/api/projects", data={"title": "Notebook"}).json()["id"]
    docs = f"/api/projects/{pid}/docs"
    old = api.post(docs, data={"title": "Old", "content": "Old"}).json()["id"]
    assert api.post(docs, data={"title": "Live", "content": "Live"}).ok
    assert put_file(api, pid, "theme.typ", "Theme").ok
    assert api.post(f"/api/docs/{old}/comments", data={"path": "theme.typ", "text": "Check theme"}).ok
    assert api.delete(f"/api/docs/{old}").ok
    assert api.post("/api/templates", data={"name": "personal.typ", "content": "Personal"}).ok
    page.goto("/")
    open_project(page, "Notebook")
    expect(page.locator("#title")).to_have_text("Live")
    modules_panel(page)
    page.locator("#tpls .doc .t", has_text="personal.typ").click()
    expect(page.locator("#title")).to_have_text("personal.typ")
    page.click("#reviewRail")
    page.locator("#reviewList .cRow", has_text="Check theme").click()
    expect(page.locator('#tabs [aria-selected="true"]')).to_contain_text("theme.typ")
    expect(page.locator("#pop")).to_contain_text("Check theme")


def test_combined_review_filters(page, browser, base_url):
    register_api(page, "review_reader")
    api = page.request
    doc = api.post("/api/docs/create", data={"title": "Fieldwork", "content": "Hello"}).json()["id"]
    pid = api.get(f"/api/docs/{doc}").json()["project_id"]
    comments = f"/api/docs/{doc}/comments"
    root = api.post(comments, data={"text": "First"}).json()["id"]
    assert put_file(api, pid, "notes.typ", "Notes").ok
    with browser.new_context(base_url=base_url) as other:
        register_api(other.new_page(), "review_writer")
        assert api.post(f"/api/projects/{pid}/members", data={"username": "review_writer", "role": "editor"}).ok
        assert other.request.post(comments, data={"parent_id": root, "text": "Please check @review_reader"}).ok
        assert other.request.post(comments, data={"path": "notes.typ", "text": "Second"}).ok
    page.goto("/")
    open_project(page, "Fieldwork")
    expect(page.locator("#reviewCount")).to_have_text("2")
    page.click("#reviewRail")
    rows = page.locator("#reviewList .cRowT")
    page.click("#reviewFilterBtn")
    menu = page.locator("#reviewMenu")
    expect(menu.locator(".reviewOption", has_text="Mentions me").locator(".cCnt")).to_have_text("1")
    menu.get_by_text("Mentions me").click()
    expect(rows).to_have_text(["First"])
    expect(menu.locator(".reviewOption", has_text="review_writer").locator(".cCnt")).to_have_text("0")
    menu.get_by_text("review_writer").click()
    expect(rows).to_have_count(0)
    menu.get_by_text("review_reader", exact=True).click()
    expect(rows).to_have_text(["First"])
    menu.get_by_text("Mentions me").click()
    menu.get_by_role("searchbox").fill("notes")
    menu.get_by_text("notes.typ").click()
    clear = menu.get_by_role("button", name="Clear search")
    clear.click()
    expect(clear).to_be_hidden()
    expect(menu.get_by_role("searchbox")).to_be_focused()
    expect(menu.get_by_text("Mentions me")).to_be_visible()
    expect(rows).to_have_text(["Second"])
    page.keyboard.press("Escape")
    expect(menu).to_be_hidden()
    expect(rows).to_have_text(["Second"])
    page.fill("#reviewQ", "First")
    expect(rows).to_have_count(0)
    expect(page.locator("#reviewList .histEmpty button")).to_have_text("Clear search")
    expect(page.locator("#reviewFilterCount")).to_have_text("3")
    page.click("#reviewFilterBtn")
    menu.get_by_role("button", name="Clear filters").click()
    page.keyboard.press("Escape")
    expect(page.locator("#reviewFilterCount")).to_be_hidden()
    expect(page.locator("#reviewQ")).to_have_value("First")
    expect(rows).to_have_text(["First"])
    page.click("#reviewQClear")
    expect(rows).to_have_count(2)
    page.click("#reviewFilterBtn")
    menu.get_by_text("Current file").click()
    expect(menu.locator(".reviewOption", has_text="Current file").locator(".cCnt")).to_have_text("1")
    menu.get_by_role("button", name="Clear filters").click()
    expect(rows).to_have_count(2)
    menu.get_by_text("Current file").click()
    page.keyboard.press("Escape")
    expect(rows).to_have_text(["First"])
    expect(page.locator("#reviewCount")).to_have_text("2")
    page.click("#reviewFilterBtn")
    menu.get_by_text("Current file").click()
    page.keyboard.press("Escape")
    rows.filter(has_text="Second").click()
    expect(page.locator("#pop")).to_contain_text("Second")
    page.click("#reviewFilterBtn")
    menu.get_by_text("Current file").click()
    page.keyboard.press("Escape")
    expect(rows).to_have_text(["Second"])
    page.locator('#tabs .tab', has_text="Fieldwork").click()
    expect(rows).to_have_text(["First"])
    page.set_viewport_size({"width": 390, "height": 844})
    page.keyboard.press("Alt+Shift+r")
    expect(page.locator("#reviewQ")).to_be_in_viewport()
    rows.first.click()
    expect(page.locator("#pop")).to_be_visible()
    expect(page.locator("#scrim")).to_be_hidden()
