const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { pathToFileURL } = require('node:url')

const read = f => fs.readFileSync(f, 'utf8')
const fn = (src, head) => { const i = src.indexOf(head); assert.ok(i >= 0, head); return src.slice(i, src.indexOf('\n}', i) + 2) }
const source = read('web/js/features/drafts.js') + fn(read('web/js/00-imports.js'), 'function lsSet(')
  + read('web/js/features/zz-change-packages.js').match(/^function bytesToBase64\(.*$/m)[0]
const yjs = import(pathToFileURL(path.resolve('vendor', fs.readdirSync('vendor').find(f => /^yjs-[\d.]+-\w+\.js$/.test(f)))).href)
const DAY = 86400000, KEY = 'typst-pending-d'

async function setup({ quota = Infinity, stored = {} } = {}) { // `server` holds "Base."; the browser's room `mine` started from it
  const Y = await yjs, store = new Map(Object.entries(stored)), toasts = []
  const server = new Y.Doc(), mine = new Y.Doc()
  server.getText('typst').insert(0, 'Base.')
  Y.applyUpdate(mine, Y.encodeStateAsUpdate(server))
  const c = vm.createContext({ Y, user: 'ann', docId: 'd', ydoc: mine, ytext: mine.getText('typst'), mainEdited: true, openedTrashed: false,
    prov: { wsconnected: false, synced: false }, fileLive: null, navigator: { onLine: true }, addEventListener() {}, TextEncoder, Uint8Array, atob, btoa, t: k => k, toast: m => toasts.push(m),
    localStorage: { getItem: k => store.get(k) ?? null, removeItem: k => store.delete(k),
      setItem: (k, v) => { if (v.length > quota) throw Error('full'); store.set(k, v) } } })
  vm.runInContext(source, c)
  return { Y, c, server, mine, store, toasts, text: d => d.getText('typst').toString() }
}

test('a restored draft merges with what others typed meanwhile', async () => {
  const { Y, c, server, mine, store, text } = await setup()
  mine.getText('typst').insert(5, ' Mine.')
  assert.equal(c.stashMain(), true)
  server.getText('typst').insert(0, 'Theirs. ')
  const draft = c.draftFor(KEY, server, server.getText('typst'))
  Y.applyUpdate(server, c.draftBytes(draft))
  assert.equal(text(server), 'Theirs. Base. Mine.')
  assert.ok(store.has(KEY)) // stays until a later open finds it on the server
  assert.equal(c.draftFor(KEY, server, server.getText('typst')), null)
  assert.equal(store.has(KEY), false)
})

test('a draft the server already has is dropped even after others typed on', async () => {
  const { Y, c, server, mine, store } = await setup()
  mine.getText('typst').insert(5, ' Mine.')
  c.stashMain()
  Y.applyUpdate(server, Y.encodeStateAsUpdate(mine))
  server.getText('typst').insert(0, 'Theirs. ')
  assert.equal(c.draftFor(KEY, server, server.getText('typst')), null)
  assert.equal(store.has(KEY), false)
})

test('a second offline session adds to a draft nobody restored yet', async () => {
  const { Y, c, server, mine } = await setup()
  mine.getText('typst').insert(5, ' First.')
  c.stashMain()
  const next = new Y.Doc()
  Y.applyUpdate(next, Y.encodeStateAsUpdate(server))
  next.getText('typst').insert(0, 'Second. ')
  Object.assign(c, { ydoc: next, ytext: next.getText('typst') })
  c.stashMain()
  assert.equal(c.readDraft(KEY).c, 'Second. Base. First.')
})

test('a draft of a file that was recreated since is offered as text, never merged into the new one', async () => {
  const { Y, c, mine } = await setup()
  mine.getText('typst').insert(5, ' Mine.')
  c.stashMain()
  const other = new Y.Doc()
  other.getText('typst').insert(0, 'Base.')
  const draft = c.draftFor(KEY, other, other.getText('typst'))
  assert.deepEqual([draft.c, draft.update], ['Base. Mine.', undefined])
})

test('only text the server may lack is stashed', async () => {
  const { c, mine, store } = await setup()
  c.mainEdited = false
  c.stashMain()
  c.mainEdited = true
  c.prov = { wsconnected: true, synced: true, ws: { bufferedAmount: 0 } }
  c.stashMain()
  assert.equal(store.size, 0)
  c.navigator.onLine = false // the socket has not noticed yet
  c.stashMain()
  assert.equal(store.size, 1)
  store.clear()
  c.navigator.onLine = true
  c.prov.ws.bufferedAmount = 12 // typed, but still in the socket's buffer
  c.stashMain()
  assert.equal(store.size, 1)
  store.clear()
  c.prov.ws.bufferedAmount = 0
  mine.getText('typst').insert(0, 'ü'.repeat(100001)) // over 200 KB: the server refuses it although the socket is up
  c.stashMain()
  assert.equal(store.size, 1)
})

test('full storage keeps the text alone, never drops other drafts, and reports a draft it cannot keep', async () => {
  const { c, mine, store, toasts } = await setup({ quota: 60, stored: { 'typst-pending-other': 'x' } })
  mine.getText('typst').insert(5, ' Mine.')
  assert.equal(c.stashMain(), true)
  assert.deepEqual([c.readDraft(KEY).c, c.readDraft(KEY).update], ['Base. Mine.', undefined])
  mine.getText('typst').insert(0, 'x'.repeat(60))
  assert.equal(c.stashRooms(), false)
  assert.deepEqual(toasts, ['common.storageFull'])
  assert.ok(store.has('typst-pending-other'))
})

test('drafts wait 30 days, belong to their account, and a save only clears its own text', async () => {
  const at = (days, extra) => JSON.stringify({ t: Date.now() - days * DAY, c: 'Draft', ...extra })
  const { c, store } = await setup({ stored: { week: at(7), old: at(31), bob: at(0, { user: 'bob' }), broken: '{' } })
  assert.equal(c.readDraft('week').c, 'Draft')
  c.dropDraft('week', 'Something else')
  assert.ok(store.has('week'))
  c.dropDraft('week', 'Draft')
  for (const k of ['week', 'old', 'bob', 'broken']) assert.equal(c.readDraft(k), null)
  assert.deepEqual([...store.keys()], ['bob', 'broken'])
})
