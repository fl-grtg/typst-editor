"""Cells pasted from a spreadsheet become a Typst table; everything else, and Ctrl+Shift+V, pastes as text."""
import re

from playwright.sync_api import expect

from e2e.helpers import create_doc, put_source, register, wait_doc_sync, wait_until

EXCEL = """<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
<head><meta name=ProgId content=Excel.Sheet><style><!--td {font-weight:400;} .xl65 {font-weight:700;} --></style></head>
<body><table border=0 cellpadding=0><!--StartFragment--><col width=64 span=3>
<tr><td class=xl65>Item</td><td class=xl65>Price</td><td class=xl65>Note
  #1</td></tr>
<tr><td>= $x$ *b* _i_ `r` @me &lt;l&gt; [c] \\ ~</td><td align=right>-1,234.50</td><td>https://a.b/c_d // /* -- ...</td></tr>
<tr><td>1. one<br>\n    - two</td><td align=right>7</td><td>&nbsp;</td></tr>
<tr><td colspan=2 rowspan=2>both</td><td>&quot;q&quot; 'a'</td></tr><tr><td>/ T: x</td></tr>
<tr><td colspan=2 style='mso-ignore:colspan'>runs over</td><td>end</td></tr>
<![if supportMisalignedColumns]><tr height=0 style='display:none'><td width=64></td><td></td><td></td></tr><![endif]>
<!--EndFragment--></table></body></html>"""
EXCEL_TEXT = "Item\tPrice\tNote #1\r\nplain\t-1,234.50\turl\r\n"
TABLE = """#table(
  columns: 3,
  align: (auto, right, auto),
  table.header([*Item*], [*Price*], [*Note \\#1*]),
  [\\= \\$x\\$ \\*b\\* \\_i\\_ \\`r\\` \\@me \\<l> \\[c\\] \\\\ \\~], [\\-1,234.50], [https:\\//a.b/c\\_d \\// \\/\\* \\-- \\...],
  [1\\. one \\ \\- two], [7], [],
  table.cell(colspan: 2, rowspan: 2)[both], [\\"q\\" \\'a\\'],
  [\\/ T: x],
  [runs over], [], [end],
)"""


def _text(page):
    return "\n".join(page.locator("#cm .cm-line").all_text_contents())


def _shows(page, text):
    wait_until(page, lambda: _text(page) == text, f"{text!r}, got {_text(page)!r}")


def _paste(page, html, text, image=False):
    page.locator("#cm .cm-content").evaluate("""(node, [html, text, image]) => {
        const clipboardData = new DataTransfer()
        if (html) clipboardData.setData('text/html', html)
        clipboardData.setData('text/plain', text)
        if (image) clipboardData.items.add(new File(['x'], 'image.png', { type: 'image/png' }))
        node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    }""", [html, text, image])


def test_excel_cells_paste_as_a_table_that_compiles(page):
    register(page, "paste_excel")
    create_doc(page, "Sheet")
    put_source(page, "Intro")
    page.evaluate("""([html, text]) => { // the clipboard as Excel fills it: navigator.clipboard would clean up the HTML
        const copy = e => { e.clipboardData.setData('text/html', html); e.clipboardData.setData('text/plain', text); e.preventDefault(); e.stopImmediatePropagation() }
        addEventListener('copy', copy, { capture: true, once: true })
        if (!document.execCommand('copy')) throw Error('copy failed')
    }""", [EXCEL, EXCEL_TEXT])
    page.locator("#cm .cm-content").click()
    page.keyboard.press("ControlOrMeta+End")
    page.keyboard.press("ControlOrMeta+V")
    _shows(page, "Intro\n" + TABLE)
    for shown in ("= $x$ *b* _i_ `r` @me <l> [c] \\ ~", "-1,234.50", "https://a.b/c_d // /* -- ...", "- two", "\"q\" 'a'", "/ T: x"):  # compiled, letter by letter
        page.wait_for_function("want => window.__pvText().replace(/\\s/g, '').includes(want)", arg=shown.replace(" ", ""))
    page.keyboard.press("ControlOrMeta+Z")  # first the plain text, then nothing
    _shows(page, "Intro" + EXCEL_TEXT.replace("\r\n", "\n"))
    page.keyboard.press("ControlOrMeta+Z")
    _shows(page, "Intro")
    page.keyboard.press("ControlOrMeta+Shift+V")
    _shows(page, "Intro" + EXCEL_TEXT.replace("\r\n", "\n"))


