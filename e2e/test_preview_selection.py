"""Exercise real browser selections over the rendered PDF, not synthetic clicks."""

from pathlib import Path
from tempfile import TemporaryDirectory

import pytest
from playwright.sync_api import expect

from e2e.helpers import open_project, put_file, put_source, register_api, still


def _open(page, name, text, chapter=None):
    register_api(page, name)
    doc = page.request.post("/api/docs/create", data={"title": "Selection", "content": text}).json()["id"]
    if chapter:
        pid = page.request.get(f"/api/docs/{doc}").json()["project_id"]
        assert put_file(page.request, pid, "chapter.typ", chapter).ok
    page.goto("/")
    open_project(page, "Selection")
    expect(page.locator(".pvTextLayer span").first).to_be_visible(timeout=60_000)
    still(page, n=1)
    return doc


def _point(page, word, offset, occurrence=0):
    return page.locator(".pvTextLayer span").filter(has_text=word).nth(occurrence).evaluate(
        """(span, [word, offset]) => {
          const r = document.createRange(), i = span.textContent.indexOf(word) + offset
          r.setStart(span.firstChild, i)
          r.collapse(true)
          const b = r.getBoundingClientRect(), y = b.top + b.height / 2
          // WebKit rounds transformed caret boxes differently from pointer hit testing.
          for (const dx of [0, 1, -1, 2, -2]) {
            const hit = document.caretRangeFromPoint?.(b.left + dx, y)
            if (hit?.startContainer === span.firstChild && hit.startOffset === i) return [b.left + dx, y]
          }
          return [b.left, y]
        }""", [word, offset])


def _drag(page, start, end):
    page.mouse.move(*start)
    page.mouse.down()
    page.mouse.move(*end, steps=10)
    page.mouse.up()
    page.wait_for_function("!getSelection().isCollapsed")


def test_preview_selection_tracks_drag_and_direction_before_release(page):
    _open(page, "pv_live", "First middle last.\n\nAnother line.")
    pos = page.locator("#pos")
    start = _point(page, "middle", 0)
    page.mouse.move(*start)
    page.mouse.down()
    for word, offset, column in [("last", 4, 18), ("middle", 3, 10), ("First", 1, 2)]:
        page.mouse.move(*_point(page, word, offset), steps=5)
        expect(pos).to_have_text(f"Line 1, column {column}")
        expect(page.locator("#cm .cm-selectionBackground").first).to_be_visible()
        expect(page.locator("#pvSelection")).to_be_hidden()
    page.mouse.up()
    expect(page.locator("#pvCopy")).to_be_visible()
    page.click("#pvComment")
    expect(page.locator("#pop .nwQt")).to_contain_text("irst")


def _save_offline_copy(page, delete):
    doc = _open(page, f"pv_cold_{int(delete)}", 'Main text.\n\n#include "chapter.typ"', "Chapter text.")
    page.click("#exportBtn")
    page.locator("#menu").get_by_text("Save offline copy").click()
    page.click("#mYes")
    expect(page.locator("#toast")).to_contain_text("Offline copy saved", timeout=60_000)
    assert not page.evaluate("""async () => (await (await caches.open('typst-editor-shell')).keys())
        .some(req => new URL(req.url).pathname.startsWith('/api/'))""")
    # The saved copy predates this synced edit. Restoring plain text would insert it twice.
    page.click("#cm .cm-content")
    page.keyboard.press("ControlOrMeta+Home")
    page.keyboard.insert_text("New ")
    page.wait_for_function("""async id => (await (await fetch('/api/docs/' + id)).json()).content.startsWith('New ')""", arg=doc, polling=500)
    return doc


@pytest.fixture
def offline_profile():
    # WebKit drops private Cache Storage on last-tab close. Chromium on the Pi's
    # small /tmp tmpfs rejects the large compiler assets in a persistent profile.
    results = Path(__file__).resolve().parents[1] / "test-results"
    results.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=results) as profile:
        yield profile


@pytest.mark.parametrize("delete", [False, True])
def test_offline_restart_compiles_and_rejoins_the_existing_document(browser, base_url, offline_profile, delete):
    launch = browser.browser_type.launch_persistent_context
    with launch(offline_profile, base_url=base_url, locale="en-US") as ctx:
        page = ctx.pages[0]
        doc = _save_offline_copy(page, delete)
        ctx.set_offline(True)
        if delete:
            page.keyboard.press("Shift+Home")
            page.keyboard.press("Backspace")
        else:
            page.keyboard.insert_text("draft ")
        expected = "Main text." if delete else "New draft Main text."
        assert page.locator("#cm .cm-content").inner_text().splitlines()[0] == expected
        page.goto("about:blank")  # real pagehide; only the restarted browser can send the deletion
    with launch(offline_profile, base_url=base_url, locale="en-US", offline=True) as ctx:
        fresh = ctx.pages[0]
        errors = []
        fresh.on("pageerror", lambda error: errors.append(str(error)))
        fresh.goto("/")
        fresh.get_by_text("Open offline copy").click()
        fresh.locator("#toast").get_by_text("Restore", exact=True).click()
        assert fresh.locator("#cm .cm-content").inner_text().splitlines()[0] == expected
        expect(fresh.locator(".pvTextLayer span", has_text="Chapter")).to_be_visible(timeout=60_000)
        fresh.keyboard.press("ControlOrMeta+f")
        expect(fresh.locator("#fQ")).to_be_focused()
        fresh.fill("#fQ", "draft")
        search_fields = ("#fQ", "#fR", "#q", "#wsQ", "#modQ", "#reviewQ")
        for field in search_fields:
            expect(fresh.locator(field)).to_be_enabled()
        fresh.keyboard.press("Escape")
        fresh.click("#cm .cm-content")
        fresh.keyboard.press("ControlOrMeta+Home")
        fresh.keyboard.insert_text("Offline ")
        expect(fresh.locator(".pvTextLayer span", has_text="Offline")).to_be_visible()
        _drag(fresh, _point(fresh, "Chapter", 0), _point(fresh, "Chapter", 7))
        expect(fresh.locator('#tabs [aria-selected="true"]')).to_contain_text("chapter.typ")
        expect(fresh.locator("#pos")).to_have_text("Line 1, column 8")
        ctx.set_offline(False)
        expect(fresh.locator("#wsTxt")).to_have_text("Live", timeout=20_000)
        for field in search_fields:
            expect(fresh.locator(field)).to_be_enabled()
        fresh.wait_for_function("dispatchEvent(new Event('beforeunload', {cancelable:true}))", timeout=20_000)
        fresh.wait_for_function("""async ([id, expected]) =>
            (await (await fetch('/api/docs/' + id)).json()).content.split('\\n')[0] === expected""",
            arg=[doc, "Offline " + expected], polling=500, timeout=20_000)
        assert not errors


