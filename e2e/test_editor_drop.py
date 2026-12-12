"""File drops preview the upload destination or the Typst line they will insert."""
import re

from playwright.sync_api import expect

from e2e.helpers import file_paths, put_file, register


def _project(page, content="First line\nSecond line"):
    api = page.request
    pid = api.post("/api/projects", data={"title": "Drops"}).json()["id"]
    assert api.post(f"/api/projects/{pid}/docs", data={"title": "Main", "content": content}).ok
    for name, data in (("pic.png", b"\x89PNG\r\n\x1a\n"), ("data.csv", "a,b\n1,2\n"), ("notes.zip", b"PK")):
        assert put_file(api, pid, name, data).ok
    page.reload()
    page.wait_for_function("window.__booted === true")
    page.locator("#nav .fhd.project b", has_text="Drops").first.click()
    expect(page.locator("#cm .cm-line").first).to_have_text(content.splitlines()[0])
    return pid


def _row(page, name):
    return page.locator(f'aside [data-package-key="file::{name}"]')


def _drag(page, source, target, at):
    box = target.bounding_box()
    source.hover()
    page.mouse.down()
    page.mouse.move(box["x"] + at[0], box["y"] + at[1], steps=8)
    page.mouse.move(box["x"] + at[0] + 1, box["y"] + at[1], steps=2)


def _text(page):
    return page.locator("#cm .cm-content").inner_text()


def _files(target, event, *names, shift=False, edge=False):
    target.evaluate("""(node, [event, names, shiftKey, edge]) => {
        const dataTransfer = new DataTransfer()
        for (const name of names) dataTransfer.items.add(new File(['test'], name, { type: 'image/png' }))
        const r = node.getBoundingClientRect()
        node.dispatchEvent(new DragEvent(event, { dataTransfer, shiftKey, clientX: r.left + 1, clientY: edge ? r.bottom - 5 : r.top + 5,
            bubbles: true, cancelable: true }))
        dataTransfer.items.clear() // a native drop stops exposing files when the handler returns
    }""", [event, names, shift, edge])


def test_image_lands_at_the_pointer_and_data_on_its_own_line(page):
    register(page, "editor_drop")
    _project(page)
    line = page.locator("#cm .cm-line").first
    _drag(page, _row(page, "pic.png"), line, (40, 8))
    chip = page.locator(".editorDrop .edChip")
    expect(chip).to_have_text('#image("pic.png", width: 80%)')  # the spot and the text it writes show while dragging
    assert page.locator("#cm .cm-content").inner_text().splitlines()[0] == "First line"  # the text itself never moves
    # The drop glow clears after 1.2 s; observe it in-page so a slow IPC round-trip cannot miss it.
    page.evaluate("""() => {
      window.__dropGlow = '';
      const obs = new MutationObserver(() => {
        const els = [...document.querySelectorAll('#cm .cm-dropGlow')];
        if (els.length) { window.__dropGlow = els.map(e => e.innerText).join(''); obs.disconnect(); }
      });
      obs.observe(document.getElementById('cm'), { childList: true, subtree: true, attributes: true });
    }""")
    page.mouse.up()
    expect(chip).to_have_count(0)
    page.wait_for_function("() => window.__dropGlow === '#image(\"pic.png\", width: 80%)'")  # and glows once it is in
    text = _text(page)
    assert '#image("pic.png", width: 80%)' in text.splitlines()[0] and text.splitlines()[0] != '#image("pic.png", width: 80%)'

    second = page.locator("#cm .cm-line").nth(1)
    _drag(page, _row(page, "data.csv"), second, (60, 2))
    expect(page.locator(".editorDrop:not(.inline) .edChip")).to_have_text('#csv("data.csv")')
    page.mouse.up()
    assert _text(page).splitlines()[1] == '#csv("data.csv")'  # a statement goes on a line of its own


def test_unfit_files_and_selections_are_refused(page):
    register(page, "editor_drop_refuse")
    _project(page)
    before = _text(page)
    line = page.locator("#cm .cm-line").first
    _drag(page, _row(page, "notes.zip"), line, (40, 8))
    expect(page.locator(".editorDrop")).to_have_count(0)
    page.mouse.up()
    _row(page, "pic.png").click(modifiers=["ControlOrMeta"])
    _row(page, "data.csv").click(modifiers=["ControlOrMeta"])
    expect(_row(page, "pic.png")).to_have_class(re.compile(r"\bsel\b"))
    _drag(page, _row(page, "pic.png"), line, (40, 8))
    expect(page.locator(".editorDrop")).to_have_count(0)  # several entries never go in at once
    page.mouse.up()
    assert _text(page) == before


