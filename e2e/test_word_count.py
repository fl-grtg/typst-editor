"""Word count status follows document and file tab switches.

The topbar status must not keep the previous buffer's count when another
text attachment (.bib, .typ, .csv, .json, ...), a template or a binary
attachment opens, when an empty document is opened, or when the last
document is closed.
"""
import re

from helpers import create_doc, doc_project, full_sidebar, open_private_copy, put_file, register, type_source
from playwright.sync_api import expect


def _doc_id(page, title):
    return next(d['id'] for d in page.request.get('/api/docs').json()['own'] if d['title'] == title)


def test_word_count_follows_tab_and_document_switches(page):
    register(page, 'e2e_word_count')
    create_doc(page, 'Word count doc')
    doc_id = _doc_id(page, 'Word count doc')
    type_source(page, 'one two three four five')
    expect(page.locator('#words')).to_have_text('5')

    response = put_file(page.request, doc_project(page.request, doc_id), 'sources.bib', '@book{key, title={Some bibliography words here}, year={2026}}')
    assert response.ok, response.text()
    page.locator('aside .doc.sub .t').filter(has_text='sources.bib').click()
    bib = page.locator('#tabs button.tab').filter(has_text='sources.bib')
    expect(bib).to_be_visible()
    expect(page.locator('#words')).to_have_text('')  # .bib is reference text: entries counted, words not
    expect(page.locator('#lines')).to_have_text('')  # structured bib view hides the source: no line count
    expect(page.locator('#entries')).to_have_text('1')
    expect(page.locator('#save')).not_to_contain_text('words')  # save state stays clean

    response = put_file(page.request, doc_project(page.request, doc_id), 'chapter.typ', 'alpha beta gamma')
    assert response.ok, response.text()
    page.locator('aside .doc.sub .t').filter(has_text='chapter.typ').click()
    expect(page.locator('#tabs button.tab').filter(has_text='chapter.typ')).to_be_visible()
    expect(page.locator('#words')).to_have_text('3')

    response = put_file(page.request, doc_project(page.request, doc_id), 'data.csv', 'alpha,beta,gamma\none,two,three\n')
    assert response.ok, response.text()
    page.locator('aside .doc.sub .t').filter(has_text='data.csv').click()
    expect(page.locator('#tabs button.tab').filter(has_text='data.csv')).to_be_visible()
    expect(page.locator('#words')).to_have_text('')  # tables count rows, not words
    expect(page.locator('#lines')).to_have_text('')
    expect(page.locator('#rows')).to_have_text('2')

    response = put_file(page.request, doc_project(page.request, doc_id), 'config.json', '{"words": "one two three"}')
    assert response.ok, response.text()
    page.locator('aside .doc.sub .t').filter(has_text='config.json').click()
    expect(page.locator('#tabs button.tab').filter(has_text='config.json')).to_be_visible()
    expect(page.locator('#words')).to_have_text('')  # json is code view: lines counted, words not
    expect(page.locator('#lines')).to_have_text('1')

    response = put_file(page.request, doc_project(page.request, doc_id), 'pixel.png', b'\x89PNG\r\n\x1a\n')
    assert response.ok, response.text()
    page.locator('aside .doc.sub .t').filter(has_text='pixel.png').click()
    expect(page.locator('#tabs button.tab').filter(has_text='pixel.png')).to_be_visible()
    expect(page.locator('#words')).to_have_text('')  # binary placeholder has no word count

    page.locator('#tabs button.tab').first.click()
    expect(page.locator('#words')).to_have_text('5')

    open_private_copy(page, 'Word count template.typ')
    expect(page.locator('#words')).to_have_text('5')  # template text is a normal buffer too
    full_sidebar(page)
    page.locator('#nav .fhd.project b').filter(has_text=re.compile(r'^Word count doc$')).click()
    expect(page.locator('#title')).to_have_text('Word count doc')
    expect(page.locator('#words')).to_have_text('5')

    create_doc(page, 'Empty word count doc')
    expect(page.locator('#words')).to_have_text('')  # empty document: no stale count
    type_source(page, 'alpha beta gamma delta')
    expect(page.locator('#words')).to_have_text('4')

    full_sidebar(page)
    page.locator('#nav .fhd.project b').filter(has_text=re.compile(r'^Word count doc$')).click()
    expect(page.locator('#title')).to_have_text('Word count doc')
    expect(page.locator('#words')).to_have_text('5')

    row = page.locator(':is(#own, #wsFiles) .doc').filter(has_text=re.compile(r'^Word count doc$'))  # no doc open: welcome must drop the last count
    row.hover()
    row.locator('button.mini[data-side-menu]').click()
    page.get_by_role('menuitem', name='Move to trash').click()
    expect(page.locator('#title')).to_have_text('Welcome')
    expect(page.locator('#words')).to_have_text('')
