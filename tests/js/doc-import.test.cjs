const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const source = fs.readFileSync('web/js/features/doc-import.js', 'utf8')
const names = 'IMPORT_GROUPS, IMPORT_ONCE, IMPORT_ERRORS, IMPORT_MB, importable, importZipTexts, mainFileChoice, importNote, importError, importGroups, importStored, keepImport'
const load = (ready, storage) => new Function('window', 't', 'expMsg', 'localStorage', `${source}\nimportReady = ${ready}\nreturn { ${names} }`)({}, key => key, raw => 'plain ' + raw, storage)
const app = load(true)
const read = path => fs.readFileSync('backend/' + path, 'utf8')

test('every issue and error code of the server has its text, and none is left over', () => {
  const lua = fs.readdirSync('backend/pandoc_filter').map(f => read('pandoc_filter/' + f)).join('\n')
  const py = read('convert.py') + read('convert_tex.py') + read('services/doc_import.py') + read('pandoc.py')
  const all = (text, ...patterns) => new Set(patterns.flatMap(p => [...text.matchAll(p)].map(m => m[1])))
  const tex = read('latex/rewrite.py') + py
  const issues = new Set([...all(lua.match(/local ISSUES = .*/)[0], /= '(\w+)'/g), ...all(tex, /count\("(\w+)"\)/g, /issues\["(\w+)"/g, /; ?", "(\w+)"\)/g), ...all(lua, /issue\('(\w+)'/g, /'((?:image|too_many)_\w+)'/g), ...all(py, /(?:found|issues)\["(\w+)"\]/g, /return \{"(\w+)": (?:max|1)/g, /b"\w+:\w+ ": "(\w+)"/g)])
  const known = app.IMPORT_GROUPS.flatMap(([, codes]) => Object.keys(codes))
  assert.deepEqual([...known].sort(), [...issues].sort()) // sorted lists: also no code in two groups
  assert.ok(app.IMPORT_ONCE.every(code => issues.has(code)))
  const errors = all(py, /problem\([\w.]+, "(\w+)"/g, /\{"code": "(\w+)"/g, /"(too_large|invalid_file|no_document|several_documents|import_failed)"/g, /\b\d{3}: "(\w+)"/g)
  assert.deepEqual(Object.keys(app.IMPORT_ERRORS).sort(), [...errors].sort())
})

test('the summary groups issues, keeps their order and hides numbers that say nothing', () => {
  const groups = app.importGroups([{ code: 'typst_error', count: 2 }, { code: 'header_footer', count: 3 }, { code: 'comment', count: 4 }, { code: 'new_code', count: 1 }])
  assert.deepEqual(groups, [
    { title: 'import.leftOut', rows: [{ text: 'import.comment', count: 4 }, { text: 'import.headerFooter', count: 0 }] },
    { title: 'import.check', rows: [{ text: 'import.typstError', count: 2 }] },
  ])
  assert.deepEqual(app.importGroups([]), [])
})

test('only a server that can convert offers Word, Markdown and LaTeX', () => {
  for (const name of ['a.docx', 'A.DOCX', 'a.md', 'a.markdown', 'a.tex']) {
    assert.equal(app.importable(name), true)
    assert.equal(load(false).importable(name), false)
  }
  for (const name of ['a.doc', 'a.typ', 'a.zip', 'docx', 'a.md.txt']) assert.equal(app.importable(name), false)
})

test('a ZIP is converted when it has a LaTeX document or one Markdown file, and no Typst file', () => {
  assert.deepEqual(app.importZipTexts([], ['text/a.md', 'a.png'], 1), ['text/a.md'])
  assert.deepEqual(app.importZipTexts([], ['README.md', 'main.tex'], 1, ['main.tex']), ['main.tex'])
  assert.deepEqual(app.importZipTexts([], ['a.tex', 'b.tex'], 1, ['a.tex', 'b.tex']), ['a.tex', 'b.tex']) // the user chooses
  assert.deepEqual(app.importZipTexts(['main.typ'], ['a.md', 'a.tex'], 1, ['a.tex']), [])
  assert.deepEqual(app.importZipTexts([], ['a.md', 'b.md'], 1), [])
  assert.deepEqual(app.importZipTexts([], ['a.docx', 'b.png'], 1), []) // the server takes a Word file only on its own
  assert.deepEqual(app.importZipTexts([], ['a.md'], app.IMPORT_MB * 1024 * 1024 + 1), []) // still a plain project ZIP
  assert.deepEqual(load(false).importZipTexts([], ['a.md'], 1, ['a.tex']), [])
})

test('the note before the import names what LaTeX needs', () => {
  assert.equal(app.importNote({ name: 'a.TEX' }), 'import.noteLatex')
  assert.equal(app.importNote({ name: 'a.zip' }, 'x/main.tex'), 'import.noteLatexZip')
  assert.equal(app.importNote({ name: 'a.zip' }, 'x/a.md'), 'import.noteZip')
})

test('the last summaries survive a damaged value and a full storage', () => {
  const store = { value: null, full: false, getItem() { return this.value }, setItem(key, value) { if (this.full) throw new Error('full'); this.value = value } }
  const list = load(true, store)
  for (const damaged of [null, 'x', 'null', '{"a":1}', '5', '"text"', '[null,1,["a"],["b",{}]]']) {
    store.value = damaged
    assert.deepEqual(list.importStored(), [])
  }
  const issues = [{ code: 'comment', count: 1 }]
  list.keepImport('a', issues)
  store.full = true
  list.keepImport('b', issues)
  assert.deepEqual(list.importStored(), [['b', issues], ['a', issues]])
  store.full = false
  for (let i = 0; i < 30; i++) list.keepImport('c' + i, issues)
  assert.equal(JSON.parse(store.value).length, 20)
  assert.deepEqual(list.importStored()[0], ['c29', issues])
})

test('errors: a text for each code, a safe one for everything unexpected', () => {
  const coded = code => JSON.stringify({ detail: { code, message: 'x' } })
  assert.equal(app.importError(422, coded('too_complex')), 'import.tooComplex')
  assert.equal(app.importError(413, '{"detail":"Request body too large"}'), 'import.tooLarge')
  assert.equal(app.importError(401, '{"detail":"Sign in"}'), 'plain {"detail":"Sign in"}')
  assert.equal(app.importError(502, '<html>'), 'import.interrupted')
  assert.equal(app.importError(500, coded('constructor')), 'import.interrupted')
})