@pytest.mark.parametrize("chapter,close_all", [(False, False), (True, False), (True, True)])
def test_offline_demotion_retains_unaccepted_draft(page, browser, base_url, chapter, close_all):
    writer = f"pv_writer_{int(chapter)}_{int(close_all)}"
    register_api(page, writer)
    owner = browser.new_page(base_url=base_url)
    try:
        register_api(owner, f"pv_owner_{int(chapter)}_{int(close_all)}")
        content = 'Main\n\n#include "chapter.typ"' if chapter else "Original"
        doc = owner.request.post("/api/docs/create", data={"title": "Changes", "content": content}).json()["id"]
        project = owner.request.get(f"/api/docs/{doc}").json()["project_id"]
        if chapter:
            assert put_file(owner.request, project, "chapter.typ", "Original").ok
        members = f"/api/projects/{project}/members"
        assert owner.request.post(members, data={"username": writer, "role": "editor"}).ok
        page.goto("/")
        open_project(page, "Changes")
        if chapter:
            expect(page.locator(".pvTextLayer span", has_text="Original")).to_be_visible(timeout=60_000)
            still(page, n=1)
            page.mouse.click(*_point(page, "Original", 3))
        expect(page.locator("#cm .cm-content")).to_contain_text("Original")
        page.context.set_offline(True)
        page.click("#cm .cm-content")
        page.keyboard.press("ControlOrMeta+End")
        page.keyboard.insert_text(" draft")
        assert owner.request.post(members, data={"username": writer, "role": "reviewer"}).ok
        page.context.set_offline(False)
        expect(page.locator("#roBanner")).to_be_visible()
        expect(page.locator("#wsTxt")).to_have_text("Live")
        assert page.evaluate("!dispatchEvent(new Event('beforeunload', {cancelable:true}))")
        if chapter:
            if close_all:
                page.locator("#tabs .tab", has_text="chapter.typ").click(button="right")
                page.get_by_text("Close all tabs", exact=True).click()
            else:
                page.locator("#tabs .tab", has_text="Changes").first.click()
            page.get_by_text("Keep local draft and leave", exact=True).click()
            if close_all:
                expect(page.locator("#welcome")).to_be_visible()
            else:
                expect(page.locator("#cm .cm-content")).to_contain_text("Main")
            stash = page.evaluate("id => JSON.parse(localStorage.getItem('typst-filestash-' + id + '-chapter.typ'))", doc)
            assert stash["base"] == "Original"
        else:
            stash = page.evaluate("id => JSON.parse(localStorage.getItem('typst-pending-' + id))", doc)
            assert stash["update"]
        assert stash["c"] == "Original draft"
    finally:
        page.context.set_offline(False)
        owner.close()


@pytest.mark.parametrize("live", [False, True])
@pytest.mark.parametrize("peer", [False, True])
def test_chapter_restore_respects_the_original_version(page, live, peer):
    if not live:
        page.route_web_socket("**/ws/file/**", lambda ws: ws.close(code=4403))
    doc = _open(page, f"pv_recover_{int(live)}_{int(peer)}", 'Main\n\n#include "chapter.typ"', "Original")
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    url = f"/api/projects/{project}/files/chapter.typ"
    version = page.request.get(url).headers["x-file-version"]
    page.context.set_offline(True)
    try:
        expect(page.locator("#offline")).to_be_visible()
        page.mouse.click(*_point(page, "Original", 2))
        expect(page.locator("#cm .cm-content")).to_have_text("Original")
        page.click("#cm .cm-content")
        page.keyboard.press("ControlOrMeta+End")
        page.keyboard.insert_text(" draft")
        expect(page.locator("#cm .cm-content")).to_have_text("Original draft")
        # Commit the peer edit while the editor is still offline, before a
        # navigation can release Chromium's network override for pagehide.
        if peer:
            assert put_file(page.request, project, "chapter.typ", "Peer version", version).ok
        page.goto("about:blank")
    finally:
        page.context.set_offline(False)
    shown = "Peer version" if peer else "Original"
    assert page.request.get(url).text() == shown
    page.goto("/")
    stash = page.evaluate("id => JSON.parse(localStorage.getItem('typst-filestash-' + id + '-chapter.typ'))", doc)
    assert stash["c"] == "Original draft" and stash["version"] == version
    expect(page.locator(".pvTextLayer span", has_text=shown)).to_be_visible(timeout=60_000)
    still(page, n=1)
    page.mouse.click(*_point(page, shown, 2))
    page.locator("#toast").get_by_text("Restore", exact=True).click()
    if peer:
        expect(page.locator("#toast")).to_contain_text("Changed elsewhere")
        expect(page.locator("#cm .cm-content")).to_have_text("Peer version")
        assert page.request.get(url).text() == "Peer version"
    else:
        expect(page.locator("#cm .cm-content")).to_have_text("Original draft")
        page.wait_for_function("async url => (await (await fetch(url)).text()) === 'Original draft'", arg=url, polling=500)


def test_offline_restore_cannot_overwrite_a_cached_live_edit(page, browser, base_url):
    doc = _open(page, "pv_live_cache", 'Main\n\n#include "chapter.typ"', "Original")
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    url = f"/api/projects/{project}/files/chapter.typ"
    version = page.request.get(url).headers["x-file-version"]
    page.mouse.click(*_point(page, "Original", 2))
    expect(page.locator("#cm .cm-content")).to_have_text("Original")
    peer = browser.new_page(base_url=base_url)
    try:
        register_api(peer, "pv_live_peer")
        assert page.request.post(f"/api/projects/{project}/members", data={"username": "pv_live_peer", "role": "editor"}).ok
        peer.goto("/")
        open_project(peer, "Selection")
        peer.locator('#wsFiles [data-package-key="file::chapter.typ"]').click()
        expect(peer.locator("#cm .cm-content")).to_have_text("Original")
        peer.click("#cm .cm-content")
        peer.keyboard.press("ControlOrMeta+End")
        peer.keyboard.insert_text(" from peer")
        expect(page.locator("#cm .cm-content")).to_contain_text("from peer")
        page.context.set_offline(True)
        page.locator("#tabs button.tab").first.click()
        expect(page.locator("#cm .cm-content")).to_contain_text("Main")
        page.evaluate("""([id, version]) => localStorage.setItem('typst-filestash-' + id + '-chapter.typ',
            JSON.stringify({t: Date.now(), user: 'pv_live_cache', c: 'Old draft', version}))""", [doc, version])
        page.locator("#tabs .tab", has_text="chapter.typ").click()
        page.locator("#toast").get_by_text("Restore", exact=True).click()
        expect(page.locator("#toast")).to_contain_text("Changed elsewhere")
        expect(page.locator("#cm .cm-content")).to_have_text("Original from peer")
        page.context.set_offline(False)
        expect(page.locator("#wsTxt")).to_have_text("Live")
        page.wait_for_function("async url => (await (await fetch(url)).text()) === 'Original from peer'", arg=url, polling=500)
        # Let the preview refresh its version list before the first edit to the reopened chapter.
        page.wait_for_event("response", predicate=lambda r: r.url.endswith(f"/api/projects/{project}/files") and r.ok)
        still(page, n=1)
        page.click("#cm .cm-content")
        page.keyboard.press("ControlOrMeta+End")
        with page.expect_response(lambda r: r.request.method == "PUT" and url in r.url) as saved:
            page.keyboard.insert_text(" and me")
        assert saved.value.ok
        assert page.request.get(url).text() == "Original from peer and me"
    finally:
        page.context.set_offline(False)
        peer.close()


def test_rejected_live_edit_keeps_a_recoverable_main_draft(page):
    page.add_init_script("""window.WebSocket = class extends WebSocket {
        constructor(...args) {
            super(...args)
            this.addEventListener('close', e => { if (e.code === 4409) window.sizeRejected = true })
        }
    }""")
    doc = _open(page, "pv_rejected_main", "Original")
    page.click("#cm .cm-content")
    page.keyboard.press("ControlOrMeta+End")
    extra = "x" * 200_001
    page.keyboard.insert_text(extra)
    page.wait_for_function("window.sizeRejected")
    assert page.evaluate("!dispatchEvent(new Event('beforeunload', {cancelable:true}))")
    page.evaluate("window.goHome()")
    expect(page.locator("#welcome")).to_be_visible()
    draft = page.evaluate("id => JSON.parse(localStorage.getItem('typst-pending-' + id))", doc)
    assert draft["c"] == "Original" + extra
    assert draft["update"]
    assert page.request.get(f"/api/docs/{doc}").json()["content"] == "Original"


