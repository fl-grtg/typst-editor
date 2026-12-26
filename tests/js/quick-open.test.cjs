const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const read = file => fs.readFileSync('web/js/' + file, 'utf8')
const src = read('features/quick-open.js')
const c = vm.createContext({})
vm.runInContext(src.slice(0, src.indexOf('const quickKey')) + '\nglobalThis.fold = quickFold', c)

const item = (kind, name, extra = {}) => ({ kind, label: name, names: [name, extra.alias].filter(Boolean).map(c.fold), ...extra, more: c.fold(extra.more), key: extra.key || name })
const find = (items, query, recent) => Array.from(c.quickFind(items, query, recent), x => x.label)
const files = (...names) => names.map(name => item('files', name.split('/').pop(), { more: name }))

test('exact names come before starts, word starts, parts of words and skipped letters', () => {
  const names = ['remethod.typ', 'my method.typ', 'mxexthod.typ', 'method notes.typ', 'method', 'other.typ']
  assert.deepEqual(find(files(...names), 'method'), ['method', 'method notes.typ', 'my method.typ', 'remethod.typ'])
  assert.deepEqual(find(files('mxexthod.typ', 'other.typ'), 'method'), ['mxexthod.typ']) // only without a better one
})

test('skipped letters start at a word and stay close together', () => {
  assert.deepEqual(find(files('methods.typ', 'mathematics.typ', 'Getting started.typ', 'algebra.typ'), 'mthds'), ['methods.typ'])
  assert.deepEqual(find(files('Getting started.typ', 'algebra symbols.typ'), 'gs'), ['Getting started.typ'])
  assert.deepEqual(find(files('a very long name with many different letters.typ'), 'aeonmt'), [])
})

test('all words have to match, also in the path, the key or the author, but names weigh more', () => {
  const items = [...files('parts/intro.typ', 'intro.typ', 'parts/end.typ'), item('sources', 'On Computable Numbers', { alias: 'turing1937', more: 'Turing, Alan 1937' })]
  assert.deepEqual(find(items, 'parts intro'), ['intro.typ'])
  assert.deepEqual(find(items, 'parts/in'), ['intro.typ'])
  assert.deepEqual(find(items, 'alan computable'), ['On Computable Numbers'])
  assert.deepEqual(find(items, 'turing1937'), ['On Computable Numbers'])
  assert.deepEqual(find(items, 'alan zebra'), [])
})

test('case and accents do not matter', () => {
  assert.deepEqual(find([item('headings', 'Überblick'), item('headings', 'Résumé')], 'uber'), ['Überblick'])
  assert.deepEqual(find([item('headings', 'Überblick'), item('headings', 'Résumé')], 'RESUME'), ['Résumé'])
})

test('kinds stay together, the kind with the best match first, and prefixes pick one kind', () => {
  const items = [item('files', 'table.csv'), item('files', 'my export.typ'), item('commands', 'Export'), item('commands', 'Export as PDF'), item('headings', 'Exports')]
  assert.deepEqual(find(items, 'export'), ['Export', 'Export as PDF', 'Exports', 'my export.typ'])
  assert.deepEqual(find(items, '>export'), ['Export', 'Export as PDF'])
  assert.deepEqual(find(items, '@'), ['Exports'])
})

test('without a query the last used things come first, without the open file and files of other projects', () => {
  const items = [item('files', 'open.typ', { open: true }), item('files', 'a.typ'), item('files', 'b.typ'), item('files', 'away.typ', { away: true }), item('files', 'never.typ', { away: true }), item('commands', 'Export'), item('commands', 'Undo')]
  const rows = c.quickFind(items, '', ['open.typ', 'Export', 'away.typ', 'b.typ'])
  assert.deepEqual(Array.from(rows, x => [x.kind, x.label]), [['recent', 'Export'], ['recent', 'away.typ'], ['recent', 'b.typ'], ['files', 'a.typ']])
  assert.deepEqual(find(items, 'never'), ['never.typ']) // files of other projects only when asked for
  assert.equal(find(items, 'typ', ['b.typ'])[0], 'b.typ')
})

test('2,000 files and 1,000 headings answer at typing speed', () => {
  const items = [...Array.from({ length: 2000 }, (_, i) => files(`chapters/part ${i % 40}/section-${i} on methods and results.typ`)[0]), ...Array.from({ length: 1000 }, (_, i) => item('headings', `Results of measurement ${i} and discussion`))]
  const start = performance.now()
  for (const query of ['r', 'res', 'mthds', 'section 1999', 'zzz', 'aeiou']) c.quickFind(items, query)
  assert.ok((performance.now() - start) / 6 < 250, 'one search took too long') // about 10 ms on a laptop; loaded runners are slower
  assert.equal(find(items, 'section-1999')[0], 'section-1999 on methods and results.typ')
})

test('settings are listed under names that exist', () => {
  const settings = read('90-settings.js'), list = vm.runInNewContext(settings.slice(settings.indexOf('const SETTINGS_IN = ')).split('\n}\n')[0].replace('const SETTINGS_IN =', '(') + '})')
  for (const key of Object.values(list).flat()) {
    const [area, name] = key.split('.')
    assert.ok(JSON.parse(fs.readFileSync(`web/i18n/en/${area}.json`, 'utf8'))[name], key)
  }
})
