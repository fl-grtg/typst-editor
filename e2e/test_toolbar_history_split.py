"""Undo/redo buttons and the split limits that keep both toolbars on one row."""
from playwright.sync_api import expect

from e2e.helpers import create_doc, register, type_source


def drag_split(page, x):
    box = page.locator('#split').bounding_box()
    page.mouse.move(box['x'] + box['width'] / 2, box['y'] + 300)
    page.mouse.down()
    page.mouse.move(x, box['y'] + 300, steps=8)
    page.mouse.up()


TOOLBAR = """() => {
  const tools = document.getElementById('tools')
  const group = document.querySelector('#tools .grp')
  const items = [...tools.children].filter(node => node.getClientRects().length)
  const before = items[items.indexOf(group) - 1]
  return {
    width: document.getElementById('leftCol').getBoundingClientRect().width,
    height: tools.getBoundingClientRect().height,
    gap: group.getBoundingClientRect().left - before.getBoundingClientRect().right,
  }
}"""
PILL = """() => {
  const preview = document.getElementById('rightCol').getBoundingClientRect()
  const pill = document.getElementById('pvTools').getBoundingClientRect()
  return { width: preview.width, inside: pill.left >= preview.left && pill.right <= preview.right }
}"""


def test_toolbar_history_buttons_follow_the_undo_stack(page):
    register(page, 'toolbar_history')
    create_doc(page, 'History')
    expect(page.locator('#fontBtn .aa')).to_have_count(1)  # big A plus small capital A
    expect(page.locator('#fontBtn .aa .small')).to_have_text('A')
    expect(page.locator('#fontBtn svg')).to_have_count(0)
    expect(page.locator('#undoBtn')).to_be_disabled()
    type_source(page, 'History')
    expect(page.locator('#undoBtn')).to_be_enabled()
    expect(page.locator('#redoBtn')).to_be_disabled()

    page.locator('#undoBtn').click()
    expect(page.locator('#cm .cm-content')).not_to_contain_text('History')
    expect(page.locator('#undoBtn')).to_be_disabled()
    expect(page.locator('#redoBtn')).to_be_enabled()

    page.locator('#redoBtn').click()
    expect(page.locator('#cm .cm-content')).to_contain_text('History')
    expect(page.locator('#undoBtn')).to_be_enabled()
    expect(page.locator('#redoBtn')).to_be_disabled()


def test_split_limits_keep_toolbar_and_zoom_pill_on_one_row(page):
    register(page, 'toolbar_split')
    create_doc(page, 'Split limits')
    page.set_viewport_size({'width': 1920, 'height': 900})

    drag_split(page, 0)
    left = page.evaluate(TOOLBAR)
    assert left['width'] > 500, 'editor may shrink until its toolbar wraps'
    assert left['height'] < 60, 'editor toolbar wraps into two rows'
    assert left['gap'] >= 8, 'font-size button lost its left gap'

    drag_split(page, 1919)
    right = page.evaluate(PILL)
    assert right['width'] >= 310, 'preview may shrink until the zoom pill overflows'
    assert right['inside'], 'zoom pill hangs over the preview edge'

    page.set_viewport_size({'width': 1000, 'height': 800})
    page.wait_for_function("parseFloat(document.getElementById('leftCol').style.width) <= 60")  # resize listener re-clamps
    resized = page.evaluate(PILL)
    assert resized['width'] >= 310, 'window resize left the preview too narrow'
    assert resized['inside'], 'window resize pushed the zoom pill out of the preview'

    drag_split(page, 0)
    narrow = page.evaluate(TOOLBAR)
    assert narrow['height'] < 60, 'narrow window wraps the editor toolbar'
    assert narrow['gap'] >= 8, 'narrow window drops the font-size button gap'