SHEETS = '<meta charset="utf-8"><google-sheets-html-origin><style>td {border: 1px}</style><table data-sheets-root="1"><tbody>%s</tbody></table>'
CALC = '<html><head><meta name="generator" content="LibreOffice 25.2 (Linux)"/></head><body><table cellspacing="0" border="0">%s</table></body></html>'
WEB = '<html><body><!--StartFragment--><table>%s</table><!--EndFragment--></body></html>'
ROWS = "<tr><td><b>A</b></td><td><b>B</b></td></tr><tr><td>x</td><td>1</td></tr>"
LINES = "#table(\n  columns: 2,\n  align: (auto, right),\n  table.header([*A*], [*B*]),\n  [x], [1],\n)"
RESULT = re.sub(r"\n\s*", " ", LINES).replace(" )", ")")
PAIR = "#table( columns: 2, align: (auto, right), [x], [1],)"
CASES = [
    (SHEETS % '<tr><td style="font-weight:bold;">A</td><td style="font-weight:bold;">B</td></tr><tr><td>x</td><td>1</td></tr><tr><td></td><td></td></tr>', RESULT),
    (CALC % '<tr><td><b>A</b></td><td><b><font color="#000">B</font></b></td></tr><tr><td>x</td><td align="right" sdval="1">1</td></tr>', RESULT),
    (SHEETS % "<tr><td>x</td><td>1</td></tr>", PAIR),
    (SHEETS % ("<tr><td></td></tr>" + "<tr><td>x</td><td>1</td>" + "<td></td>" * 24 + "</tr>" + ("<tr>" + "<td></td>" * 26 + "</tr>") * 999), PAIR),  # a whole sheet with one filled row
    (SHEETS % "<tr><td>x</td></tr><tr><td>y</td></tr>", None),  # one column stays lines of text
    (SHEETS % ROWS + "<p>and prose</p>", None),
    ('<google-sheets-html-origin><!-- <table data-sheets-root="1"> -->', None),
    (WEB % ROWS, None),
    (CALC % "<tr><td><p>A</p></td><td><p>B</p></td></tr>", None),  # Writer
    (EXCEL.replace("<html ", '<html xmlns:w="urn:schemas-microsoft-com:office:word" '), None),  # Outlook
    ('<div style="font-family: monospace; white-space: pre;"><div>a&#9;b</div><div>c&#9;d</div></div>', None),  # VS Code
]


def test_only_data_tables_are_converted_and_pictures_of_cells_never_win(page):
    register(page, "paste_kinds")
    create_doc(page, "Kinds")
    wait_doc_sync(page)
    uploads = []
    page.on("request", lambda r: r.method == "PUT" and uploads.append(r.url))
    for html, table in CASES:
        put_source(page, " ")
        page.keyboard.press("ControlOrMeta+A")
        _paste(page, html, "a\tb\nc\td", image=table is not None)
        assert re.sub(r"\n\s*", " ", _text(page)).replace(" )", ")") == (table or "a\tb c\td"), html
    put_source(page, "$ x $")
    page.keyboard.press("ControlOrMeta+ArrowLeft")
    page.keyboard.press("ArrowLeft")
    _paste(page, CASES[0][0], "a\tb", image=True)  # no table fits into a formula, but the picture stays out as well
    assert "#table" not in _text(page) and "a\tb" in _text(page)
    put_source(page, " ")
    _paste(page, SHEETS % ("<tr><td>x</td><td>1</td></tr>" * 5001), "many")
    expect(page.locator("#toast")).to_contain_text("Too many cells")
    assert "many" in _text(page) and not uploads


def test_pasted_table_reaches_co_editors_and_suggestions(page, browser, base_url):
    register(page, "paste_owner")
    doc = page.request.post("/api/docs/create", data={"title": "Shared", "content": "Text"}).json()["id"]
    other = browser.new_context(base_url=base_url, locale="en-US")
    peer = other.new_page()
    try:
        register(peer, "paste_guest")
        assert page.request.post(f"/api/docs/{doc}/share", data={"username": "paste_guest", "role": "reviewer"}).ok
        page.reload()
        page.locator("#nav .fhd.project b", has_text="Shared").first.click()
        peer.reload()
        peer.locator("#shared :is(.fhd.project b, .doc .t)").filter(has_text="Shared").first.click()
        for side in (page, peer):
            expect(side.locator("#cm .cm-content")).to_have_text("Text")
            wait_doc_sync(side)
        _paste(peer, CASES[0][0], "A\tB\nx\t1")  # a reviewer reads only
        expect(peer.locator("#cm .cm-content")).to_have_text("Text")

        peer.locator("#suggestionToggle").click()
        peer.wait_for_function("!!window.suggestionDraft")
        peer.locator("#cm .cm-content").click()
        peer.keyboard.press("ControlOrMeta+A")
        _paste(peer, CASES[0][0], "A\tB\nx\t1")
        peer.keyboard.press("ControlOrMeta+S")
        peer.wait_for_function("!window.suggestionDraft")
        comments = page.request.get(f"/api/docs/{doc}/comments").json()["comments"]
        assert [c["replacement"] for c in comments] == [LINES]
        assert page.request.get(f"/api/docs/{doc}").json()["content"] == "Text"

        page.locator("#cm .cm-content").click()
        page.keyboard.press("ControlOrMeta+End")
        _paste(page, CASES[0][0], "A\tB\nx\t1")
        wait_until(page, lambda: page.request.get(f"/api/docs/{doc}").json()["content"] == "Text\n" + LINES, "the live text")
        expect(peer.locator("#cm .cm-line", has_text="[x], [1]")).to_have_count(2)  # the pending suggestion and the live table
    finally:
        other.close()
