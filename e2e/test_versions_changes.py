"""Named checkpoints and the change screen (green/red diff in a blurred overlay)."""
from playwright.sync_api import expect

from e2e.helpers import put_file, register, wait_doc_sync


def _setup(page, name):
    register(page, name)
    page.request.post("/api/docs/create", data={"title": "Main", "content": "\n".join(f"line {i} of the document" for i in range(1, 21))})
    doc = page.request.get("/api/docs").json()["own"][0]
    pid = doc["project_id"]
    assert put_file(page.request, pid, "lib.typ", "#let a = 1").ok
    page.reload()
    page.wait_for_function("window.__booted === true")
    page.locator("#nav .fhd.project b", has_text="Main").first.click()
    expect(page.locator("#title")).to_have_text("Main")
    wait_doc_sync(page)
    return doc["id"], pid


def test_bulk_version_selection_and_confirmation(page):
    _, pid = _setup(page, "bulk_versions")
    url = f"/api/projects/{pid}/snapshots"
    for name in ("Draft A", "Keep me", "Draft B"):
        assert page.request.post(url, data={"label": name}).ok
    page.click("#histBtn")
    pop = page.locator("#histPop")
    selected = pop.locator(".srow.selected")
    pop.locator(".histCompare", has_text="Draft B").click(modifiers=["ControlOrMeta"])
    pop.locator(".histCompare", has_text="Draft A").click(modifiers=["Shift"])
    expect(selected).to_have_count(3)
    selected.first.locator(".histMore").click()
    expect(page.get_by_role("menuitem", name="Delete 3 versions")).to_be_visible()
    expect(page.get_by_role("menuitem", name="Compare versions")).to_have_count(0)
    page.keyboard.press("Escape")
    pop.locator(".histCompare", has_text="Keep me").click(modifiers=["ControlOrMeta"])
    expect(selected).to_have_count(2)
    expect(pop.locator(".srow.selected", has_text="Keep me")).to_have_count(0)
    selected.first.locator(".histMore").click()
    page.get_by_role("menuitem", name="Compare versions").click()
    expect(page.locator(".chgSince")).to_contain_text("Draft A")
    expect(page.locator(".chgAgainst")).to_contain_text("Draft B")
    page.keyboard.press("Escape")
    selected.last.locator(".histMore").click()
    page.get_by_role("menuitem", name="Delete 2 versions").click()
    expect(page.locator("#mHead")).to_contain_text("2 versions")
    page.click("#mNo")
    expect(selected).to_have_count(2)
    selected.first.locator(".histCompare").press("Delete")
    page.click("#mYes")
    expect(pop).not_to_contain_text("Draft")
    expect(pop.locator(".histCompare", has_text="Keep me")).to_be_visible()
    assert not any(s["label"].startswith("Draft") for s in page.request.get(url).json()["snapshots"])


def test_name_checkpoint_rename_compare_and_delete(page):
    did, pid = _setup(page, "versions_user")
    assert page.request.post(f"/api/projects/{pid}/snapshots", data={}).ok
    assert put_file(page.request, pid, "details.typ", "Changed").ok
    page.click('#menubar [data-menu="file"]')
    page.get_by_role("menuitem", name="Version history").click()
    page.click("#histPop .save")
    draft = page.locator("#histPop .srow").first.locator("input")
    expect(draft).to_be_focused()
    page.keyboard.press("Escape")
    expect(page.locator("#histPop .save")).to_be_focused()
    page.click("#histPop .save")
    draft.fill("Draft one")
    page.locator("#histPop .histDraft").get_by_role("button", name="Save").click()
    expect(page.locator("#histPop .srow", has_text="Draft one")).to_have_count(1)
    row = page.locator("#histPop .srow", has_text="Draft one")
    expect(row).not_to_contain_text("versions_user")
    expect(row.locator("time")).to_be_visible()
    row.locator(".nm").hover()
    details = page.locator(".verCard")
    expect(details).to_contain_text("details.typ")
    page.locator("#histPop .sTop").hover()
    expect(details).to_have_count(0)
    row.locator(".histMore").click()
    expect(details).to_have_count(0)
    expect(page.get_by_role("menuitem", name="Version details")).to_have_count(0)
    page.get_by_role("menuitem", name="Rename version").click()
    page.fill("#histPop .srow input.renameInput", "Release")
    page.keyboard.press("Enter")
    expect(page.locator("#histPop .srow", has_text="Release")).to_have_count(1)
    if not page.locator("#histPop").is_visible():
        page.click("#histBtn")
    # change something, then compare the checkpoint with the current project
    page.click("#cm .cm-content")
    page.keyboard.press("Control+Home")
    page.keyboard.press("End")
    page.keyboard.type(" EDITED")
    page.keyboard.press("Control+End")
    page.keyboard.type("\nline 21 appended")
    expect(page.locator("#cm .cm-content")).to_contain_text("line 21 appended")
    page.click("#histBtn")
    older = page.locator("#histPop .srow").last
    expect(older).to_be_visible()
    dot = "row => getComputedStyle(row.querySelector('circle')).fill"
    before = older.evaluate(dot)
    older.locator(".histMore").click()
    page.keyboard.press("Escape")
    expect(older.locator(".histMore")).to_be_focused()
    assert older.evaluate(dot) == before
    page.locator("#histPop .srow", has_text="Release").locator(".histCompare").click()
    card = page.locator(".chgCard")
    expect(card).to_be_visible()
    expect(card.locator(".chgFile", has_text="Main.typ")).to_have_count(1)  # sidebar path, never main.typ
    expect(card.locator(".chgLine.add", has_text="line 21 appended")).to_have_count(1)
    expect(card.locator(".chgLine.add mark", has_text="EDITED")).to_have_count(1)  # word-level highlight
    expect(card.locator(".chgLine.add .sg").first).to_have_text("+")
    expect(card.locator(".chgSum")).to_contain_text("+2")
    fold = card.locator(".chgFold")
    expect(fold).to_have_count(1)
    fold.click()  # hidden context opens
    expect(card.locator(".chgFold")).to_have_count(0)
    expect(card.locator(".chgLine.ctx", has_text="line 10 of")).to_have_count(1)
    card.locator(".chgSince").click()
    page.locator("#menu button").first.click()
    page.keyboard.press("Escape")
    expect(page.locator(".chgOverlay")).to_have_count(0)
    expect(page.locator("#histPop")).to_be_visible()
    # delete again
    page.locator("#histPop .srow", has_text="Release").locator(".histMore").click()
    page.get_by_role("menuitem", name="Delete version").click()
    page.click("#mYes")
    expect(page.locator("#histPop .srow", has_text="Release")).to_have_count(0)