@pytest.mark.parametrize("partial", [False, True])
def test_offline_home_keeps_main_room_when_storage_is_full(page, partial):
    doc = _open(page, f"pv_full_storage_{int(partial)}", "Original")
    page.evaluate("""partial => {
        const set = Storage.prototype.setItem
        Storage.prototype.setItem = function (key, value) {
            if (key.startsWith('typst-pending-') && (!partial || JSON.parse(value).update))
                throw new DOMException('Full', 'QuotaExceededError')
            return set.call(this, key, value)
        }
    }""", partial)
    page.context.set_offline(True)
    try:
        page.click("#cm .cm-content")
        page.keyboard.press("ControlOrMeta+End")
        page.keyboard.insert_text(" draft")
        page.evaluate("window.goHome()")
        expect(page.locator("#cm .cm-content")).to_have_text("Original draft")
        expect(page.locator("#toast")).to_contain_text("could not be stored")
        assert page.evaluate("!dispatchEvent(new Event('beforeunload', {cancelable: true}))")
    finally:
        page.context.set_offline(False)
    page.wait_for_function("async id => (await (await fetch('/api/docs/' + id)).json()).content === 'Original draft'", arg=doc, polling=500)


def test_offline_main_survives_navigation_to_a_clean_chapter(page):
    doc = _open(page, "pv_dirty_main", 'Main text.\n\n#include "chapter.typ"', "Chapter text.")
    page.context.set_offline(True)
    try:
        page.click("#cm .cm-content")
        page.keyboard.press("ControlOrMeta+Home")
        page.keyboard.insert_text("Draft ")
        expect(page.locator(".pvTextLayer span", has_text="Draft")).to_be_visible()
        page.mouse.click(*_point(page, "Chapter", 3))
        expect(page.locator('#tabs [aria-selected="true"]')).to_contain_text("chapter.typ")
        assert page.evaluate("!dispatchEvent(new Event('beforeunload', {cancelable:true}))")
        page.evaluate("dispatchEvent(new Event('pagehide'))")
        stash = page.evaluate("id => JSON.parse(localStorage.getItem('typst-pending-' + id))", doc)
        assert stash["c"] == 'Draft Main text.\n\n#include "chapter.typ"'
    finally:
        page.context.set_offline(False)


@pytest.mark.parametrize("qualified", [False, True])
def test_imported_layout_cannot_steal_the_footnote_or_body(page, qualified):
    register_api(page, f"pv_imported_box_{int(qualified)}")
    call = '#import "helpers.typ"\n#helpers.box' if qualified else '#import "helpers.typ": box\n#box'
    src = call + '[#include "a.typ"]\n#std.footnote[Review]' + ("" if qualified else "\nReview")
    doc = page.request.post("/api/docs/create", data={"title": "Notes", "content": src}).json()["id"]
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    assert put_file(page.request, project, "helpers.typ", "#let box(body) = none").ok
    assert put_file(page.request, project, "a.typ", "Review").ok
    page.goto("/")
    open_project(page, "Notes")
    runs = page.locator(".pvTextLayer span", has_text="Review")
    positions = [(3, 17)] if qualified else [(4, 3), (3, 17)]
    expect(runs).to_have_count(len(positions), timeout=60_000)
    for i, (line, col) in enumerate(positions):
        runs.nth(i).evaluate("el => el.scrollIntoView({block: 'center'})")
        still(page, n=1)
        page.mouse.click(*_point(page, "Review", 2, i))
        expect(page.locator("#pos")).to_have_text(f"Line {line}, column {col}")
    note = len(positions) - 1
    _drag(page, _point(page, "Review", 0, note), _point(page, "Review", 6, note))
    expect(page.locator("#pvCopy")).to_be_visible()
    expect(page.locator("#pvComment")).to_be_hidden()
    expect(page.locator('#tabs [aria-selected="true"]')).to_contain_text("Notes")


@pytest.mark.parametrize("part,phrase,body", [
    ("header", "Methods", "Intro text#footnote[See Methods later]."),
    ("header", "Research Methods", "Intro text#footnote[Research Methods]."),
    ("header", "Research Methods", "#quote(block: true, attribution: [Research Methods])[Intro text]"),
    ("footer", "Methods", "Intro text#footnote[Methods]."),
    ("footer", "Research Methods", "Intro text#footnote[Research Methods]."),
])
def test_running_text_does_not_jump_to_a_note(page, part, phrase, body):
    name = f"pv_{part}_{len(phrase)}_{int(body.startswith('#'))}"
    margin = "1cm" if part == "footer" or body.startswith("#") else "4cm"
    _open(page, name, f"#set page(margin: {margin}, {part}: [{phrase}])\n{body}\n#pagebreak()\nSecond page.")
    runs = page.locator(".pvTextLayer span", has_text="Methods")
    expect(runs).to_have_count(3)
    note = 1 if part == "header" else 0
    for i in range(3):
        runs.nth(i).evaluate("el => el.scrollIntoView({block: 'center'})")
        still(page, n=2 if i == 2 else 1)
        page.mouse.click(*_point(page, "Methods", 2, i))
        if i == note:
            expect(page.locator("#pos")).to_have_text(f"Line 2, column {body.index('Methods') + 3}")
        else:
            expect(page.locator("#pos")).to_contain_text("Line 1,")


@pytest.mark.parametrize("later", [False, True])
def test_preview_identical_footnote_and_credit_clicks(page, later):
    footnote = "Review" if later else "Review now"
    quote = "Other body]\n\nSame words" if later else "Same words]"
    src = f'#std.footnote[{footnote}]\n{footnote}\n\n#pagebreak()\n#quote(block: true, attribution: [Same words])[{quote}'
    _open(page, f"pv_note_credit_{int(later)}", src)
    credit = [(5, 35), (7, 1)] if later else [(5, 48), (5, 35)]
    for word, positions in [("Review", [(2, 1), (1, 15)]), ("Same", credit)]:
        runs = page.locator(".pvTextLayer span", has_text=word)
        expect(runs).to_have_count(2)
        for i, (line, col) in enumerate(positions):
            span = runs.nth(i)
            span.evaluate("el => el.scrollIntoView({block: 'center'})")
            still(page, n=1 if word == "Review" else 2)
            page.mouse.click(*_point(page, word, 2, i))
            expect(page.locator("#pos")).to_have_text(f"Line {line}, column {col + 2}")


def test_preview_click_tracks_a_peer_insertion_during_open(page):
    page.route_web_socket("**/ws/file/**", lambda ws: ws.close(code=4403))
    doc = _open(page, "pv_peer_insert", 'Main text.\n\n#include "chapter.typ"', "Target")
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    pending = []
    page.route("**/files/chapter.typ", lambda route: pending.append(route))
    with page.expect_request("**/files/chapter.typ"):
        page.mouse.click(*_point(page, "Target", 2))
    version = page.request.get(f"/api/projects/{project}/files/chapter.typ").headers["x-file-version"]
    assert put_file(page.request, project, "chapter.typ", "Tarif\nTarget", version).ok
    pending[0].continue_()
    expect(page.locator("#cm .cm-content")).to_contain_text("Tarif")
    expect(page.locator("#pos")).to_have_text("Line 2, column 3")


