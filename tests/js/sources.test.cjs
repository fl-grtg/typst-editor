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
