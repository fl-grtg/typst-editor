"""Per-document scroll memory: editor + preview spots survive doc switches and reloads."""
from helpers import create_doc, full_sidebar, login, register, still, type_source
from playwright.sync_api import TimeoutError as PwTimeout
from playwright.sync_api import expect

PREVIEW_TIMEOUT = 60_000


def _open_doc(page, title):
    full_sidebar(page)
    row = page.locator('#nav .fhd.project b').filter(has_text=title)
    expect(row).to_be_visible()
    row.click()
    expect(page.locator('#title')).to_have_text(title)


def _follow_off(page):
    if page.locator('#followBtn').evaluate("el => el.classList.contains('on')"):
        page.click('#followBtn')


def _scroll_to(page, editor_top, preview_top):
    still(page)  # after typing the preview still jumps to the cursor once
    page.locator('#cm .cm-scroller').evaluate('(el, top) => { el.scrollTop = top }', editor_top)
    page.locator('#preview').evaluate('(el, top) => { el.scrollTop = top }', preview_top)
    # the app writes the spot to localStorage a moment after the last scroll event
    page.wait_for_function("""top => Object.values(JSON.parse(localStorage.getItem('typst_scroll') || '{}'))
        .some(s => Math.abs(s.pt - top) < 2 && s.l > 1)""", arg=preview_top)


def _wait_restored(page, editor_top, preview_top):
    """Both panes are back at the saved spot. A failure shows where they stopped instead."""
    try:
        page.wait_for_function("""([editor, preview]) =>
            Math.abs(document.querySelector('#cm .cm-scroller').scrollTop - editor) < 80 &&
            Math.abs(document.querySelector('#preview').scrollTop - preview) < 120""", arg=[editor_top, preview_top])
    except PwTimeout:
        tops = page.evaluate("['#cm .cm-scroller', '#preview'].map(s => document.querySelector(s).scrollTop)")
        raise AssertionError(f'saved spot not restored: {[editor_top, preview_top]} -> {tops}') from None


def _long_source(name, count=15):
    return '\n\n#pagebreak()\n\n'.join(
        f'= {name} {i}\n\nBody text for {name} {i}.' for i in range(1, count + 1)
    )


def test_editor_and_preview_scroll_survive_switch_and_reload(page):
    register(page, 'e2e_scroll_memory')
    create_doc(page, 'Scroll memory A')
    source = '\n\n#pagebreak()\n\n'.join(f'= Section {i}\n\nSome body text for section {i}.' for i in range(1, 31))
    type_source(page, source)
    # The initial one-page render can still be on screen while the source compiles.
    expect(page.locator('#preview .pvPage')).to_have_count(30, timeout=PREVIEW_TIMEOUT)
    _follow_off(page)

    page.locator('#cm .cm-scroller').evaluate('el => el.scrollTo(0, 1400)')
    page.locator('#preview').evaluate('el => el.scrollTo(0, 1800)')
    page.wait_for_function("""() => Object.values(JSON.parse(localStorage.getItem('typst_scroll') || '{}'))
        .some(s => s.pt > 1000 && s.l > 1)""")
    editor_before = page.locator('#cm .cm-scroller').evaluate('el => el.scrollTop')
    preview_before = page.locator('#preview').evaluate('el => el.scrollTop')
    assert editor_before > 1000 and preview_before > 1000

    create_doc(page, 'Scroll memory B')
    expect(page.locator('#title')).to_have_text('Scroll memory B')
    _open_doc(page, 'Scroll memory A')
    expect(page.locator('#preview .pvPage')).to_have_count(30, timeout=PREVIEW_TIMEOUT)
    page.wait_for_function("() => document.querySelector('#preview').scrollTop > 1000 && document.querySelector('#cm .cm-scroller').scrollTop > 1000")
    editor_after = page.locator('#cm .cm-scroller').evaluate('el => el.scrollTop')
    preview_after = page.locator('#preview').evaluate('el => el.scrollTop')
    assert abs(editor_after - editor_before) < 80, f'editor scroll lost: {editor_before} -> {editor_after}'
    assert abs(preview_after - preview_before) < 120, f'preview scroll lost: {preview_before} -> {preview_after}'

    page.reload()
    expect(page.locator('#title')).to_have_text('Scroll memory A')
    expect(page.locator('#preview .pvPage')).to_have_count(30, timeout=PREVIEW_TIMEOUT)
    page.wait_for_function("() => document.querySelector('#preview').scrollTop > 1000 && document.querySelector('#cm .cm-scroller').scrollTop > 1000")
    editor_reload = page.locator('#cm .cm-scroller').evaluate('el => el.scrollTop')
    preview_reload = page.locator('#preview').evaluate('el => el.scrollTop')
    assert abs(editor_reload - editor_before) < 80, f'editor scroll lost on reload: {editor_before} -> {editor_reload}'
    assert abs(preview_reload - preview_before) < 120, f'preview scroll lost on reload: {preview_before} -> {preview_reload}'


