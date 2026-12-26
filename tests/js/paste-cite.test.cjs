const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const read = file => fs.readFileSync('web/js/features/' + file, 'utf8')
const plain = value => JSON.parse(JSON.stringify(value))
let CMV, c
test.before(async () => {
  CMV = await import('../../vendor-cm.js')
  const node = { addEventListener() {} }
  c = vm.createContext({ CMV, URL, typstParser: CMV.typstParser, indentUnit: CMV.indentUnit, cm: { contentDOM: node }, $: () => node, window: {} })
  const own = read('paste-cite.js')
  vm.runInContext(read('paste-table.js') + own.slice(0, own.indexOf('let pasteOffer')) + read('zotero.js').split('\n').find(line => line.startsWith('const citeMark')), c)
})

test('a DOI, an arXiv ID, an ISBN and their links are recognised', () => {
  for (const [text, want] of [
    ['10.1038/nature14539', { type: 'article', doi: '10.1038/nature14539' }], ['doi:10.1038/nature14539', { type: 'article', doi: '10.1038/nature14539' }],
    ['https://doi.org/10.1002/(SICI)1097-0258(19980815)17:15%3C1661::AID-SIM968%3E3.0.CO;2-2', { type: 'article', doi: '10.1002/(SICI)1097-0258(19980815)17:15<1661::AID-SIM968>3.0.CO;2-2' }],
    ['http://dx.doi.org/10.1000/182?a=b', { type: 'article', doi: '10.1000/182' }], ['10.1000/182', { type: 'article', doi: '10.1000/182' }],
    ['https://arxiv.org/abs/1706.03762v7', { type: 'article', eprint: '1706.03762' }], ['https://arxiv.org/pdf/1706.03762.pdf', { type: 'article', eprint: '1706.03762' }],
    ['arXiv:1706.03762', { type: 'article', eprint: '1706.03762' }], ['1207.7214', { type: 'article', eprint: '1207.7214' }], ['hep-th/9901001', { type: 'article', eprint: 'hep-th/9901001' }],
    ['978-3-16-148410-0', { type: 'book', isbn: '9783161484100' }], ['978 3 16 148410 0', { type: 'book', isbn: '9783161484100' }], ['9783161484100', { type: 'book', isbn: '9783161484100' }],
    ['ISBN 0306406152', { type: 'book', isbn: '0306406152' }], ['0-306-40615-2', { type: 'book', isbn: '0306406152' }], ['080442957X', { type: 'book', isbn: '080442957X' }],
  ]) assert.deepEqual(plain(c.citePasted(text)), want, text)
})

test('phone numbers, dates, versions, amounts, paths and prose are not', () => {
  for (const text of ['+49 30 1234567', '0306406152', '030 6406 15 2', '0711 1234567', '0711.12345', '555-0100', '01.02.2024', '2024-01-02', '10.02.2024', '10.2024/2025', '10.12.2024/3', '2412.2024', '1.2.3', '10.15.7', '10.0.0.1/24', '10.0.0.1/8080',
    '1234.5678', '1399.12345', '9912.12345', '2024.12', '1,234.50', '9783161484101', '978-3-16-148410-1', 'ISBN 0306406153', '4006381333931', '10.1038', '10.1038/', 'see 10.1038/nature14539', '10.1038/nature14539 and more',
    'src/1234567', 'and/or', 'https://example.org/10.1038/nature14539', 'https://arxiv.org/list/cs/recent', 'arXiv', '', '978'])
    assert.equal(c.citePasted(text), null, text)
})

test('the citation stays apart from the text behind it', () => {
  for (const [key, next, want] of [['doe2020', '', '@doe2020'], ['doe2020', '. ', '@doe2020'], ['doe2020', ', a', '@doe2020'], ['doe2020', 'an', '#cite(label("doe2020"))'], ['doe2020', '.a', '#cite(label("doe2020"));'],
    ['doe2020', '[x', '#cite(label("doe2020"));'], ['a/b', '', '#cite(label("a/b"))']]) assert.equal(c.pasteCiteMark(key, next), want, key + next)
})

const link = (text, url = 'https://a.org/x') => { // | marks both ends of the selection
  const from = text.indexOf('|'), to = text.lastIndexOf('|') - 1, doc = text.replaceAll('|', '')
  const out = c.pasteLinks(CMV.EditorState.create({ doc, selection: { anchor: from, head: to }, extensions: CMV.typst_lezer() }), url)
  return out && doc.slice(0, from) + out[0] + doc.slice(to)
}
test('a web link pasted over text links the text', () => {
  assert.equal(link('see |our *new* site| now'), 'see #link("https://a.org/x")[our *new* site] now')
  assert.equal(link('|here|(1)'), '#link("https://a.org/x")[here];(1)')
  assert.equal(link('#emph[|here|]'), '#emph[#link("https://a.org/x")[here]]')
})
test('everything else over a selection is pasted as it is', () => {
  for (const text of ['|https://old.org|', '#let x = |here|', '`|here|`', '$|x|$', '// |here|', '#text("|here|")', '| |', 'a |[b| c]', 'a |`b| c`', '|a\n\nb|'])
    assert.equal(link(text), null, text)
  for (const url of ['javascript:alert(1)', 'example.org', 'https://a.org/x y', 'https://a.org/"']) assert.equal(link('|here|', url), null, url)
})
