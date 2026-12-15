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
  assert.equal(forms.length, 3)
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
  assert.deepEqual(ids, ['q', 'wsQ', 'modQ'])
})