def test_version_settings_token_test_points_at_the_problem(page):
    _setup(page, "gittest")
    page.locator("#histBtn").click()
    page.locator(".histSet").click()
    card = page.locator("#mCard")
    card.locator(".vsSwitch input").first.check()
    status, button = card.locator('.vsLog [role="status"]'), card.locator(".vsTestBtn")
    expect(card.locator(".vsLog")).to_be_hidden()  # nothing happened yet
    button.click()
    expect(status).to_contain_text("Enter a repository URL first.")
    expect(page.locator("#vs-setRemote")).to_be_focused()
    page.fill("#vs-setRemote", "https://git.example/thesis.git")
    expect(card.locator(".vsLog")).to_be_hidden()  # the complaint is outdated
    page.fill("#vs-tokenManual", "secret")

    sent, answers = [], []
    def answer(route):
        sent.append(route.request.post_data_json)
        if answers:  # otherwise the request stays pending
            route.fulfill(json={"ts": "2026-01-05T10:00:00+00:00", "kind": "test", **answers.pop(0)})

    page.route("**/versioning/test-token", answer)
    answers.append({"ok": False, "code": "access_denied", "detail": "raw"})
    button.click()
    expect(status).to_contain_text("Access denied.")
    expect(page.locator("#vs-tokenManual")).to_be_focused()
    answers.append({"ok": True, "code": "new_branch", "detail": "main"})
    button.click()
    expect(status).to_contain_text("this token can push. Branch main will be created")
    assert sent[-1] == {"remote": "https://git.example/thesis.git", "branch": "main", "token": "secret"}
    card.locator(".vsLogMore").click()
    expect(card.locator("#vsLogOld")).to_contain_text("Access denied.")
    button.click()  # stays unanswered
    expect(button).to_be_disabled()
    page.fill("#vs-setBranch", "drafts")
    expect(button).to_be_enabled()  # an edit gives the button back

    card.locator(".mCloseX").click()
    page.route("**/versioning/log", lambda route: route.fulfill(json={"entries": [{"ts": "", "kind": "push", "ok": True, "code": "ok", "detail": ""}] * 6}))
    page.locator(".histSet").click()
    # The dialog opens complete: its very first frame already shows the last push.
    first = page.wait_for_function("() => document.querySelector('.vsTestBtn') && [document.querySelector('.vsLog [role=status]').textContent]")
    assert first.json_value() == ["Pushed."]

    # A window that is too low scrolls the entries first, and the whole dialog only when that is not enough.
    scrolls = "([list, dialog]) => ['.vsLogList', '#mCard'].map(s => document.querySelector(s)).map(n => n.scrollHeight - n.clientHeight > 1).join() === [list, dialog].join()"
    card.locator(".vsSwitch input").first.check()
    card.locator(".vsLogMore").click()
    expect(card.locator(".vsLogList .vsLogLine")).to_have_count(4)
    page.wait_for_function(scrolls, arg=[False, False])
    room = page.evaluate("document.querySelector('#mCard').offsetHeight")
    page.set_viewport_size({"width": 1200, "height": room + 32 - 10})
    page.wait_for_function(scrolls, arg=[True, False])
    page.set_viewport_size({"width": 1200, "height": room - 150})
    page.wait_for_function(scrolls, arg=[True, True])
    page.set_viewport_size({"width": 1200, "height": 900})
    page.wait_for_function(scrolls, arg=[False, False])