def test_one_uploaded_image_lands_where_it_is_dropped(page):
    register(page, "editor_drop_upload")
    pid = _project(page)
    expect(page.locator("#wsTxt")).to_have_text("Live")
    pending = []
    page.route("**/files/shot.png", lambda route: pending.append(route), times=1)
    line = page.locator("#cm .cm-line").nth(1)
    _files(line, "dragover", "shot.png")
    expect(page.locator(".edAfter")).to_contain_text("Second")
    expect(page.locator(".edPos")).to_have_text("Line 2, column 1")
    with page.expect_request("**/files/shot.png"):
        _files(line, "drop", "shot.png")
    expect(page.locator(".edPreview")).to_have_count(0)
    # An edit above the drop moves its anchor. The upload must not follow the new cursor.
    first = page.locator("#cm .cm-line").first
    first.click()
    page.keyboard.press("Home")
    page.keyboard.insert_text("New ")
    expect(first).to_have_text("New First line")
    pending[0].continue_()
    expect(page.locator("#cm .cm-line").nth(1)).to_have_text('#image("shot.png", width: 80%)Second line')
    assert "shot.png" in file_paths(page.request, pid)


def test_batch_drop_shows_the_destination_and_keeps_every_file(page):
    register(page, "editor_drop_batch")
    pid = _project(page)
    names = ("first.png", "second.png")
    line = page.locator("#cm .cm-line").first
    before = _text(page)
    _files(line, "dragenter", *names)
    expect(page.locator(".editorDrop b")).to_have_text("Upload 2 files")
    expect(page.locator(".editorDrop .edMeta")).to_have_text("Drops")
    expect(page.locator(".edCaret")).to_have_count(0)
    _files(line, "dragleave", *names)
    expect(page.locator(".editorDrop")).to_have_count(0)
    _files(line, "dragover", *names)
    _files(line, "drop", *names)
    expect(page.locator(".editorDrop")).to_have_count(0)
    expect(_row(page, "second.png")).to_be_visible()
    assert set(names) <= set(file_paths(page.request, pid))
    assert _text(page) == before


def test_shift_switches_the_image_preview_and_insertion_to_a_line(page):
    register(page, "drop_new_line")
    _project(page)
    line = page.locator("#cm .cm-line").nth(1)
    _files(line, "dragover", "figure.png")
    expect(page.locator(".editorDrop.inline kbd")).to_have_text("Shift")
    _files(line, "dragover", "figure.png", shift=True)
    expect(page.locator(".editorDrop.shift .edPos")).to_have_text("Line 2")
    expect(page.locator(".editorDrop .edAfter")).to_be_empty()
    _files(line, "drop", "figure.png", shift=True)
    expect(line).to_have_text('#image("figure.png", width: 80%)')
    expect(page.locator("#cm .cm-line").nth(2)).to_have_text("Second line")
    page.keyboard.press("ControlOrMeta+z")
    expect(line).to_have_text("Second line")


def test_dropping_a_statement_reuses_an_indented_blank_line(page):
    register(page, "drop_blank")
    _project(page, "First\n  \nLast")
    line = page.locator("#cm .cm-line").nth(1)
    _drag(page, _row(page, "data.csv"), line, (50, 4))
    sample = page.locator(".editorDrop .edChip")
    expect(sample).to_be_visible()
    assert abs(sample.bounding_box()["y"] - line.bounding_box()["y"]) < 5
    page.mouse.up()
    expect(line).to_have_text('#csv("data.csv")')
    assert _text(page).splitlines() == ["First", '  #csv("data.csv")', "Last"]


def test_dragging_to_the_edge_scrolls_and_keeps_the_preview_visible(page):
    register(page, "drop_scroll")
    _project(page, "\n".join(f"Line {i}" for i in range(120)))
    scroller = page.locator("#cm .cm-scroller")
    expect(page.locator("#cm .cm-line").first).to_be_in_viewport()
    _files(scroller, "dragover", "long.png", edge=True)
    page.wait_for_function("document.querySelector('#cm .cm-scroller').scrollTop > 100")
    expect(page.locator(".edPreview")).to_be_in_viewport(ratio=1)
    _files(scroller, "dragleave", "long.png")
    expect(page.locator(".editorDrop")).to_have_count(0)
    assert "long.png" not in _text(page)
