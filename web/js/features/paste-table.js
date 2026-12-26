// Cells copied from a spreadsheet become a Typst table. Anything that might be code or prose pastes as before.
const PASTE_CELLS = 10000 // beyond this the preview needs many seconds for each compile
const PASTE_RAW = 100000 // cells to look through: a whole selected sheet is mostly empty
const SHEET_HTML = /urn:schemas-microsoft-com:office:excel|Excel\.Sheet|google-sheets-html-origin|data-sheets-root|name="?generator"? content="LibreOffice/i
const sheetHtml = html => SHEET_HTML.test(html) && /<table\b/i.test(html) &&
  !/office:word|Word\.Document/i.test(html) && !(/content="LibreOffice/i.test(html) && /<p\b/i.test(html)) // Outlook names Excel's namespace too; Writer shares Calc's generator but puts paragraphs into cells
const isSheet = data => sheetHtml(data.getData('text/html')) && !!data.getData('text/plain')

function typstCellText(text) { // escaped so that Typst shows exactly these characters
  return text.split('\n').map(line => line
    .replace(/[\\#$*_`@<[\]~"']|^\/|\/(?=[/*]|$)|\.(?=\.\.)|-(?=[-?\p{N}])/gu, '\\$&') // also URLs, comments (with the * around a bold cell), dashes, ellipsis
    .replace(/^(?=(=+|[-+])(\s|$))/, '\\').replace(/^(\d+)(?=\.(\s|$))/, '$1\\')).join(' \\ ') // headings and list markers
}
const pasteClean = text => text.replace(/\r\n?|[\v\f\u0085\u2028\u2029]/g, '\n').replace(/[\0-\x08\x0e-\x1f\x7f]/g, '')
  .split('\n').map(line => line.replace(/[ \t\u00a0]{2,}|\t/g, ' ').trim()).join('\n').trim()
const PASTE_MONEY = '(?:[€$£¥]|CHF|EUR|USD|GBP|JPY|CNY|INR|CAD|AUD|SEK|NOK|DKK|PLN|CZK|HUF|zł|Kč|kr)'
const PASTE_NUMBER = new RegExp(`^[-+−]?\\s?${PASTE_MONEY}?\\s?[-+−]?\\s?(0|[1-9]\\d{0,2}([.,'’ \u00a0\u202f]\\d{3})+|[1-9]\\d*)([.,]\\d+)?(E[-+]?\\d+)?\\s?(%|${PASTE_MONEY})?$`)
const PASTE_BLANK = new RegExp(`^((${PASTE_MONEY}\\s*)?[-−–](\\s*${PASTE_MONEY})?|#(N/A|NV|[\\p{Lu}\\d/]+[!?])|Err:\\d+)$`, 'u') // an accounting zero or an error value
function pasteNumber(text) { return PASTE_NUMBER.test(text.replace(/^([^\d(]*)\(([^()]*)\)(\D*)$/, '$1$2$3')) }

function tsvCells(text) { // Excel quotes only cells with a line break, tab or quote; a lone quote inside a cell (5" pipe) is text
  const rows = [[]], field = /"((?:[^"]|"")*)"(?=[\t\r\n]|$)|[^\t\r\n]*/y
  for (let i = 0; i <= text.length; i++) {
    field.lastIndex = i
    const m = field.exec(text)
    rows.at(-1).push({ text: pasteClean(m[1] === undefined ? m[0] : m[1].replaceAll('""', '"')) })
    i += m[0].length
    if (text[i] === '\r' && text[i + 1] === '\n') i++
    if (/[\r\n]/.test(text[i] || '')) { if (i + 1 >= text.length) break; rows.push([]) }
  }
  return rows
}
function tsvTable(text) { // plain text says nothing about its origin: only a full grid that does not look like code
  if (!text.includes('\t') || /[;{},\\][ \t]*$|^(\/\/|#\w)/m.test(text)) return null
  const rows = tsvCells(text), width = rows[0].length
  if (rows.length < 2 || width < 2 || rows.some((row, r) => row.length !== width || r && !row[0].text)) return null
  if (rows.every(([cell]) => /^([-+*•–]|\d+[.)]|\/ .*)$/.test(cell.text)) || rows.flat().some(cell => /^(=+ |# |<[^\s<>]+>$)/.test(cell.text))) return null // a list or Typst source
  return rows
}
function pasteGrid(rows) { // [row][column] -> cell; a merged cell fills all of its places, empty edges are cut off
  const placed = [], busy = [] // busy: the row at which each column is free again
  let top = Infinity, left = Infinity, bottom = 0, right = 0
  for (const [r, row] of rows.entries()) {
    let c = 0
    for (const cell of row) {
      while (busy[c] > r) c++
      const start = c, end = c + (cell.colspan || 1), below = Math.min(rows.length, r + (cell.rowspan || 1))
      if (end > 20000) return 'large' // wider than any spreadsheet
      for (; c < end && !(busy[c] > r); c++) busy[c] = below
      placed.push({ cell, r, c: start, below, end: c })
      if (cell.text) { top = Math.min(top, r); left = Math.min(left, start); bottom = Math.max(bottom, below); right = Math.max(right, c) }
    }
  }
  if (!bottom) return []
  if ((bottom - top) * (right - left) > PASTE_CELLS) return 'large'
  const grid = Array.from({ length: bottom - top }, () => Array.from({ length: right - left }, () => ({ text: '' })))
  for (const { cell, r, c, below, end } of placed)
    for (let y = Math.max(r, top); y < Math.min(below, bottom); y++) for (let x = Math.max(c, left); x < Math.min(end, right); x++) grid[y - top][x - left] = cell
  return grid
}
function typstTable(grid, unit = '  ') { // the call without its leading #
  const width = grid[0].length
  const starts = (r, c) => grid[r][c] !== grid[r - 1]?.[c] && grid[r][c] !== grid[r][c - 1]
  const span = (r, c) => {
    const cell = grid[r][c]
    let w = 1, h = 1
    while (grid[r][c + w] === cell) w++
    while (grid[r + h]?.[c] === cell) h++
    return [w, h]
  }
  const first = grid[0]
  let head = grid.length > 1 && (first.every(cell => cell.bold || !cell.text) && first.some(cell => cell.text) || first.every((cell, c) => !pasteNumber(cell.text) && !PASTE_BLANK.test(cell.text) && (cell.text || !c))) ? 1 : 0
  for (let r = 0; r < head; r++) first.forEach((_, c) => { if (starts(r, c)) head = Math.max(head, r + span(r, c)[1]) }) // a header cannot end inside a merged cell
  if (head >= grid.length) head = 0
  const align = first.map((_, c) => {
    const cells = grid.slice(head).filter(row => row[c] !== row[c - 1] && row[c] !== row[c + 1]).map(row => row[c].text).filter(Boolean)
    return cells.some(pasteNumber) && cells.every(text => pasteNumber(text) || PASTE_BLANK.test(text)) ? 'right' : 'auto'
  })
  const rows = grid.map((row, r) => row.map((cell, c) => {
    if (!starts(r, c)) return ''
    const [w, h] = span(r, c), text = typstCellText(cell.text), args = [w > 1 && `colspan: ${w}`, h > 1 && `rowspan: ${h}`].filter(Boolean).join(', ')
    return (args ? 'table.cell(' + args + ')' : '') + (cell.bold && text ? '[*' + text + '*]' : '[' + text + ']')
  }).filter(Boolean).join(', '))
  const lines = ['table(', `${unit}columns: ${width},`]
  if (align.includes('right')) lines.push(`${unit}align: (${align.join(', ')}),`)
  if (head === 1) lines.push(unit + 'table.header(' + rows[0] + '),')
  else if (head) lines.push(unit + 'table.header(', ...rows.slice(0, head).filter(Boolean).map(row => unit + unit + row + ','), unit + '),')
  return [...lines, ...rows.slice(head).filter(Boolean).map(row => unit + row + ','), ')'].join('\n')
}

function htmlCell(td) { // its text, and whether all of it is bold
  let out = '', fresh = true, bold = true
  const newline = () => { if (!fresh) out += '\n'; fresh = true }
  const walk = (node, strong) => {
    if (node.nodeType === 3) {
      out += node.data.replace(/[ \t\r\n]+/g, ' ')
      if (node.data.trim()) { fresh = false; bold &&= strong }
    } else if (node.nodeName === 'BR') { out += '\n'; fresh = true }
    else if (node.nodeType === 1 && !/^(STYLE|SCRIPT|COMMENT)$/.test(node.nodeName)) {
      const block = /^(P|DIV|TR)$/.test(node.nodeName)
      if (block) newline()
      node.childNodes.forEach(n => walk(n, strong || /^(B|STRONG)$/.test(node.nodeName)))
      if (block) newline()
    }
  }
  td.childNodes.forEach(n => walk(n, false))
  return { text: pasteClean(out), bold }
}
const boldClasses = css => new Set([...css.matchAll(/\.([\w-]+)\s*\{[^{}]*font-weight:\s*(?:bold|[6-9]00)/g)].map(m => m[1])) // Excel styles cells through classes
function htmlTable(html) { // rows of cells, 'large', or null when there is more than one table of cells
  if ((html.match(/<t[dh]\b/gi) || []).length > PASTE_RAW) return 'large'
  const { body, head } = new DOMParser().parseFromString(html, 'text/html')
  const table = body.querySelector('table')
  if (!table) return null
  const classes = boldClasses([...head.querySelectorAll('style')].map(s => s.textContent).join('\n'))
  const rows = [...table.rows].filter(tr => tr.style.display !== 'none').map(tr => [...tr.cells].filter(td => td.style.display !== 'none').flatMap(td => {
    const { text, bold } = htmlCell(td)
    const cell = { text, rowspan: td.rowSpan, colspan: td.colSpan, bold: bold || /^(bold|[6-9]00)$/.test(td.style.fontWeight) || [...td.classList].some(c => classes.has(c)) }
    if (!/mso-ignore:\s*colspan/i.test(td.getAttribute('style') || '')) return cell
    return [{ ...cell, colspan: 1 }, ...Array.from({ length: td.colSpan - 1 }, () => ({ text: '' }))] // text running over empty neighbours, not a merged cell
  }))
  table.remove()
  body.querySelectorAll('style, script').forEach(n => n.remove())
  return body.textContent.trim() || body.querySelector('table, img') ? null : rows
}
function clipboardTable(data) { // the grid to insert, 'large', or null for a normal paste
  const html = data.getData('text/html'), text = data.getData('text/plain')
  const rows = !html ? tsvTable(text) : sheetHtml(html) ? htmlTable(html) : null
  if (!rows || rows === 'large') return rows
  const grid = pasteGrid(rows)
  return grid === 'large' || grid[0]?.length > 1 ? grid : null
}

function pasteContext(state, { from, to }) { // '#' in markup, '' where code takes an expression, null where neither fits
  const scope = (pos, side) => {
    const line = state.doc.lineAt(pos), tree = CMV.syntaxTree(state)
    if (tree.length < pos) return null // long document, not parsed this far yet
    const blanks = side < 0 ? state.sliceDoc(line.from, pos).match(/[ \t]*$/)[0].length : 0
    if (tree.resolveInner(pos - blanks, side).name === 'Error') return null // unclosed string, raw text or formula
    for (let n = tree.resolveInner(pos, side); n; n = n.parent) {
      if (n.name === 'LineComment' && n.from < pos || n.name === 'Error') return null
      if (n.name === 'BlockComment' && n.to === pos && !state.sliceDoc(n.from, pos).endsWith('*/')) return null
      if (n.from >= pos || n.to <= pos) continue
      if (/^(Raw|Str|BlockComment|Shebang|Link|Label|Ref|Equation|Params|Destructuring)$/.test(n.name)) return null
      if (/^(ContentBlock|CodeBlock|Args|Array|Dict|Parenthesized)$/.test(n.name)) return n
    }
    return tree.topNode
  }
  const node = scope(from, -1), end = from === to ? node : scope(to, 1)
  if (!node || !end || node.from !== end.from || node.name !== end.name) return null
  const before = state.sliceDoc(Math.max(0, from - 1000), from), after = state.sliceDoc(to, to + 1000)
  if (/^(Typst|ContentBlock)$/.test(node.name)) {
    const rule = before.match(/#(?:(?:let|show)\b[^[\]{}\n]*(?:=>?|:|\bcontext)|context)(\s*)$/)
    if (!rule) return '#'
    return !rule[1].includes('\n') && /^[ \t]*(\n|$)/.test(after) ? '' : null // the missing value of a rule, which has to start on its line
  }
  if (node.name === 'CodeBlock')
    return (/[{;:=][ \t]*$|=>[ \t]*$/.test(before) || /\n[ \t]*$/.test(before) && !/(=>|[=:,+*/-])\s*$/.test(before)) && /^[ \t]*(\n|\}|;|$)/.test(after) ? '' : null
  return (node.name === 'Dict' ? /:\s*$/ : /([(,:=]|=>)\s*$/).test(before) && /^\s*[,)]/.test(after) ? '' : null
}
function pasteTable(state, grid) { // one insert per cursor, or null as soon as one of them cannot take a table
  const table = typstTable(grid, state.facet(indentUnit)), inserts = []
  for (const range of state.selection.ranges) {
    const mark = pasteContext(state, range)
    if (mark === null) return null
    const line = state.doc.lineAt(range.from), last = state.doc.lineAt(range.to), nl = '\n' + line.text.match(/^[ \t]*/)[0]
    const own = mark && !/^\s*([-+]\s+)?$/.test(state.sliceDoc(line.from, range.from)) // in markup a table stands on its own line
    inserts.push((own ? nl : '') + mark + table.replaceAll('\n', nl) + (mark && state.sliceDoc(range.to, last.to).trim() ? nl : ''))
  }
  return inserts
}
function pasteInserts(view, text, inserts) { // two steps in the history: the first undo leaves the plain text
  view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste' })
  const length = view.state.toText(text).length
  view.dispatch({ changes: view.state.selection.ranges.map((r, i) => ({ from: r.head - length, to: r.head, insert: inserts[i] })), userEvent: 'input.paste', scrollIntoView: true })
  view.dispatch({ selection: view.state.selection }) // a selection step ends the undo group: typing right away stays separate
}
let pastePlain = false, pasteOwn = null
cm.contentDOM.addEventListener('keydown', e => { pastePlain = e.shiftKey && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' }, true)
for (const type of ['copy', 'cut']) cm.contentDOM.addEventListener(type, () => { pasteOwn = cm.state.selection.ranges.map(r => cm.state.sliceDoc(r.from, r.to)).join('\n') }, true)
$('cm').addEventListener('paste', e => { // capture phase: before CodeMirror and the image upload
  const plain = pastePlain, data = e.clipboardData, state = cm.state
  pastePlain = false
  if (plain || !data || !cm.contentDOM.contains(e.target) || !state.facet(EditorView.editable) || state.readOnly || !/\.typ$/i.test(tplName || tabName(activeFile))) return
  const text = data.getData('text/plain')
  if (!data.getData('text/html') && text.replace(/\r\n?/g, '\n') === pasteOwn) return // source moved around in the editor stays source
  const grid = clipboardTable(data)
  if (grid === 'large') toast(t('editor.tablePasteLarge'))
  const inserts = Array.isArray(grid) && pasteTable(state, grid)
  if (!inserts && (grid === 'large' || data.files.length || !pasteSmart(text))) return
  e.preventDefault(); e.stopPropagation()
  if (inserts) pasteInserts(cm, text, inserts)
}, true)
