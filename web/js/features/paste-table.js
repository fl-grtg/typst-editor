// Cells copied from a spreadsheet become a Typst table. Anything that might be code or prose pastes as before.
const PASTE_CELLS = 10000 // beyond this the preview needs many seconds for each compile
const SHEET_HTML = /urn:schemas-microsoft-com:office:excel|Excel\.Sheet|google-sheets-html-origin|data-sheets-root|name="?generator"? content="LibreOffice/i
const isSheet = data => { const html = data.getData('text/html'); return SHEET_HTML.test(html) && /<table\b/i.test(html) && !!data.getData('text/plain') }

function typstCellText(text) { // escaped so that Typst shows exactly these characters
  return text.split('\n').map(line => line
    .replace(/[\\#$*_`@<[\]~"']|^\/|\/(?=[/*]|$)|\.(?=\.\.)|-(?=[-?\p{N}])/gu, '\\$&') // also URLs, comments (with the * around a bold cell), dashes, ellipsis
    .replace(/^(?=(=+|[-+])(\s|$))/, '\\').replace(/^(\d+)(?=\.(\s|$))/, '$1\\')).join(' \\ ') // headings and list markers
}
const pasteClean = text => text.replace(/\r\n?|[\v\f\u0085\u2028\u2029]/g, '\n').replace(/[\0-\x08\x0e-\x1f\x7f]/g, '')
  .split('\n').map(line => line.replace(/[ \t\u00a0]{2,}|\t/g, ' ').trim()).join('\n').trim()
function pasteNumber(text) { return /^[-+−]?[€$£¥]?\s?((0|[1-9]\d{0,2}([.,\x27\u2019 \u00a0\u202f]\d{3})+|[1-9]\d*)([.,]\d+)?)\s?[%€$£¥]?$/.test(text) }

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
  return rows
}
function pasteGrid(rows) { // [row][column] -> cell; a merged cell fills all of its places
  const grid = rows.map(() => [])
  let places = 0
  rows.forEach((row, r) => {
    let c = 0
    for (const cell of row) {
      while (grid[r][c]) c++
      const bottom = Math.min(rows.length, r + (cell.rowspan || 1)), right = c + (cell.colspan || 1)
      places += (bottom - r) * (right - c)
      if (places > PASTE_CELLS) return
      for (let x = c; x < right && !grid[r][x]; x++) for (let y = r; y < bottom; y++) grid[y][x] = cell
      c = right
    }
  })
  if (places > PASTE_CELLS) return 'large'
  const height = grid.findLastIndex(row => row.some(cell => cell.text)) + 1
  const width = Math.max(0, ...grid.map(row => row.findLastIndex(cell => cell?.text) + 1))
  return grid.slice(0, height).map(row => Array.from({ length: width }, (_, c) => row[c] || { text: '' }))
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
  let head = grid.length > 1 && (first.every(cell => cell.bold || !cell.text) && first.some(cell => cell.text) || first.every((cell, c) => !pasteNumber(cell.text) && (cell.text || !c))) ? 1 : 0
  for (let r = 0; r < head; r++) first.forEach((_, c) => { if (starts(r, c)) head = Math.max(head, r + span(r, c)[1]) }) // a header cannot end inside a merged cell
  if (head >= grid.length) head = 0
  const align = first.map((_, c) => {
    const cells = grid.slice(head).filter(row => row[c] !== row[c - 1] && row[c] !== row[c + 1]).map(row => row[c].text).filter(Boolean)
    return cells.length && cells.every(pasteNumber) ? 'right' : 'auto'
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

function htmlCellText(cell) {
  let out = ''
  const walk = node => {
    if (node.nodeType === 3) out += node.data.replace(/[ \t\r\n]+/g, ' ')
    else if (node.nodeName === 'BR') out += '\n'
    else if (node.nodeType === 1 && node.nodeName !== 'STYLE') {
      const block = /^(P|DIV|TR)$/.test(node.nodeName)
      if (block && out.trim() && !/\n\s*$/.test(out)) out += '\n'
      node.childNodes.forEach(walk)
    }
  }
  cell.childNodes.forEach(walk)
  return pasteClean(out)
}
function htmlTable(html) { // rows of cells, 'large', or null when this is not plainly one table of data
  if (!/<table\b/i.test(html)) return null
  const sheet = SHEET_HTML.test(html)
  if ((html.match(/<t[dh]\b/gi) || []).length > PASTE_CELLS) return sheet ? 'large' : null
  const { body, head } = new DOMParser().parseFromString(html, 'text/html')
  const table = body.querySelector('table'), css = [...head.querySelectorAll('style')].map(s => s.textContent).join('\n')
  if (!sheet && (table.querySelector('table, caption, img, svg, input, button, select, textarea, pre, code, ul, ol, h1, h2, h3, h4') || /monospace|white-space(-collapse)?:\s*(pre|break-spaces)/i.test(html))) return null // page layout or a code listing
  const bold = new Set([...css.matchAll(/\.([\w-]+)\s*\{[^}]*font-weight:\s*(?:bold|[6-9]00)/g)].map(m => m[1])) // Excel styles cells through classes
  const rows = [...table.rows].filter(tr => tr.style.display !== 'none').map(tr => [...tr.cells].filter(td => td.style.display !== 'none').flatMap(td => {
    const text = htmlCellText(td), texts = [...td.querySelectorAll('*')].filter(n => [...n.childNodes].some(c => c.nodeType === 3 && c.data.trim()))
    const cell = { text, rowspan: td.rowSpan || 1, colspan: td.colSpan, bold: td.nodeName === 'TH' || /^(bold|[6-9]00)$/.test(td.style.fontWeight) || [...td.classList].some(c => bold.has(c)) ||
      !!texts.length && ![...td.childNodes].some(c => c.nodeType === 3 && c.data.trim()) && texts.every(n => n.closest('b, strong')) }
    if (!/mso-ignore:\s*colspan/i.test(td.getAttribute('style') || '')) return cell
    return [{ ...cell, colspan: 1 }, ...Array.from({ length: td.colSpan - 1 }, () => ({ text: '' }))] // text running over empty neighbours, not a merged cell
  }))
  table.remove()
  body.querySelectorAll('style, script').forEach(n => n.remove())
  if (body.textContent.trim() || body.querySelector('table, img')) return null
  return rows
}
function clipboardTable(data) { // the grid to insert, 'large', or null for a normal paste
  const html = data.getData('text/html'), text = data.getData('text/plain')
  const rows = html ? htmlTable(html) : tsvTable(text)
  if (!rows || rows === 'large') return rows
  const grid = pasteGrid(rows)
  if (grid === 'large') return grid
  if (!grid.length || grid[0].length < 2) return null
  if (html && !SHEET_HTML.test(html) && (grid.length < 2 || grid[0].some((_, c) => grid.every(row => !row[c].text)))) return null
  return grid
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
    if (!/#((let|show)\b[^[\]{}\n]*(=>?|:|\bcontext)|context)[ \t]*$/.test(before)) return '#'
    return /^[ \t]*(\n|$)/.test(after) ? '' : null // the missing value of a rule
  }
  const block = node.name === 'CodeBlock'
  return (/([({,:=]|=>)\s*$/.test(before) || block && /[\n;][ \t]*$/.test(before)) && (block ? /^[ \t]*(\n|\}|;|$)/ : /^\s*[,)]/).test(after) ? '' : null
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
  if (!inserts) return
  e.preventDefault(); e.stopPropagation()
  // Two steps in the history: the first undo leaves the plain text.
  cm.dispatch(state.replaceSelection(text), { userEvent: 'input.paste' })
  const length = state.toText(text).length
  cm.dispatch({ changes: cm.state.selection.ranges.map((r, i) => ({ from: r.head - length, to: r.head, insert: inserts[i] })), userEvent: 'input.paste', scrollIntoView: true })
}, true)
