const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const source = fs.readFileSync('web/js/features/paste-table.js', 'utf8')
const plain = value => JSON.parse(JSON.stringify(value))
let CMV, c
test.before(async () => {
  CMV = await import('../../vendor-cm.js')
  const node = { addEventListener() {} }
  c = vm.createContext({ CMV, indentUnit: CMV.indentUnit, cm: { contentDOM: node }, $: () => node, window: {} })
  vm.runInContext(source, c)
})
const table = text => { const rows = c.tsvTable(text); return rows && c.typstTable(c.pasteGrid(rows)) }
const paste = (text, grid = [[{ text: 'a' }, { text: 'b' }]]) => { // | marks the cursor or both ends of the selection
  const from = text.indexOf('|'), to = Math.max(from, text.lastIndexOf('|') - 1), doc = text.replaceAll('|', '')
  const state = CMV.EditorState.create({ doc, selection: { anchor: from, head: to }, extensions: CMV.typst_lezer() })
  const inserts = c.pasteTable(state, grid)
  return inserts && doc.slice(0, from) + inserts[0].replace(/table\([^]*?\n\s*\)/, 'T') + doc.slice(to)
}

test('a grid of text becomes a readable table with header and right-aligned numbers', () => {
  assert.equal(table('Item\tPrice\tShare\r\nPen\t1,234.50\t12 %\r\nInk\t-3\t\r\n'), [
    'table(', '  columns: 3,', '  align: (auto, right, right),', '  table.header([Item], [Price], [Share]),',
    '  [Pen], [1,234.50], [12 %],', '  [Ink], [\\-3], [],', ')'].join('\n'))
  assert.ok(!table('1\t2\n3\t4').includes('header'))
})

test('dates, codes and mixed columns stay left', () => {
  for (const text of ['01.02.2024', '2024-01-02', '007', '1.2.3', 'n/a', '-', 'ISO 9001', '1E', '#N/A', '+49 30 1234', '1 2', '5 (300)', 'a (5)']) assert.equal(c.pasteNumber(text), false, text)
  for (const text of ['0', '-0.5', '+7', '12', '2024', '1.234,56', '1 234', '€ 5', '5%', '$1,000', '(1,234.50)', '$ (99.00)', '(5) €', '1,23E+15', 'CHF 5.00', '5 EUR', '$-5', '-$5', '1’000']) assert.equal(c.pasteNumber(text), true, text)
})

test('accounting zeros and error values keep a number column, but do not make one', () => {
  for (const blank of ['-', '- €', '€ -', '#DIV/0!', '#NV', '#N/A', '#ÜBERLAUF!']) {
    assert.match(table('a\tb\nx\t1\ny\t' + blank), /align: \(auto, right\)/, blank)
    assert.doesNotMatch(table('a\tb\nx\t' + blank + '\ny\t' + blank), /align/, blank)
  }
})

test('quoted cells keep line breaks, tabs and quotes; other quotes are text', () => {
  assert.deepEqual(plain(c.tsvCells('"a\r\nb ""x"""\t5" pipe\t"hi" you\n\t""\tz\n')).map(r => r.map(x => x.text)), [['a\nb "x"', '5" pipe', '"hi" you'], ['', '', 'z']])
})

test('code, prose and single lines are no table', () => {
  for (const text of ['a\tb', 'a\nb', '\tif x:\n\t\treturn', '\tfoo\n\tbar', 'a\tb\nc', 'a\tb\tc\nd\te', 'int\ta;\nint\tb;', '#define\tA\n#define\tB', '[a],\t[b],\n[c],\t[d],', 'x\t{\ny\t}',
    '-\tfoo\n-\tbar', '1.\tfoo\n2.\tbar', '+\ta\n+\tb', '•\ta\n•\tb', '/ A:\tfoo\n/ B:\tbar', 'CC\t= gcc\nLD\t= ld', 'x = 1\t# a\ny = 2\t# b', '= A\t<a>\n= B\t<b>', 'A\t<a>\nB\t<b>'])
    assert.equal(c.tsvTable(text), null, JSON.stringify(text))
})

test('markup, shorthands, links and line-start markers are escaped', () => {
  for (const [text, want] of [
    ['#a $b$ *c* _d_ `e` @f <g> [h] \\i ~', '\\#a \\$b\\$ \\*c\\* \\_d\\_ \\`e\\` \\@f \\<g> \\[h\\] \\\\i \\~'],
    ['https://a.b/c // /* */', 'https:\\//a.b/c \\// \\/\\* \\*\\/'], ['a--b -- -5 x-1 a-b', 'a\\--b \\-- \\-5 x\\-1 a-b'], ['wait... ....', 'wait\\... \\.\\...'],
    ['= a', '\\= a'], ['== a', '\\== a'], ['- a', '\\- a'], ['+ a', '\\+ a'], ['/ a: b', '\\/ a: b'], ['/km/h/', '\\/km/h\\/'], ['1. a', '1\\. a'], ['1.5', '1.5'],
    ['"it\'s"', '\\"it\\\'s\\"'], ['1.\n= b\n-', '1\\. \\ \\= b \\ \\-'],
  ]) assert.equal(c.typstCellText(text), want, text)
})

