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
  for (const text of ['01.02.2024', '2024-01-02', '007', '1.2.3', 'n/a', '+49 30 1234', '1 2']) assert.equal(c.pasteNumber(text), false, text)
  for (const text of ['0', '-0.5', '+7', '12', '2024', '1.234,56', '1 234', '€ 5', '5%', '$1,000']) assert.equal(c.pasteNumber(text), true, text)
})

test('quoted cells keep line breaks, tabs and quotes; other quotes are text', () => {
  assert.deepEqual(plain(c.tsvCells('"a\r\nb ""x"""\t5" pipe\t"hi" you\n\t""\tz\n')).map(r => r.map(x => x.text)), [['a\nb "x"', '5" pipe', '"hi" you'], ['', '', 'z']])
})

test('code, prose and single lines are no table', () => {
  for (const text of ['a\tb', 'a\nb', '\tif x:\n\t\treturn', '\tfoo\n\tbar', 'a\tb\nc', 'a\tb\tc\nd\te', 'int\ta;\nint\tb;', '#define\tA\n#define\tB', '[a],\t[b],\n[c],\t[d],', 'x\t{\ny\t}'])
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

test('too many cells are refused before anything is built', () => {
  assert.equal(c.pasteGrid(Array.from({ length: 5001 }, () => [{ text: 'a' }, { text: 'b' }])), 'large')
  assert.equal(c.pasteGrid([[{ text: 'a', colspan: 1000, rowspan: 65534 }], ...Array.from({ length: 30 }, () => [])]), 'large')
})

test('the insert fits its context or is left to the normal paste', () => {
  for (const [text, want] of [
    ['|', '#T'], ['a |b', 'a \n#T\nb'], ['  |', '  #T'], ['- |', '- #T'], ['a\n|\n[b]', 'a\n#T\n[b]'], ['a |b c| d', 'a \n#T\n d'],
    ['#f[|]', '#f[\n#T\n]'], ['#f(|)', '#f(T)'], ['#f(\n  a,\n  |\n)', '#f(\n  a,\n  T\n)'], ['#f(a: |, b)', '#f(a: T, b)'], ['#f(|x|)', '#f(T)'], ['#{|}', '#{T}'], ['#{\n  let a = 1\n  |\n}', '#{\n  let a = 1\n  T\n}'],
    ['#let t = |\n\nx', '#let t = T\n\nx'], ['#show x: it => |\n', '#show x: it => T\n'], ['#context |', '#context T'], ['#f(a)|', '#f(a)\n#T'], ['#{ [|] }', '#{ [\n#T\n] }'], ['`a`|', '`a`\n#T'], ['Note: |', 'Note: \n#T'],
    ['$x |$', null], ['`a|b`', null], ['```\n|\n```', null], ['``` a|', null], ['// a|', null], ['/* | */', null], ['/* a |', null], ['#"a|b"', null], ['#"a|', null],
    ['#f(a|)', null], ['#f(| a)', null], ['#{ a |+ b }', null], ['a |b `c| d`', null], ['#f(a|, "b|")', null], ['<a|b>', null], ['https://a|b', null],
  ]) assert.equal(paste(text), want, text)
})