@pytest.mark.parametrize("block", [False, True])
def test_preview_drag_opens_include_once_and_uses_latest_endpoint(page, block):
    page.route_web_socket("**/ws/file/**", lambda ws: ws.close(code=4403))
    include = '#{\n  include "chapter.typ"\n  [After]\n}' if block else '#include "chapter.typ"'
    _open(page, f"pv_live_include_{int(block)}", "Main text.\n\n" + include, "Chapter selection here.")
    pending = []
    page.route("**/files/chapter.typ", lambda route: pending.append(route))
    start = _point(page, "Chapter", 2)
    page.mouse.move(*start)
    page.mouse.down()
    with page.expect_request("**/files/chapter.typ"):
        page.mouse.move(*_point(page, "Chapter", 5), steps=4)
    page.mouse.move(*_point(page, "selection", 6), steps=6)
    pending[0].continue_()
    expect(page.locator("#pos")).to_have_text("Line 1, column 15")
    expect(page.locator('#tabs [aria-selected="true"]')).to_contain_text("chapter.typ")
    assert _point(page, "Chapter", 2) == start
    assert len(pending) == 1
    page.mouse.move(*_point(page, "Main", 0), steps=8)
    expect(page.locator("#cm .cm-selectionBackground")).to_have_count(0)
    page.mouse.up()
    expect(page.locator("#pvCopy")).to_be_visible()
    expect(page.locator("#pvComment")).to_be_hidden()


def test_preview_copy_button_overrides_focus_but_not_keyboard_copy(page):
    _open(page, "pv_focus_copy", "Start with *bold* and finish here.")
    page.context.grant_permissions(["clipboard-read", "clipboard-write"])
    page.evaluate("""() => {
        window.readCopy = navigator.clipboard.readText.bind(navigator.clipboard)
        Object.defineProperty(navigator, 'clipboard', {value: undefined})
    }""")
    _drag(page, _point(page, "with", 1), _point(page, "finish", 3))
    page.evaluate("window.paperRange = getSelection().getRangeAt(0).cloneRange()")
    page.keyboard.press("ControlOrMeta+f")
    expect(page.locator("#fQ")).to_be_focused()
    page.fill("#fQ", "search term")
    page.locator("#fQ").select_text()
    page.keyboard.press("ControlOrMeta+c")
    assert page.evaluate("readCopy()") == "search term"
    # Chromium clears the paper selection on focus. Recreate browsers retaining both.
    page.evaluate("getSelection().removeAllRanges(); getSelection().addRange(paperRange)")
    expect(page.locator("#fQ")).to_be_focused()
    expect(page.locator("#pvCopy")).to_be_visible()
    page.click("#pvCopy")
    assert page.evaluate("readCopy()") == "ith bold and fin"
    expect(page.locator("#fQ")).to_be_focused()


def test_preview_drag_copy_comment_and_click(page):
    doc = _open(page, "pv_select", "= Review\n\nStart with *bold* and finish here.")
    page.context.grant_permissions(["clipboard-read", "clipboard-write"])
    before = page.locator("#preview").evaluate("el => el.scrollTop")
    _drag(page, _point(page, "with", 1), _point(page, "finish", 3))
    expect(page.locator("#pvComment")).to_be_visible()
    expect(page.locator("#cm .cm-selectionBackground").first).to_be_visible()
    assert page.locator("#preview").evaluate("el => el.scrollTop") == before
    page.keyboard.press("ControlOrMeta+c")
    assert page.evaluate("navigator.clipboard.readText()") == "ith bold and fin"
    page.evaluate("navigator.clipboard.writeText('reset')")
    expect(page.locator("#pvCopy")).to_have_accessible_name("Copy")
    page.click("#pvCopy")
    page.wait_for_function("async () => await navigator.clipboard.readText() === 'ith bold and fin'")
    page.evaluate("""async () => {
        await navigator.clipboard.writeText('reset')
        navigator.clipboard.writeText = () => Promise.reject(new DOMException('Not allowed', 'NotAllowedError'))
    }""")
    page.click("#pvCopy")
    page.wait_for_function("async () => await navigator.clipboard.readText() === 'ith bold and fin'")
    assert page.evaluate("!getSelection().isCollapsed")
    page.click("#pvComment")
    expect(page.locator("#popNew")).to_be_focused()
    expect(page.locator("#pop .nwQt")).to_contain_text("ith bold and fin")
    with page.expect_response(lambda r: r.url.endswith(f"/api/docs/{doc}/comments") and r.request.method == "POST") as resp:
        page.fill("#popNew", "Please check this")
        page.keyboard.press("Enter")
    assert resp.value.ok
    body = resp.value.request.post_data_json
    assert body["quote"] == "ith bold and fin"
    assert body["anchor_quote"] == "ith *bold* and fin" and body["anchor_range"]
    expect(page.locator("#pop")).to_be_hidden()
    page.wait_for_function("CSS.highlights.get('pv-comments')?.size > 0")
    editor = page.locator("#cm .cm-hl", has_text="bold").first
    hover = page.locator("#pvCommentHover")
    page.mouse.move(*_point(page, "bold", 2))
    expect(hover).to_contain_text("Please check this")
    expect(page.locator("#cm .cm-hl-claim").first).to_be_visible()
    hover.click()
    expect(page.locator("#pop")).to_contain_text("Please check this")
    page.keyboard.press("Escape")
    editor.hover()
    expect(page.locator("#cmWrap .typ-hover.full")).to_contain_text("Please check this")
    page.wait_for_function("CSS.highlights.get('pv-comment-hover')?.size > 0")
    page.mouse.click(*_point(page, "bold", 2))
    expect(page.locator("#pop")).to_contain_text("Please check this")
    expect(page.locator("#pop .qt")).to_contain_text("ith bold and fin")
    page.click('#pop button[title="Done"]')
    page.wait_for_function("!CSS.highlights.get('pv-comments')?.size")
    page.keyboard.press("Escape")
    page.mouse.click(*_point(page, "Review", 2))
    expect(page.locator("#pos")).to_contain_text("Line 1,")
    expect(page.locator("#cm .cm-selectionBackground")).to_have_count(0)


def test_editor_comment_can_be_previewed_and_reopened_on_paper(page):
    _open(page, "pv_from_editor", "Water temperature.")
    page.locator("#cm .cm-content").click()
    page.keyboard.press("ControlOrMeta+a")
    page.click("#cNew")
    page.fill("#popNew", "Recorded at noon")
    page.keyboard.press("Enter")
    expect(page.locator("#cm .cm-hl").first).to_be_visible()
    page.wait_for_function("CSS.highlights.get('pv-comments')?.size > 0")
    point = _point(page, "temperature", 4)
    page.mouse.move(*point)
    expect(page.locator("#pvCommentHover")).to_contain_text("Recorded at noon")
    page.mouse.click(*point)
    expect(page.locator("#pvCommentHover")).to_be_hidden()
    expect(page.locator("#pop")).to_contain_text("Recorded at noon")


def test_read_view_uses_printed_quote_and_tracks_source_separately(page):
    doc = _open(page, "pv_quote", '#set text(lang: "de")\nEr sagte "Hallo".\n// internal note\nDann ging er.')
    page.click("#syncBtn")
    page.click("#vRead")
    still(page, n=1)
    _drag(page, _point(page, "Er sagte", 0), _point(page, "Dann", 4))
    page.click("#pvComment")
    quote = 'Er sagte \u201eHallo\u201c. Dann'
    expect(page.locator("#pop .nwQt")).to_contain_text(quote)
    with page.expect_response(lambda r: r.url.endswith(f"/api/docs/{doc}/comments") and r.request.method == "POST") as resp:
        page.fill("#popNew", "Good")
        page.keyboard.press("Enter")
    body = resp.value.request.post_data_json
    assert " ".join(body["quote"].split()) == quote
    assert body["anchor_quote"] == 'Er sagte "Hallo".\n// internal note\nDann'
    assert body["anchor_range"]


