const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const source = fs.readFileSync('web/js/features/doc-export.js', 'utf8')
const names = 'EXPORT_LOSSES, EXPORT_ERRORS, exportLosses'
function load(globals = {}) {
  const window = {}, buttons = {}, toasts = []
  const $ = id => buttons[id] ||= { classList: { toggle(name, on) { this[name] = on } }, setAttribute(name, value) { this[name] = value } }
  const all = { window, $, docId: 'd', docTitle: 'D', t: (key, params) => key + (params?.n ? ':' + params.n : params?.msg ? ':' + params.msg : ''), toast: (...args) => toasts.push(args), expServer: null, ...globals }
  const app = new Function(...Object.keys(all), `let importReady = true\n${source}\nreturn { ${names}, open(id) { docId = id } }`)(...Object.values(all))
  return { ...app, window, $, toasts }
}
const read = path => fs.readFileSync('backend/' + path, 'utf8')

test('every issue code of the server is a loss with a sentence or known to be fine', () => {
  const app = load()
  const issues = new Set([
    ...[...read('pandoc_export/main.lua').matchAll(/issue\('(\w+)'/g)].map(m => m[1]),
    ...[...read('convert_export.py').matchAll(/issues\["(\w+)"\]/g)].map(m => m[1]),
  ])
  const fine = ['picture', 'too_many_images'] // a drawing as a picture is no loss; pictures beyond the limit also count as image
  assert.deepEqual([...Object.keys(app.EXPORT_LOSSES), ...fine].sort(), [...issues].sort())
  const known = read('pandoc.py') + read('convert_export.py') + read('services/doc_import.py')
  for (const code of Object.keys(app.EXPORT_ERRORS)) assert.ok(known.includes(`"${code}"`), code)
})

test('only losses are named, in a fixed order; a drawing as a picture is none', () => {
  const { exportLosses } = load()
  const header = issues => JSON.stringify(Object.entries(issues).map(([code, count]) => ({ code, count })))
  assert.deepEqual(exportLosses(header({ script: 1, picture: 2, image: 3, new_code: 1 })), ['downloads.lostImages:3', 'downloads.lostCharacters:1'])
  assert.deepEqual(exportLosses(header({ image: 1 })), ['downloads.lostImage:1'])
  for (const none of [null, '', '[]', '<html>', header({ picture: 4 })]) assert.deepEqual(exportLosses(none), [])
})

test('one export at a time, with one message for all losses', async () => {
  let finish, calls = 0
  const app = load({ expServer: () => { calls++; return new Promise(r => { finish = r }) } })
  const first = app.window.exportAs('docx')
  await app.window.exportAs('tex')
  assert.equal(calls, 1)
  for (const id of ['exportBtn', 'mobileExport']) { assert.equal(app.$(id).classList.exporting, true); assert.equal(app.$(id)['aria-busy'], 'true') }
  finish('[{"code":"image","count":1},{"code":"formula","count":2}]'); await first
  assert.equal(app.toasts.length, 1)
  assert.equal(app.toasts[0][0].description, 'downloads.lostImage:1 downloads.lostFormulas:2')
  assert.equal(app.$('exportBtn').classList.exporting, false)
  const second = app.window.exportAs('tex'); finish('[]'); await second
  assert.equal(app.toasts.length, 1) // nothing to say
})

test('an error offers a new try, like the other exports', async () => {
  let fail = true
  const exported = []
  const app = load({ expServer: async (fmt, o) => { exported.push(o.doc); if (fail) throw new Error('x'); return '[{"code":"formula","count":1}]' } })
  await app.window.exportAs('docx')
  const [text, retry] = app.toasts[0]
  assert.equal(text, 'downloads.expServerFail:x'); assert.equal(app.window.exportRunning, false)
  app.open('other'); fail = false; await retry() // the document that failed, by its name
  assert.deepEqual(exported, ['d', 'd'])
  assert.equal(app.toasts[1][0].description, 'D: downloads.lostFormulas:1')
})
