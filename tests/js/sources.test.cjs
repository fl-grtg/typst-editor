const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const read = name => fs.readFileSync(path.join(__dirname, '../../web/js/features', name), 'utf8')
const slice = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to))

function setup() {
  const c = vm.createContext({ t: (key, p) => key === 'sources.etAl' ? p.name + ' et al.' : key, docProject: 'p1', lastFiles: [], collectLocalCiteEntries: () => [] })
  vm.runInContext(slice(read('file-editors.js'), 'function parseBib', 'function replaceBib') + slice(read('zotero.js'), 'const zoteroNormDoi', 'function collectLocalCiteEntries') +
    slice(read('cite-lookup.js'), 'const citeArxiv', 'async function citeProjectTexts') + slice(read('source-find.js'), 'function paperEntry', '// entries():') +
    slice(read('sources.js'), 'const SRC_ACCENTS', 'async function openSourceEntry') + ';Object.assign(globalThis, { srcPlain, srcPeople, srcWords })', c)
  return c
}

test('the list shows names and titles without BibTeX markup', () => {
  const c = setup()
  const [one, two, many, body] = c.citeEntriesOf(String.raw`@article{a, title={The {DNA} of \"Uber \& Co}, author={M{\"u}ller, J{\'e}r\^ome}, year=2001}
@book{b, title={B}, author={Kim, Ann and Bo van Dyke}}
@book{c, title={C}, author={Kim, Ann and Park, Bo and Lee, Cy}}
@misc{d, title={D}, author={{World and Health Organization}}}`, 'r.bib')
  assert.equal(c.srcPlain(one.title), 'The DNA of Über & Co')
  assert.equal(c.srcPeople(one), 'Müller')
  assert.equal(c.srcPeople(two), 'Kim & Dyke')
  assert.equal(c.srcPeople(many), 'Kim et al.')
  assert.equal(c.srcPeople(body), 'World and Health Organization')
  assert.ok(c.srcWords(one).includes('müller, jérôme'))
})

test('a found paper is recognised in the project by DOI, arXiv ID, or title and year', () => {
  const c = setup()
  const entries = c.citeEntriesOf('@article{a, title={Rain}, doi={https://doi.org/10.1/ABC}, year=2001}\n@article{b, title={Snow {Load}}, year=2002}\n@misc{c, title={Ice}, eprint={1706.03762}, eprinttype={arxiv}}', 'r.bib')
  const key = paper => c.paperEntry(entries, { doi: '', title: '', year: '', ...paper })?.key
  assert.equal(key({ doi: '10.1/abc', title: 'Other' }), 'a')
  assert.equal(key({ doi: '10.48550/arXiv.1706.03762' }), 'c')
  assert.equal(key({ doi: '10.1/new', title: 'Snow load', year: '2002' }), 'b')
  assert.equal(key({ title: 'Snow load', year: '2010' }), undefined)
  assert.equal(key({ doi: '10.1/new', title: 'Rain', year: '2001' }), undefined) // same title, another DOI: another work
})

function setupText() {
  const c = vm.createContext({ zoteroNorm: s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(), zoteroNormDoi: s => String(s || '').toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, ''), srcPlain: s => String(s || '') })
  vm.runInContext(slice(read('paste-table.js'), 'function typstCellText', '\n}') + '\n}\n' + slice(read('cite-lookup.js'), 'const citeArxiv', 'async function citeProjectTexts') +
    slice(read('source-cite.js'), 'const srcPlainKey', 'const srcTouched') + slice(read('source-cite.js'), 'function srcCiteAt', 'function openCitedSource') +
    slice(read('source-select.js'), 'const SRC_HYPHEN_FIRST', 'function srcPicked') + slice(read('source-pdf.js'), 'function srcPageLabels', 'function layoutSourcePages') +
    slice(read('source-files.js'), 'function matchSourcePdfs', 'const srcFacts') + slice(read('source-files.js'), 'function srcIdOfText', 'const srcPdfOptions') + slice(read('source-marks.js'), 'function srcLocate', '// --- On the page') +
    ';Object.assign(globalThis, { srcQuoteClean, srcTextLang, srcCountedLabels })', c)
  return c
}