def test_preview_comment_rejects_replacement_by_collaborator(page):
    doc = _open(page, "pv_peer", "Original passage here.")
    peer = page.context.new_page()
    peer.goto("/")
    open_project(peer, "Selection")
    expect(peer.locator("#cm .cm-content")).to_contain_text("Original")
    _drag(page, _point(page, "Original", 0), _point(page, "passage", 7))
    page.click("#pvComment")
    page.fill("#popNew", "My pending comment")
    put_source(peer, "Different passage here.\n#unknown-call()")
    expect(page.locator("#cm .cm-content")).to_contain_text("Different")
    page.click("#eBadge")
    expect(page.locator("#toast")).to_contain_text("Show errors")
    expect(page.locator("#popNew")).to_have_text("My pending comment")
    page.locator("#popNew").press("Enter")
    expect(page.locator("#toast")).to_contain_text("selected passage changed")
    expect(page.locator("#popNew")).to_have_text("My pending comment")
    assert not page.request.get(f"/api/docs/{doc}/comments").json()["comments"]
    peer.close()


def test_preview_proposal_original_cannot_comment_on_replacement(page):
    base = "Alpha red end."
    doc = _open(page, "pv_original", base)
    project = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    response = page.request.post(f"/api/projects/{project}/proposals", data={"title": "Review", "files": [{
        "kind": "document", "doc_id": doc, "path": "main.typ", "action": "modify",
        "base": base, "content": "Alpha red finish.", "changes": [{"old_string": "end", "new_string": "finish"}],
    }]})
    assert response.ok, response.text()
    put_source(page, "Alpha blue end.")
    expect(page.locator(".pvTextLayer")).to_contain_text("blue")
    page.evaluate("entry => window.openTopPackage(entry)", {"project": project, "id": response.json()["id"]})
    expect(page.locator(".pvTextLayer")).to_contain_text("finish")
    page.get_by_role("button", name="Show original", exact=True).click()
    expect(page.locator(".pvTextLayer")).to_contain_text("red end.")
    still(page, n=1)
    _drag(page, _point(page, "red", 0), _point(page, "red", 3))
    expect(page.locator("#pos")).to_have_text("Line 1, column 10")
    expect(page.locator("#pvComment")).to_be_hidden()
    _drag(page, _point(page, "Alpha", 0), _point(page, "Alpha", 5))
    page.click("#pvComment")
    with page.expect_response(lambda r: r.url.endswith(f"/api/docs/{doc}/comments") and r.request.method == "POST") as posted:
        page.fill("#popNew", "Still matches")
        page.keyboard.press("Enter")
    assert posted.value.ok
    body = posted.value.request.post_data_json
    assert body["anchor_quote"] == body["quote"] == "Alpha" and body["anchor_range"]


def test_preview_comment_survives_failed_navigation(page):
    register_api(page, "pv_nav")
    doc = page.request.post("/api/docs/create", data={"title": "Selection", "content": "Stay here."}).json()["id"]
    other = page.request.post("/api/docs/create", data={"title": "Missing", "content": "Other."}).json()["id"]
    page.goto("/")
    open_project(page, "Selection")
    expect(page.locator(".pvTextLayer span").first).to_be_visible(timeout=60_000)
    still(page, n=1)
    _drag(page, _point(page, "Stay", 0), _point(page, "Stay", 4))
    page.click("#pvComment")
    page.fill("#popNew", "Still here")
    page.route(f"**/api/docs/{other}", lambda route: route.fulfill(status=404, json={"detail": "Missing document"}))
    with page.expect_response(f"**/api/docs/{other}") as failed:
        open_project(page, "Missing")
    assert failed.value.status == 404
    expect(page.locator("#popNew")).to_have_text("Still here")
    with page.expect_response(lambda r: r.url.endswith(f"/api/docs/{doc}/comments") and r.request.method == "POST") as posted:
        page.locator("#popNew").press("Enter")
    assert posted.value.ok
    assert posted.value.request.post_data_json["anchor_quote"] == "Stay"


def test_read_view_quote_keeps_reply_and_comment_visible(page):
    doc = _open(page, "pv_reply", "Die Temperatur ist gestiegen." + "\n#pagebreak()\nMore text." * 10)
    page.click("#vRead")
    still(page, n=1)
    _drag(page, _point(page, "Temperatur", 0), _point(page, "Temperatur", 10))
    page.click("#pvComment")
    page.fill("#popNew", "Check this")
    page.keyboard.press("Enter")
    expect(page.locator("#pop")).to_be_hidden()
    page.wait_for_function("CSS.highlights.get('pv-comments')?.size > 0")
    page.mouse.click(*_point(page, "Temperatur", 3))
    card = page.locator("#pop")
    expect(card).to_contain_text("Check this")
    y = card.bounding_box()["y"]
    preview = page.locator("#preview")
    preview.evaluate("el => el.scrollTop += 20")
    page.wait_for_function("y => Math.abs(document.getElementById('pop').getBoundingClientRect().top - y) < 2", arg=y - 20)
    preview.evaluate("el => el.scrollTop = el.clientHeight")
    expect(card).to_be_hidden()
    preview.evaluate("el => el.scrollTop = 0")
    still(page, n=1)
    page.mouse.click(*_point(page, "Temperatur", 3))
    reply = page.locator("#pop [data-comment-draft]")
    reply.fill("Unsent reply")
    pending = []
    page.route(f"**/api/docs/{doc}/comments", lambda r: pending.append(r) if r.request.method == "POST" else r.continue_())
    with page.expect_request(lambda r: r.method == "POST" and r.url.endswith("/comments")):
        reply.press("Enter")
    page.locator("#preview").evaluate("el => el.scrollTop = el.scrollHeight")
    expect(page.locator('.pvPage[data-page="11"] .pvTextLayer')).to_be_visible()
    pending[0].fulfill(status=409, json={"detail": "Reply rejected"})
    expect(page.locator("#toast")).to_contain_text("Reply rejected")
    expect(reply).to_be_visible()
    page.evaluate("CSS.highlights.delete('pv-comments')")
    page.click("#pop .qt")
    expect(page.locator(".pvTextLayer span", has_text="Temperatur")).to_be_in_viewport()
    expect(reply).to_be_in_viewport()
    expect(reply).to_have_text("Unsent reply")
    expect(page.locator("#leftCol")).to_be_hidden()


def test_preview_element_boundaries_and_select_all(page):
    _open(page, "pv_boundaries", "First *printed* line." + "\n#pagebreak()\nNext line." * 10)
    page.context.grant_permissions(["clipboard-read", "clipboard-write"])
    preview = page.locator("#preview")
    preview.focus()
    page.locator(".pvTextLayer").first.evaluate("layer => getSelection().selectAllChildren(layer)")
    expect(page.locator("#pvComment")).to_be_visible()
    # A press on the scrollbar should not restart the selection or hide the toolbar.
    preview.dispatch_event("pointerdown", {"isPrimary": True, "pointerType": "mouse"})
    expect(page.locator("#pvComment")).to_be_visible()
    preview.dispatch_event("pointerup", {"isPrimary": True, "pointerType": "mouse"})
    page.keyboard.press("ControlOrMeta+c")
    page.wait_for_function("async () => await navigator.clipboard.readText() === 'First printed line.'")
    preview.press("ControlOrMeta+a")
    expect(page.locator("#pvComment")).to_be_hidden()
    page.keyboard.press("ControlOrMeta+c")
    page.wait_for_function("async () => await navigator.clipboard.readText() === 'First printed line.' + '\\nNext line.'.repeat(10)")


