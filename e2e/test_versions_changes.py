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
    card, box = details.bounding_box(), row.bounding_box()
    assert card["x"] < box["x"] < card["x"] + card["width"], (card, box)  # down and to the left, reaching into the row
    assert abs(card["y"] - (box["y"] + box["height"] - 4)) < 1, (card, box)
    sq = row.locator(".histMore").bounding_box()
    assert sq["width"] == sq["height"], sq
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
