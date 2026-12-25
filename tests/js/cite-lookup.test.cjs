const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const read = name => fs.readFileSync(path.join(__dirname, '../../web/js/features', name), 'utf8')
const slice = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to))
const lookup = read('cite-lookup.js')

function setup({ files = {}, versions = {}, onPut } = {}) {
  const puts = []
  const c = vm.createContext({ TextEncoder, window: {}, cachedText: () => 'stale', CMV: { parseYaml: JSON.parse }, navigator: { onLine: true }, t: key => key, filesDirty: false, docProject: 'p1', encodeURIComponent,
    lastFiles: Object.keys(files).map(p => ({ path: p })), collectLocalCiteEntries: () => [],
    fileUrl: (p, project) => `/${project}/${p}`, fileRead: async p => ({ text: files[p], version: versions[p] || 'v1' }),
    loadProjectFiles: async () => { c.lastFiles = Object.keys(files).map(p => ({ path: p })); return true },
    putFile: async (url, body) => { puts.push([url, body]); return onPut?.(files, puts.length) } })
  vm.runInContext(slice(read('file-editors.js'), 'function parseBib', 'function replaceBib') + slice(read('zotero.js'), 'const zoteroNormDoi', 'function collectLocalCiteEntries') + lookup.slice(0, lookup.indexOf('function mountCiteLookup')) + slice(lookup, 'const citeStop', 'function openCiteLookup') + slice(lookup, 'async function citeIntoFile', 'function mountCitePickerLookup'), c)
  return { c, puts, files }
}
const found = { key: 'lecun2015', type: 'article', title: 'Deep learning', year: '2015', doi: '10.1038/nature14539', eprint: '', isbn: '', biblatex: '@article{lecun2015,\n  title = {Deep learning},\n}',
  creators: [{ role: 'author', literal: false, last: 'LeCun', first: 'Yann', name: 'Yann LeCun' }] }
const same = (bib, entry) => { const { c } = setup(); return c.citeSameEntry(c.citeEntriesOf(bib, 'a.bib')[0], entry) }

test('duplicates are found by DOI however it is written, else by title, year and people', () => {
  assert.equal(same('@article{x, doi = {https://doi.org/10.1038/NATURE14539}}', found), true)
  assert.equal(same('@article{x, title={Deep learning}, author={LeCun, Yann}, year={2015}, doi={10.1/other}}', found), false)
  assert.equal(same('@article{x, title={Deep {Learning}}, author={LeCun, Yann}, year=2015}', found), true)
  assert.equal(same('@article{x, title={Deep learning}, author={Someone, Else}, year=2015}', found), false)
})

test('one arXiv paper matches by eprint, DOI or version, but not its journal version', () => {
  const paper = { ...found, type: 'misc', title: 'Attention', doi: '10.48550/arXiv.1706.03762', eprint: '1706.03762' }
  assert.equal(same('@online{x, eprint={1706.03762v5}, eprinttype={arXiv}}', paper), true)
  assert.equal(same('@misc{x, eprint={arXiv:1706.03762}, archivePrefix={arXiv}}', paper), true)
  assert.equal(same('@misc{x, doi={10.48550/ARXIV.1706.03762}}', { ...paper, eprint: '1706.03762v2' }), true)
  assert.equal(same('@misc{x, eprint={1706.03762}, eprinttype={pubmed}}', paper), false)
  assert.equal(same('@article{x, title={Attention}, author={LeCun, Yann}, year=2015, doi={10.5555/3295222}}', paper), false)
})

test('a book matches by either form of its ISBN, a chapter with that ISBN does not', () => {
  const book = { ...found, type: 'book', title: 'B', doi: '', isbn: '9780262035613' }
  assert.equal(same('@book{x, isbn={0-262-03561-8}}', book), true)
  assert.equal(same('@book{x, isbn={9780201896831, 978-0-262-03561-3}}', book), true)
  assert.equal(same('@incollection{x, isbn={978-0-262-03561-3}}', book), false)
  assert.equal(same('@book{x, title={B2}}', book), false)
})