def test_ambiguous_or_stale_preview_cannot_anchor_comments(page):
    _open(page, "pv_ambiguous", "#let echo = [Review now]\n#echo\n\nReview now\n\nLiteral passage.")
    page.context.grant_permissions(["clipboard-read", "clipboard-write"])
    _drag(page, _point(page, "Review", 0), _point(page, "now", 3))
    page.click("#pvCopy")
    page.wait_for_function("async () => await navigator.clipboard.readText() === 'Review now'")
    expect(page.locator("#pvComment")).to_be_hidden()
    _drag(page, _point(page, "Review", 2, 1), _point(page, "now", 2, 1))
    expect(page.locator("#pvComment")).to_be_visible()
    expect(page.locator("#pos")).to_have_text("Line 4, column 10")
    page.click("#pvComment")
    expect(page.locator("#pop .nwQt")).to_contain_text("view no")
    page.keyboard.press("Escape")
    _drag(page, _point(page, "Literal", 0), _point(page, "passage", 7))
    expect(page.locator("#pvComment")).to_be_visible()
    put_source(page, "Literal passage.\n\nLiteral passage.\n#unknown-call()")
    expect(page.locator("#eBadge")).to_be_visible()
    _drag(page, _point(page, "Literal", 0), _point(page, "passage", 7))
    expect(page.locator("#pvComment")).to_be_hidden()


def test_complete_binding_and_literal_share_one_paper_comment(page):
    doc = _open(page, "pv_mixed", "== Listening\n#let echo = [Echo am See]\n#echo\n\nEcho am See")
    start, end = _point(page, "Echo", 0), _point(page, "am", 2, 1)
    _drag(page, end, start)
    expect(page.locator("#pos")).to_have_text("Line 3, column 1")
    expect(page.locator("#pvComment")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator("#pvSelection")).to_be_hidden()
    _drag(page, start, end)
    expect(page.locator("#pos")).to_have_text("Line 5, column 8")
    page.click("#pvComment")
    expect(page.locator("#pop .nwQt")).to_contain_text("Echo am See Echo am")
    with page.expect_response(lambda r: r.url.endswith(f"/api/docs/{doc}/comments") and r.request.method == "POST") as posted:
        page.fill("#popNew", "Both lines")
        page.keyboard.press("Enter")
    assert posted.value.request.post_data_json["anchor_quote"] == "#echo\n\nEcho am"
    page.wait_for_function("""() => [...(CSS.highlights.get('pv-comments') || [])].map(r => r.toString()).join('|')
        === 'Echo am See|Echo am'""")
    page.mouse.click(*_point(page, "See", 1))
    expect(page.locator("#pop")).to_contain_text("Both lines")


def test_inactive_chapter_keeps_the_edited_comment_occurrence(page):
    doc = _open(page, "pv_moved_mark", 'Report\n\n#include "chapter.typ"', "Blue and Blue")
    _drag(page, _point(page, "Blue", 0), _point(page, "Blue", 4))
    page.click("#pvComment")
    page.fill("#popNew", "First colour")
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith(f"/api/docs/{doc}/comments")):
        page.keyboard.press("Enter")
    expect(page.locator("#cm .cm-hl").first).to_have_text("Blue")
    page.click("#cm .cm-content")
    page.keyboard.press("ControlOrMeta+Home")
    for _ in range(4):
        page.keyboard.press("Shift+ArrowRight")
    page.keyboard.insert_text("Green")
    expect(page.locator("#cm .cm-hl").first).to_have_text("Green")
    page.locator("#tabs button.tab", has_text="Selection.typ").click()
    expect(page.locator("#title")).to_have_text("Selection")
    still(page, n=1)
    marked = """() => [...(CSS.highlights.get('pv-comments') || [])].map(r => r.toString()).join('') === 'Green'"""
    page.wait_for_function(marked)

    # Leave again before the module's comments arrive. Require a fresh PDF
    # highlight, not the previous paint lingering until the next frame.
    pending = []
    url = f"**/api/docs/{doc}/comments?path=chapter.typ"
    page.route(url, lambda route: pending.append(route))
    with page.expect_request(url):
        page.locator("#tabs button.tab", has_text="chapter.typ").click()
    expect(page.locator("#title")).to_have_text("chapter.typ")
    page.evaluate("CSS.highlights.delete('pv-comments')")
    page.locator("#tabs button.tab", has_text="Selection.typ").click()
    expect(page.locator("#title")).to_have_text("Selection")
    for route in pending:
        route.continue_()
    page.unroute(url)
    still(page, n=1)
    page.wait_for_function(marked)
    page.mouse.click(*_point(page, "Green", 2))
    expect(page.locator("#title")).to_have_text("chapter.typ")
    expect(page.locator("#pop")).to_contain_text("First colour")
    expect(page.locator("#pos")).to_have_text("Line 1, column 6")


def test_preview_word_and_backwards_selection_in_read_view(page):
    _open(page, "pv_read", "First passage.\n\nAnother example.")
    page.click("#vRead")
    page.evaluate("window.previewZoom.set(160)")
    still(page, n=1)
    page.mouse.dblclick(*_point(page, "passage", 3))
    expect(page.locator("#pvComment")).to_be_visible()
    assert page.evaluate("getSelection().toString().trim()") == "passage"
    _drag(page, _point(page, "example", 4), _point(page, "First", 1))
    expect(page.locator("#pvComment")).to_be_visible()
    # Moving a selection handle can mutate the existing DOM Range in place.
    page.evaluate("() => { const r = getSelection().getRangeAt(0); r.setEnd(r.endContainer, 7) }")
    expect(page.locator("#pos")).to_have_text("Line 3, column 8")
    page.keyboard.press("Alt+Shift+c")
    expect(page.locator("#popNew")).to_be_visible()
    expect(page.locator("#leftCol")).to_be_hidden()
    expect(page.locator("#pop .nwQt")).to_contain_text('"irst passage. Another"')
    page.keyboard.press("Escape")
    expect(page.locator("#pop")).to_be_hidden()
    expect(page.locator("#editWrap #pop")).to_have_count(1)
    assert not page.locator("#pop").evaluate("pop => pop.style.maxHeight")


def test_tab_restore_keeps_the_current_pdf_page(page):
    page.set_viewport_size({"width": 1420, "height": 746})  # height limits page fit, not width
    _open(page, "pv_tab_restore", 'First page.\n#pagebreak()\n#include "chapter.typ"', "Chapter passage.")
    chapter = page.locator(".pvTextLayer span", has_text="Chapter")
    chapter.evaluate("el => el.scrollIntoView({block: 'center'})")
    still(page, n=2)
    y = _point(page, "Chapter", 2)[1]
    zoom = page.evaluate("previewZoom.get()")
    page.mouse.click(*_point(page, "Chapter", 2))
    expect(page.locator("#title")).to_have_text("chapter.typ")
    expect(page.locator("#pvFor")).to_have_css("height", "28px")
    still(page, n=2)
    assert page.evaluate("previewZoom.get()") < zoom
    assert abs(_point(page, "Chapter", 2)[1] - y) <= 1
    page.locator("#tabs button.tab", has_text="Selection.typ").click()
    expect(page.locator("#title")).to_have_text("Selection")
    still(page, n=2)
    assert page.evaluate("previewZoom.get()") == zoom
    assert abs(_point(page, "Chapter", 2)[1] - y) <= 1
    expect(page.locator("#pvFor")).to_be_hidden()
    page.locator("#tabs button.tab", has_text="chapter.typ").click()
    expect(page.locator("#title")).to_have_text("chapter.typ")
    expect(page.locator("#pvFor")).to_have_css("height", "28px")
    still(page, n=2)
    assert abs(_point(page, "Chapter", 2)[1] - y) <= 1
    assert page.locator("#pvFor").evaluate("""bar => {
        const r = bar.getBoundingClientRect(), col = bar.parentElement.getBoundingClientRect()
        return r.top === col.top && r.width === col.width && r.height === 28
    }""")
    page.locator("#preview").evaluate("el => el.scrollTop = el.scrollHeight")
    still(page, n=2)
    y = _point(page, "Chapter", 2)[1]
    page.set_viewport_size({"width": 1490, "height": 746})
    still(page, n=2)
    assert abs(_point(page, "Chapter", 2)[1] - y) <= 1
    page.locator("#tabs button.tab", has_text="Selection.typ").click()
    expect(page.locator("#pvFor")).to_be_hidden()
    still(page, n=2)
    assert abs(_point(page, "Chapter", 2)[1] - y) <= 1
    page.evaluate("previewZoom.set(110)")
    page.locator("#tabs button.tab", has_text="chapter.typ").click()
    expect(page.locator("#pvFor")).to_have_css("height", "28px")
    assert page.evaluate("previewZoom.get()") == 110
    page.evaluate("Present.enter()")
    expect(page.locator("body.present")).to_be_visible()
    expect(page.locator("#pvFor")).to_be_hidden()


