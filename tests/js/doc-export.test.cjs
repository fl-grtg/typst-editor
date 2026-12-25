const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const source = fs.readFileSync('web/js/features/doc-export.js', 'utf8')
const app = new Function('window', `let importReady = true\n${source}\nreturn { EXPORT_ISSUES, EXPORT_ERRORS, exportIssues }`)({})
const read = path => fs.readFileSync('backend/' + path, 'utf8')

test('every issue code of the server has its text, and none is left over', () => {
  const issues = new Set([
    ...[...read('pandoc_export/main.lua').matchAll(/issue\('(\w+)'/g)].map(m => m[1]),
    ...[...read('convert_export.py').matchAll(/issues\["(\w+)"\]/g)].map(m => m[1]),
  ])
  assert.deepEqual(Object.keys(app.EXPORT_ISSUES).sort(), [...issues].sort())
  const known = read('pandoc.py') + read('convert_export.py') + read('services/doc_import.py')
  for (const code of Object.keys(app.EXPORT_ERRORS)) assert.ok(known.includes(`"${code}"`), code)
})

test('the list keeps its order, skips unknown codes and survives a missing header', () => {
  const header = JSON.stringify([{ code: 'script', count: 1 }, { code: 'picture', count: 2 }, { code: 'image', count: 3 }, { code: 'new_code', count: 1 }])
  assert.deepEqual(app.exportIssues(header), [
    { text: 'downloads.issueImage', count: 3 }, { text: 'downloads.issuePicture', count: 2 }, { text: 'downloads.issueScript', count: 0 },
  ])
  for (const none of [null, '', '[]', '<html>']) assert.deepEqual(app.exportIssues(none), [])
})