test('cite keys get a letter when they are taken', () => {
  const { c } = setup()
  assert.equal(c.citeFreeKey('lecun2015', ['other']), 'lecun2015')
  assert.equal(c.citeFreeKey('lecun2015', ['LeCun2015', 'lecun2015a']), 'lecun2015b')
  assert.equal(c.citeFreeKey('k', ['k', ...'abcdefghijklmnopqrstuvwxyz'].map((x, i) => i ? 'k' + x : x)), 'k-2')
  assert.equal(c.citeText(found, 'a$&b'), '@article{a$&b,\n  title = {Deep learning},\n}')
})

test('entries are appended with one empty line between them', () => {
  const { c } = setup()
  for (const [before, want] of [['', 'E\n'], ['@a{b,}', '@a{b,}\n\nE\n'], ['@a{b,}\n', '@a{b,}\n\nE\n'], ['@a{b,}\n\n', '@a{b,}\n\nE\n'], ['\n', 'E\n']]) assert.equal(c.citeAppended(before, 'E'), want)
})

test('the picker writes against the version it read and tries once more after a conflict', async () => {
  const theirs = '@article{lecun2015, title={Another}}\n'
  const { c, puts } = setup({ files: { 'a b.bib': '' }, onPut: (files, n) => { if (n === 1) { files['a b.bib'] = theirs; throw Object.assign(new Error('x'), { status: 409 }) } } })
  assert.deepEqual({ ...await c.citeIntoFile('a b.bib', found) }, { key: 'lecun2015a', added: true })
  assert.equal(puts.length, 2)
  assert.ok(puts[1][0].endsWith('?version=v1') && puts[1][1].startsWith(theirs))
  const always = setup({ files: { 'a.bib': '' }, onPut: () => { throw Object.assign(new Error('x'), { status: 409 }) } })
  await assert.rejects(always.c.citeIntoFile('a.bib', found))
  assert.equal(always.puts.length, 2)
})

test('the picker creates a missing file, keeps a broken one and reuses an entry already there', async () => {
  const fresh = setup()
  assert.equal((await fresh.c.citeIntoFile('references.bib', found)).added, true)
  assert.equal(fresh.puts[0][0], '/p1/references.bib')
  const broken = setup({ files: { 'a.bib': '@book{x, title={' } })
  await assert.rejects(broken.c.citeIntoFile('a.bib', found), e => e.shown === 'editor.bibInvalid')
  const there = setup({ files: { 'a.bib': '@article{mine, doi={10.1038/nature14539}}' } })
  assert.deepEqual({ ...await there.c.citeIntoFile('a.bib', found) }, { key: 'mine', added: false })
  assert.equal(broken.puts.length + there.puts.length, 0)
})

test('duplicates and keys are checked against the files on the server, not the cached list', async () => {
  const { c } = setup({ files: { 'refs.bib': '@article{mine, doi={10.1038/nature14539}}', 'more.yaml': '{"lecun2015": {}}', 'x.typ': '' } })
  c.lastFiles = []
  const texts = await c.citeProjectTexts()
  assert.deepEqual([...vm.runInContext('citeBibEntries', c)(texts)].map(e => e.key), ['mine'])
  assert.deepEqual([...c.citeKeys(texts)], ['mine', 'lecun2015'])
  assert.deepEqual([...c.citeKeys(texts, 'refs.bib')], ['lecun2015'])
})

test('every failure has its own message', () => {
  const { c } = setup()
  const msg = (status, code) => c.citeLookupError({ status, detail: code ? { code } : '', message: 'raw' })
  assert.deepEqual([msg(404, 'not_found'), msg(400, 'invalid'), msg(502, 'unavailable'), msg(502, 'unsupported'), msg(404, 'no_metadata'), msg(429), msg(undefined), msg(500)],
    ['cite.notFound', 'cite.invalid', 'cite.unavailable', 'cite.unsupported', 'cite.noMetadata', 'cite.tooMany', 'cite.offline', 'raw'])
  c.navigator.onLine = false
  assert.equal(msg(502, 'unavailable'), 'cite.offline')
})