def test_preview_include_and_sync_switch(page):
    # "today" bypasses the worker cache: an unnecessary render would lose the selection.
    _open(page, "pv_chapter", 'Main text today.\n\n#include "chapter.typ"', "Chapter selection here.")
    page.click("#syncBtn")
    _drag(page, _point(page, "Chapter", 1), _point(page, "selection", 4))
    expect(page.locator("#pvComment")).to_be_hidden()
    expect(page.locator('#tabs [aria-selected="true"]')).not_to_contain_text("chapter.typ")
    page.click("#syncBtn")
    _drag(page, _point(page, "Chapter", 0), _point(page, "selection", 4))
    expect(page.locator('#tabs [aria-selected="true"]')).to_contain_text("chapter.typ")
    still(page, n=1)
    expect(page.locator("#pvComment")).to_be_visible()
    page.click("#pvComment")
    expect(page.locator("#pop .nwQt")).to_contain_text("Chapter sele")
    page.fill("#popNew", "Unsent chapter review")
    _drag(page, _point(page, "Main", 0), _point(page, "text", 3))
    expect(page.locator("#pvComment")).to_be_hidden()
    expect(page.locator('#tabs [aria-selected="true"]')).to_contain_text("chapter.typ")
    expect(page.locator("#popNew")).to_have_text("Unsent chapter review")
    expect(page.locator("#pop .nwQt")).to_contain_text("Chapter sele")


@pytest.mark.parametrize("gesture", ["click", "drag"])
def test_pending_preview_switch_cannot_replace_a_new_draft(page, gesture):
    page.route_web_socket("**/ws/file/**", lambda ws: ws.close(code=4403))
    _open(page, f"pv_late_{gesture}", 'Main text.\n\n#include "chapter.typ"', "Chapter selection here.")
    pending = []
    page.route("**/files/chapter.typ", lambda route: pending.append(route), times=1)
    clicks = page.evaluate("window.__pvClicks || 0")
    with page.expect_request("**/files/chapter.typ"):
        if gesture == "click":
            page.mouse.click(*_point(page, "Chapter", 3))
        else:
            _drag(page, _point(page, "Chapter", 0), _point(page, "selection", 4))
    if gesture == "drag":
        page.keyboard.press("Escape")
        expect(page.locator("#pvComment")).to_be_hidden()
    page.click("#cNew")
    page.fill("#popNew", "New draft on main")
    with page.expect_response("**/files/chapter.typ") as late:
        pending[0].continue_()
    assert late.value.text() == "Chapter selection here."
    if gesture == "click":
        page.wait_for_function("n => window.__pvClicks > n", arg=clicks)
    still(page, n=1)
    expect(page.locator('#tabs [aria-selected="true"]')).not_to_contain_text("chapter.typ")
    expect(page.locator("#cm .cm-content")).to_contain_text("Main text.")
    expect(page.locator("#popNew")).to_be_visible()
    expect(page.locator("#popNew")).to_have_text("New draft on main")


def test_preview_touch_scroll_does_not_cancel_manual_tab_switch(page):
    page.route_web_socket("**/ws/file/**", lambda ws: ws.close(code=4403))
    _open(page, "pv_manual_tab", 'Main text.\n\n#include "chapter.typ"', "Chapter text.")
    page.locator(':is(#own, #wsFiles) .doc .t').filter(has_text="chapter.typ").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("Chapter text.")
    page.locator("#tabs button.tab").first.click()
    expect(page.locator("#cm .cm-content")).to_contain_text("Main text.")
    still(page, n=1)
    pending = []
    page.route("**/files/chapter.typ", lambda route: pending.append(route), times=1)
    with page.expect_request("**/files/chapter.typ"):
        page.locator("#tabs button.tab", has_text="chapter.typ").click()
    canvas = page.locator(".pvPage canvas").first
    point = {"pointerId": 2, "pointerType": "touch", "isPrimary": True}
    canvas.dispatch_event("pointerdown", point)
    canvas.dispatch_event("pointercancel", point)
    pending[0].continue_()
    expect(page.locator('#tabs [aria-selected="true"]')).to_contain_text("chapter.typ")
    expect(page.locator("#cm .cm-content")).to_contain_text("Chapter text.")


@pytest.mark.parametrize("selection", ["direct", "copy", "drag"])
def test_cancelled_preview_click_cannot_jump_to_heading(page, selection):
    page.route_web_socket("**/ws/file/**", lambda ws: ws.close(code=4403))
    copy_only = selection != "direct"
    main = '#let echo = [Main text.]\n#echo\n\nMain text.' if copy_only else "Main text."
    _open(page, f"pv_heading_{selection}", f'= Section\n\n{main}\n\n#include "chapter.typ"', "Chapter selection here.")
    pending = []
    page.route("**/files/chapter.typ", lambda route: pending.append(route), times=1)
    clicks = page.evaluate("window.__pvClicks || 0")

    def finish_click():
        pending[0].continue_()
        page.wait_for_function("n => window.__pvClicks > n", arg=clicks)

    with page.expect_request("**/files/chapter.typ"):
        page.mouse.click(*_point(page, "Chapter", 3))
    page.mouse.move(*_point(page, "Main", 0))
    page.mouse.down()
    page.mouse.move(*_point(page, "Main", 4), steps=10)
    if selection == "drag":
        finish_click()
    page.mouse.up()
    page.wait_for_function("!getSelection().isCollapsed")
    expect(page.locator("#pvComment")).to_be_visible(visible=not copy_only)
    if selection != "drag":
        finish_click()
    expect(page.locator('#tabs [aria-selected="true"]')).not_to_contain_text("chapter.typ")
    if copy_only:
        assert page.evaluate("getSelection().toString()") == "Main"
        return
    expect(page.locator("#pos")).to_have_text("Line 3, column 5")
    page.click("#pvComment")
    expect(page.locator("#pop .nwQt")).to_contain_text('"Main"')