test('merged cells span and stay inside one header', () => {
  const grid = c.pasteGrid([[{ text: 'H', bold: true, colspan: 2 }, { text: 'I', bold: true, rowspan: 2 }], [{ text: 'a' }, { text: 'b' }], [{ text: '1' }, { text: '2' }, { text: '3' }], [{ text: '' }]])
  assert.equal(c.typstTable(grid), ['table(', '  columns: 3,', '  align: (right, right, right),', '  table.header(',
    '    table.cell(colspan: 2)[*H*], table.cell(rowspan: 2)[*I*],', '    [a], [b],', '  ),', '  [1], [2], [3],', ')'].join('\n'))
})

test('empty edges are cut before cells are counted', () => {
  const rows = Array.from({ length: 1000 }, (_, r) => Array.from({ length: 26 }, (_, c) => ({ text: r === 4 && (c === 2 || c === 4) ? 'x' : '' })))
  assert.deepEqual(plain(c.pasteGrid(rows)), [[{ text: 'x' }, { text: '' }, { text: 'x' }]])
  assert.equal(c.pasteGrid([[{ text: '' }]]).length, 0)
  assert.equal(c.pasteGrid(Array.from({ length: 5001 }, () => [{ text: 'a' }, { text: 'b' }])), 'large')
  assert.equal(c.pasteGrid([[{ text: 'a', colspan: 1000, rowspan: 65534 }], ...Array.from({ length: 30 }, () => [])]), 'large')
  assert.equal(c.pasteGrid([Array.from({ length: 21 }, () => ({ text: '', colspan: 1000 }))]), 'large')
})

test('cell text skips scripts, breaks at blocks and knows when all of it is bold', () => {
  const text = data => ({ nodeType: 3, nodeName: '#text', data }), node = (nodeName, ...childNodes) => ({ nodeType: 1, nodeName, childNodes })
  const read = (...nodes) => plain(c.htmlCell(node('TD', ...nodes)))
  assert.deepEqual(read(node('SCRIPT', text('x()')), node('COMMENT', text('note')), node('B', node('FONT', text(' a\n  b')), node('BR'), text('c'))), { text: 'a b\nc', bold: true })
  assert.deepEqual(read(node('P', text('a')), text('b'), node('DIV', node('B', text('c')))), { text: 'a\nb\nc', bold: false })
  assert.equal(read(...Array.from({ length: 50000 }, () => node('DIV', text(' '))), text('x')).text, 'x')
  assert.deepEqual([...vm.runInContext('boldClasses', c)('.a {color:red}\n.b {x:y;font-weight:700} .c{font-weight:400}' + '.a{'.repeat(200000))], ['b'])
})

test('undo returns to the text, and typing right after the paste is a step of its own', () => {
  const view = { state: CMV.EditorState.create({ doc: 'x', selection: { anchor: 1 }, extensions: CMV.history() }), dispatch(...specs) { this.state = this.state.update(...specs).state } }
  const target = { get state() { return view.state }, dispatch: tr => { view.state = tr.state } }, undone = () => { CMV.undo(target); return view.state.doc.toString() }
  c.pasteInserts(view, 'a\tb', ['T'])
  view.dispatch({ changes: { from: 2, insert: '!' }, selection: { anchor: 3 }, userEvent: 'input.type' })
  assert.equal(view.state.doc.toString(), 'xT!')
  assert.deepEqual([undone(), undone(), undone()], ['xT', 'xa\tb', 'x'])
})

test('the insert fits its context or is left to the normal paste', () => {
  for (const [text, want] of [
    ['|', '#T'], ['a |b', 'a \n#T\nb'], ['  |', '  #T'], ['- |', '- #T'], ['a\n|\n[b]', 'a\n#T\n[b]'], ['a |b c| d', 'a \n#T\n d'],
    ['#f[|]', '#f[\n#T\n]'], ['#f(|)', '#f(T)'], ['#f(\n  a,\n  |\n)', '#f(\n  a,\n  T\n)'], ['#f(a: |, b)', '#f(a: T, b)'], ['#f(|x|)', '#f(T)'], ['#{|}', '#{T}'], ['#{\n  let a = 1\n  |\n}', '#{\n  let a = 1\n  T\n}'],
    ['#let t = |\n\nx', '#let t = T\n\nx'], ['#show x: it => |\n', '#show x: it => T\n'], ['#context |', '#context T'], ['#f(a)|', '#f(a)\n#T'], ['#{ [|] }', '#{ [\n#T\n] }'], ['`a`|', '`a`\n#T'], ['Note: |', 'Note: \n#T'],
    ['$x |$', null], ['`a|b`', null], ['```\n|\n```', null], ['``` a|', null], ['// a|', null], ['/* | */', null], ['/* a |', null], ['#"a|b"', null], ['#"a|', null],
    ['#f(a|)', null], ['#f(| a)', null], ['#{ a |+ b }', null], ['a |b `c| d`', null], ['#f(a|, "b|")', null], ['<a|b>', null], ['https://a|b', null],
    ['#let d = (a: 1, |)', null], ['#let d = (a: |)', '#let d = (a: T)'], ['#(1, |)', '#(1, T)'], ['#let t =\n  |', null], ['#show table:\n|\n', null], ['#context\n|', null],
    ['#{\n  let t =\n  |\n}', null], ['#{ let t = | }', '#{ let t = T }'],
  ]) assert.equal(paste(text), want, text)
})