def test_scroll_memory_survives_another_tab(ctx):
    first = ctx.new_page()
    register(first, 'e2e_scroll_tabs')
    create_doc(first, 'Tab scroll A')
    type_source(first, _long_source('Tab A'))
    expect(first.locator('#preview .pvPage[data-done]').first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    create_doc(first, 'Tab scroll B')

    second = ctx.new_page()
    second.goto('/')
    # second loaded the scroll store before A was scrolled, so an in-memory write would erase A

    _open_doc(first, 'Tab scroll A')
    expect(first.locator('#preview .pvPage[data-done]').first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    _follow_off(first)
    _scroll_to(first, 900, 1200)
    editor_a = first.locator('#cm .cm-scroller').evaluate('el => el.scrollTop')
    preview_a = first.locator('#preview').evaluate('el => el.scrollTop')

    _open_doc(second, 'Tab scroll B')
    type_source(second, _long_source('Tab B'))
    expect(second.locator('#preview .pvPage[data-done]').first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    _follow_off(second)
    _scroll_to(second, 700, 1000)

    first.reload()
    expect(first.locator('#title')).to_have_text('Tab scroll A')
    expect(first.locator('#preview .pvPage[data-done]').first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    _wait_restored(first, editor_a, preview_a)

    second.reload()
    expect(second.locator('#title')).to_have_text('Tab scroll B')
    expect(second.locator('#preview .pvPage[data-done]').first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    _wait_restored(second, 700, 1000)


def test_search_hit_wins_over_scroll_restore(page):
    register(page, 'e2e_scroll_search')
    create_doc(page, 'Search vs scroll')
    type_source(page, _long_source('Section', count=30))
    expect(page.locator('#preview .pvPage[data-done]').first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    _follow_off(page)
    _scroll_to(page, 900, 1200)
    saved = page.locator('#cm .cm-scroller').evaluate('el => el.scrollTop')
    assert saved > 800

    page.reload()
    _open_doc(page, 'Search vs scroll')
    expect(page.locator('#preview .pvPage[data-done]').first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    _wait_restored(page, saved, 1200)

    full_sidebar(page)
    page.fill('#q', 'Section 30')  # content search is on by default
    expect(page.locator('#qCount')).not_to_have_text('')  # results painted
    hit = page.locator(':is(#own, #wsFiles) .doc').filter(has_text='Search vs scroll').first
    expect(hit).to_be_visible()
    hit.click()
    expect(page.locator('#title')).to_have_text('Search vs scroll')
    expect(page.locator('#preview .pvPage[data-done]').first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    page.wait_for_timeout(800)  # restore runs in a frame after sync

    hit_top = page.locator('#cm .cm-scroller').evaluate('el => el.scrollTop')
    assert hit_top > saved + 500, f'search hit overwritten by saved spot: {saved} -> {hit_top}'
    expect(page.locator('#cm .cm-line').filter(has_text='Section 30').first).to_be_visible()


def test_scroll_memory_is_local_to_this_device(browser, base_url):
    first = browser.new_context(base_url=base_url, locale='en-US')
    page = first.new_page()
    register(page, 'e2e_scroll_devices')
    create_doc(page, 'Device scroll')
    type_source(page, '\n\n#pagebreak()\n\n'.join(f'= Section {i}\n\nBody {i}.' for i in range(1, 21)))
    expect(page.locator('#preview .pvPage[data-done]').first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    _scroll_to(page, 900, 1200)

    second = browser.new_context(base_url=base_url, locale='en-US')
    other = second.new_page()
    login(other, 'e2e_scroll_devices')
    _open_doc(other, 'Device scroll')
    expect(other.locator('#cm .cm-content')).to_contain_text('Section 20')
    expect(other.locator('#preview .pvPage[data-done]').first).to_be_visible(timeout=PREVIEW_TIMEOUT)
    other.wait_for_timeout(600)  # nothing may scroll the fresh device to the first one's spot
    assert other.locator('#cm .cm-scroller').evaluate('el => el.scrollTop') < 40
    assert other.locator('#preview').evaluate('el => el.scrollTop') < 40
    first.close()
    second.close()
