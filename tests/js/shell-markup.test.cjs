const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')

test('the preview toolbar keeps both toggles and the zoom group', () => {
  const html = fs.readFileSync('web/index.shell.html', 'utf8')
  let at = -1
  for (const id of ['followBtn', 'syncBtn', 'zMinus', 'zoomV', 'zPlus', 'fitBtn']) {
    const i = html.indexOf(`id="${id}"`)
    assert.ok(i > at, `${id} is missing or out of order in the preview toolbar`)
    at = i
  }
})

test('sidebar search inputs are isolated search forms disabled until login', () => {
  const html = fs.readFileSync('web/index.shell.html', 'utf8')
  const forms = [...html.matchAll(/<form\b[^>]*class="sideSearch"[^>]*>([\s\S]*?)<\/form>/g)]
  assert.equal(forms.length, 5)
  const ids = []
  for (const [open, body] of forms) {
    assert.match(open, /\brole="search"/)
    assert.match(open, /\bautocomplete="off"/)
    const input = body.match(/<input\b[^>]*>/)?.[0] || ''
    assert.match(input, /\btype="search"/)
    assert.match(input, /\bname="[^"]*search[^"]*"/)
    assert.match(input, /\bautocomplete="off"/)
    assert.match(input, /\bdisabled\b/)
    ids.push(input.match(/\bid="([^"]+)"/)?.[1])
  }
  assert.deepEqual(ids, ['q', 'wsQ', 'reviewQ', 'srcQ', 'modQ'])
})

test('static non-login inputs opt out of password-manager autofill and start disabled', () => {
  const html = fs.readFileSync('web/index.shell.html', 'utf8')
  for (const id of ['q', 'wsQ', 'reviewQ', 'srcQ', 'modQ', 'fQ', 'fR', 'mInp']) {
    const tag = html.match(new RegExp(`<input\\b[^>]*\\bid="${id}"[^>]*>`))?.[0] || ''
    assert.ok(tag, `missing input #${id}`)
    assert.match(tag, /\bautocomplete="off"/)
    assert.match(tag, /\bdata-lpignore="true"/)
    assert.match(tag, /\bdata-1p-ignore="true"/)
    assert.match(tag, /\bdata-bwignore="true"/)
    assert.match(tag, /\bdisabled\b/)
  }
})