def test_preview_across_pages_virtualization_and_recompile(page):
    content = "#set page(width: 320pt, height: 160pt, margin: 30pt)\n"
    content += "\n#pagebreak()\n".join(f"Section number {i}." for i in range(1, 31))
    _open(page, "pv_pages", content)
    expect(page.locator(".pvPage")).to_have_count(30)
    assert page.locator(".pvTextLayer").count() < 15
    _drag(page, _point(page, "Section number 1.", 8), _point(page, "Section number 2.", 7))
    expect(page.locator("#pvComment")).to_be_visible()
    page.context.grant_permissions(["clipboard-read", "clipboard-write"])
    page.keyboard.press("ControlOrMeta+c")
    page.wait_for_function("async () => await navigator.clipboard.readText() === 'number 1.\\nSection'")
    page.keyboard.press("Escape")
    expect(page.locator("#pvComment")).to_be_hidden()
    page.locator("#preview").evaluate("el => el.scrollTop = el.scrollHeight")
    expect(page.locator(".pvTextLayer span", has_text="Section number 30.")).to_be_visible()
    expect(page.locator('.pvPage[data-page="1"] .pvTextLayer')).to_have_count(0)
    put_source(page, "#lorem(20)")
    expect(page.locator(".pvPage")).to_have_count(1)
    still(page, n=1)
    run = page.locator(".pvTextLayer span").first
    page.mouse.dblclick(*_point(page, run.text_content()[:4], 2))
    page.wait_for_function("!getSelection().isCollapsed")
    expect(page.locator("#pvComment")).to_be_hidden()


def test_preview_margin_drag_triple_click_and_evicted_selections(page):
    src = "#set page(width: 420pt, height: 560pt, margin: 50pt)\n"
    src += "\n#pagebreak()\n".join(f"Section {i}. An example." for i in range(1, 32))
    _open(page, "pv_margin", src)
    x, y = _point(page, "Section 1.", 0)
    right, _ = _point(page, "example.", 8)
    _drag(page, (x - 22, y), (right + 30, y))
    assert page.evaluate("getSelection().toString()") == "Section 1. An example."
    expect(page.locator("#pvComment")).to_be_visible()
    page.keyboard.press("Escape")
    page.mouse.click(*_point(page, "Section 1.", 4), click_count=3)
    expect(page.locator("#pvComment")).to_be_visible()
    assert page.evaluate("getSelection().toString()") == "Section 1. An example."
    for number in (10, 20, 30):
        slot = page.locator(f'.pvPage[data-page="{number}"]')
        slot.evaluate("s=>s.scrollIntoView({block:'center'})")
        expect(slot.locator(".pvTextLayer span").first).to_be_visible()
        key = f"Section {number}."
        _drag(page, _point(page, key, 0), _point(page, key, 7))
        expect(page.locator("#pvComment")).to_be_visible()
        expect(page.locator(".pvPage:not([data-done]) .pvTextLayer")).to_have_count(0)


def test_preview_zoom_and_scroll_during_margin_drag(page):
    _open(page, "pv_drag_scroll", "#set page(width: 400pt, height: 1100pt, margin: 65pt)\n"
          "Starting line.\n#v(80pt)\nMiddle line.\n#v(80pt)\nFinal line.")
    page.evaluate("window.previewZoom.set(100)")
    still(page, n=1)
    _drag(page, _point(page, "Starting", 0), _point(page, "Starting", 8))
    expect(page.locator("#pvComment")).to_be_visible()
    page.evaluate("window.previewZoom.set(150)")
    page.wait_for_function("""() => {
        const rect = getSelection().getRangeAt(0).getBoundingClientRect()
        const bar = document.querySelector('#pvSelection').getBoundingClientRect()
        return Math.abs(rect.left + rect.right - bar.left - bar.right) < 4 &&
            Math.min(Math.abs(rect.top - bar.bottom - 6), Math.abs(bar.top - rect.bottom - 6)) < 2
    }""")
    page.keyboard.press("Escape")
    x, y = _point(page, "Starting", 0)
    _, middle = _point(page, "Middle", 0)
    page.mouse.move(x - 24, y)
    page.mouse.down()
    page.locator("#preview").evaluate("(el, delta) => el.scrollTop += delta", middle - y)
    page.mouse.move(*_point(page, "Final", 5), steps=8)
    expect(page.locator("#pos")).to_have_text("Line 6, column 6")
    page.mouse.up()
    expect(page.locator("#pvComment")).to_be_visible()
    page.click("#pvComment")
    expect(page.locator("#pop .nwQt")).to_contain_text("Starting line. Middle line. Final")


def test_preview_margin_drag_with_stationary_pointer_and_wheel(page):
    _open(page, "pv_wheel", "#set page(width: 400pt, height: 1100pt, margin: 65pt)\n"
          "First line.\n#v(80pt)\nMiddle line.\n#v(80pt)\nLast line.")
    page.evaluate("window.previewZoom.set(100)")
    still(page, n=1)
    x, y = _point(page, "First", 0)
    _, last = _point(page, "Last", 0)
    page.mouse.move(x - 24, y)
    page.mouse.down()
    page.mouse.wheel(0, round(last - y))
    page.wait_for_function("delta => document.querySelector('#preview').scrollTop >= delta - 1", arg=last - y)
    page.mouse.up()
    assert page.evaluate("getSelection().toString()") == "First line.Middle line."
    # The left margin of Last ends the selection just before that line, above the viewport.
    page.locator("#preview").evaluate("el => el.scrollTop = 0")
    expect(page.locator("#pvComment")).to_be_visible()
    page.click("#pvComment")
    expect(page.locator("#pop .nwQt")).to_contain_text("First line. Middle line.")


def test_preview_touch_long_press(browser, base_url):
    with browser.new_context(base_url=base_url, locale="en-US", is_mobile=True, has_touch=True,
                             viewport={"width": 390, "height": 844}) as context:
        page = context.new_page()
        register_api(page, "pv_phone")
        page.request.post("/api/docs/create", data={"title": "Review", "content": "#set text(size: 24pt)\nTouch selection here."})
        page.goto("/")
        page.locator(".wDocTile", has_text="Review").tap()
        page.tap("#vRead")
        expect(page.locator(".pvTextLayer span").first).to_be_visible(timeout=60_000)
        still(page, n=1)
        x, y = _point(page, "selection", 4)
        cdp = context.new_cdp_session(page)
        clicks = page.evaluate("window.__pvClicks || 0")
        for attempt in range(2):
            cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
            page.wait_for_function("!getSelection().isCollapsed", timeout=3000)
            cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
            expect(page.locator("#pvComment")).to_be_in_viewport()
            expect(page.locator("#pvCopy")).to_be_in_viewport()
            assert page.locator("#pvComment").bounding_box()["y"] > y
            if not attempt:
                page.touchscreen.tap(page.locator(".pvPage").first.bounding_box()["x"] + 15, y)
                expect(page.locator("#pvComment")).to_be_hidden()
                assert page.evaluate("getSelection().isCollapsed")
                assert page.evaluate("window.__pvClicks || 0") == clicks
        page.tap("#pvComment")
        expect(page.locator("#popNew")).to_be_in_viewport()
        expect(page.locator("#pop .nwQt")).to_contain_text("selection")


def test_preview_touch_hold_outside_text_does_not_jump(page):
    _open(page, "pv_hold", "One paragraph.\n\nAnother paragraph.")
    page.clock.install()
    canvas = page.locator(".pvPage canvas").first
    rect = canvas.bounding_box()
    point = {"pointerId": 2, "pointerType": "touch", "isPrimary": True,
             "clientX": rect["x"] + 14, "clientY": _point(page, "Another", 2)[1]}
    clicks = page.evaluate("window.__pvClicks || 0")
    canvas.dispatch_event("pointerdown", point)
    page.clock.fast_forward(650)
    canvas.dispatch_event("pointerup", point)
    canvas.dispatch_event("click", point)
    page.clock.fast_forward(450)
    assert page.evaluate("window.__pvClicks || 0") == clicks
    canvas.dispatch_event("pointerdown", point)
    canvas.dispatch_event("pointerup", point)
    page.clock.fast_forward(100)
    page.wait_for_function("n => window.__pvClicks === n + 1", arg=clicks)