test('a quote names key and page the way the text language does', () => {
  const c = setupText()
  assert.equal(c.srcQuoteText('Rain falls', 'a1', ['4', '4'], ''), '"Rain falls" @a1[p. 4]')
  assert.equal(c.srcQuoteText('Rain falls', 'a1', ['4', '5'], 'de'), '"Rain falls" @a1[S. 4–5]')
  assert.equal(c.srcQuoteText('Rain falls', 'a/b', ['4', '4'], ''), '"Rain falls" #cite(label("a/b"), supplement: [p. 4])')
  assert.equal(c.srcQuoteText('the “sponge” city', 'a1', ['4', '4'], ''), `"the 'sponge' city" @a1[p. 4]`)
  assert.equal(c.srcQuoteText('a ‘‘spectrum’’, it’s', 'a1', ['4', '4'], ''), `"a 'spectrum', it’s" @a1[p. 4]`)
  assert.match(c.srcQuoteText('costs #3 [net] *now*', 'a1', ['4', '4'], ''), /^"costs \\#3 \\\[net\\\] \\\*now\\\*" @a1/)
  assert.match(c.srcQuoteText('“word” '.repeat(50).trim(), 'a1', ['4', '4'], ''), /^#quote\(block: true, attribution: \[@a1\[p\. 4\]\]\)\["word" /)
  assert.equal(c.srcTextLang('#set text(size: 11pt, lang: "de")'), 'de')
})

test('a quote never lands inside a citation or a quoted block', () => {
  const c = setupText()
  const at = (text, find) => c.srcOutside(text, text.indexOf(find))
  const one = '"Alpha" @a[p. 1] and #cite(label("b/c"), supplement: [p. 2]) end', block = '#quote(block: true, attribution: [@a[p. 7]])[Long \\] text] end'
  assert.equal(at(one, '1]'), one.indexOf(' and'))
  assert.equal(at(one, '2]'), one.indexOf(' end'))
  assert.equal(at(one, 'and'), one.indexOf('and'))
  assert.equal(at(block, '7'), block.indexOf(' end'))
  assert.equal(c.srcOutside(one, 16), 16) // right behind it is fine
})

test('a highlight finds its text again after the PDF was replaced', () => {
  const c = setupText()
  const at = (string, spot) => c.srcLocate(string, spot)?.join()
  assert.equal(at('one rain two', { start: 4, end: 8, text: 'rain' }), '4,8')
  assert.equal(at('new one rain two rain', { start: 6, end: 10, text: 'rain' }), '8,12') // the nearest
  assert.equal(at('gone', { start: 4, end: 8, text: 'rain' }), undefined)
})

test('line ends of a PDF become spaces and split words are mended', () => {
  const c = setupText()
  assert.equal(c.srcQuoteClean('the plan-\nted roof\nslows  rain'), 'the planted roof slows rain')
  const clean = (text, wanted, paper) => assert.equal(c.srcQuoteClean(text.replace('/', '\n'), paper), wanted)
  clean('a well-/known roof', 'a well-known roof')
  clean('state-/of-the-art', 'state-of-the-art')
  clean('state-of-the-/art', 'state-of-the-art')
  clean('Vor-/und Nachteile', 'Vor- und Nachteile')
  clean('per E-/Mail', 'per E-Mail')
  clean('COVID-/19', 'COVID-19')
  clean('Regen-/wasser', 'Regenwasser')
  clean('near-/universal', 'near-universal')
  clean('co-/operate', 'cooperate')
  clean('co-/operate', 'co-operate', 'They co-operate here.') // the paper's own spelling wins
  clean('cross-/roads', 'crossroads', 'two crossroads')
  clean('an x-/ray', 'an x-ray')
  clean('two-/dimensional', 'two-dimensional')
  clean('cis-/and trans', 'cis- and trans')
  clean('Vor-/bis Nachmittag', 'Vor- bis Nachmittag')
  clean('Kür-/bis', 'Kürbis', 'ein Kürbis')
  clean('1990–/2000', '1990–2000')
  clean('rain –/and snow', 'rain – and snow')
  assert.equal(c.srcQuoteClean('at https://example.org/rain-\ngarden/\nplan now\nor 10.1234/ab-\ncd.\nThe end'), 'at https://example.org/rain-garden/plan now or 10.1234/ab-cd. The end')
})

test('pages carry the numbers a reader would cite', () => {
  const c = setupText()
  const labels = (...args) => [...c.srcPageLabels(...args)].join()
  assert.equal(c.srcPageLabels(3, null, ''), null)
  assert.equal(labels(3, ['i', 'ii', '1'], '5--7'), 'i,ii,1')
  assert.equal(labels(3, null, '101--103'), '101,102,103')
  assert.equal(c.srcPageLabels(3, ['1', '2', '3'], '101--120'), null)
  assert.equal([...c.srcCountedLabels(12, -10)].join(), 'i,ii,iii,iv,v,vi,vii,viii,ix,x,1,2')
  assert.equal(c.srcPageOf(c.srcCountedLabels(20, -10), '3'), 13)
  const pages = (...edges) => c.srcPrintedOffset(edges.map((edge, i) => ({ n: i + 1, edge })))
  assert.equal(pages(['Vol. 12', '101'], ['102 Hill and Moor', '2019'], ['2019', '103']), 100)
  assert.equal(pages(['3/9'], ['4/9'], ['5/9']), 2)
  assert.equal(pages(['101'], ['102'], ['none']), null)
  assert.equal(pages(['2019'], ['2019'], ['2019']), null)
  assert.equal(c.srcPageOf(['101', '102'], '102'), 2)
  assert.equal(c.srcPageOf(['101', '102'], '2'), 2)
  assert.equal(c.srcPageOf(['101', '102'], '9'), 0)
})

test('the citation under a click gives key and page', () => {
  const c = setupText()
  const at = (line, find) => { const hit = c.srcCiteAt(line, line.indexOf(find) + 1); return hit && hit.key + '|' + hit.page }
  const line = 'See @a.b[pp. 12–14], @c, #cite(<d>, supplement: [S. 7]) and #cite(label("e/f")). End'
  assert.equal(at(line, 'a.b'), 'a.b|12')
  assert.equal(at(line, 'c,'), 'c|')
  assert.equal(at(line, 'cite(<d'), 'd|7')
  assert.equal(at(line, 'e/f'), 'e/f|')
  assert.equal(at(line, 'End'), null)
  assert.equal(at('@a[chap. 3, p. 12]', 'a'), 'a|12')
})

test('a PDF follows its key, then its DOI, and an unknown PDF names its entry', () => {
  const c = setupText()
  const [a, b, d] = [{ key: 'a', doi: '', title: 'Rain' }, { key: 'b2', doi: '10.1/B', title: 'Green roofs at work' }, { key: 'd', doi: '', title: 'Snow' }]
  const pdfs = [{ id: 1, key: 'a', doi: '' }, { id: 2, key: 'b', doi: '10.1/b' }, { id: 3, key: '', doi: '' }]
  const { map, rest } = c.matchSourcePdfs([a, b, d], pdfs)
  assert.equal([map.get(a)?.id, map.get(b)?.id, map.get(d)?.id, rest.map(p => p.id)].join(), '1,2,,3')
  const twins = [{ key: 'x', doi: '10.1/1', title: 'Fog' }, { key: 'x', doi: '10.1/2', title: 'Dew' }] // one key in two .bib files
  assert.equal(c.matchSourcePdfs(twins, [{ id: 4, key: 'x', doi: '10.1/2' }]).map.get(twins[1])?.id, 4)
  assert.equal(c.matchSourcePdfs(twins, [{ id: 4, key: 'x', doi: '', title: 'Dew' }]).map.size, 1)
  assert.equal(c.srcIdOfText('Journal 3 (2019). https://doi.org/10.1234/ab.c(5). Received'), '10.1234/ab.c(5)')
  assert.equal(c.srcIdOfText('arXiv:1706.03762v5 [cs.CL]'), '10.48550/arXiv.1706.03762')
  assert.equal(c.srcGuess([a, b, d], '10.1/b', '')?.key, 'b2')
  assert.equal(c.srcGuess([a, b, d], '', 'Notes\nGreen Roofs\nat Work: ten summers')?.key, 'b2')
  assert.equal(c.srcGuess([a, b, d], '', 'Rain'), null) // a short title says too little
})
