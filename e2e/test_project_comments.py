from playwright.sync_api import expect

from e2e.helpers import open_project, put_file, register


def test_review_across_files(page):
    register(page, "review_owner")
    api = page.request
    pid = api.post("/api/projects", data={"title": "Review"}).json()["id"]
    docs = f"/api/projects/{pid}/docs"
    first = api.post(docs, data={"title": "Intro", "content": "Hello"}).json()["id"]
    second = api.post(docs, data={"folder": "Parts", "title": "Notes", "content": "One\nTwo"}).json()["id"]
    assert put_file(api, pid, "lib.typ", "Module").ok
    assert api.post(f"/api/docs/{first}/comments", data={"anchor": 1, "text": "Opening"}).ok
    assert api.post(f"/api/docs/{first}/comments", data={"anchor": 1, "path": "lib.typ", "text": "Library"}).ok
    assert api.post(f"/api/docs/{second}/comments", data={"anchor": 2, "text": "Check this", "quote": "Two"}).ok
    page.reload()
    expect(page.locator("#reviewRail")).to_be_disabled()
    open_project(page, "Review")
    expect(page.locator("#reviewCount")).to_have_text("3")
    page.click("#reviewRail")
    panel = page.locator("#reviewSide")
    expect(panel.locator(".reviewFile")).to_have_count(3)
    for query in ("parts/notes", "two"):
        page.fill("#reviewQ", query)
        expect(panel.locator(".cRow")).to_have_count(1)
    panel.locator(".cRow").click()
    expect(page.locator("#title")).to_have_text("Notes")
    expect(page.locator("#pop")).to_contain_text("Check this")
    page.click("#reviewQClear")
    panel.locator(".cRow", has_text="Library").click()
    expect(page.locator("#pop")).to_contain_text("Library")
    page.click('#pop button[title="Done"]')
    expect(page.locator("#reviewCount")).to_have_text("2")
    panel.locator(".cTab", has_text="Resolved").click()
    expect(panel.locator(".cRowT")).to_have_text(["Library"])
