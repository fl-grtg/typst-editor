const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const read = f => fs.readFileSync(f, 'utf8')
const between = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); return src.slice(i, j < 0 ? src.length : j) }
const login = read('web/js/96-login-actions.js')
const docs = read('web/js/60-docs.js')
const fn = (src, head) => { const i = src.indexOf(head); assert.ok(i >= 0, head); return src.slice(i, src.indexOf('\n}', i) + 2) } // a top-level function up to its closing brace

test('closing a live tab never force-saves its Yjs snapshot over the room', () => {
  const calls = [], handlers = {}
  const c = vm.createContext({ handlers, fetch: (url, o) => calls.push([url, o]), addEventListener: (ev, fn) => { handlers[ev] = fn },
    prov: { wsconnected: true }, synced: true, ydoc: {}, ytext: { toString: () => 'live text' }, docId: 'd1', docRole: 'owner', openedTrashed: false,
    tplName: '', tplDirty: false, tabDirty: false, activeFile: '', fileLive: null, localStorage: { removeItem() {} }, lsSet() {},
    $: () => ({ textContent: 'Saving…' }), t: k => k })
  vm.runInContext(between(login, "addEventListener('pagehide'", 'function oidcErrMsg'), c)
  handlers.pagehide()
  assert.deepEqual(calls, [])
})

test('an explicit save never escalates a 409 to force on its own; the retry stays bound to its document', async () => {
  const posts = [], toasts = []
  const c = vm.createContext({ window: {}, docId: 'd1', tplName: '', activeFile: '', synced: true, docRole: 'owner', ytext: { toString: () => 'x' },
    prov: { wsconnected: true }, navigator: { onLine: true }, saveT: 0, tplT: 0, clearTimeout() {}, wsLive: () => true, t: k => k,
    $: () => ({}), toast: (msg, fn) => toasts.push(fn),
    api: async (m, u, body) => { posts.push(body); const e = new Error('conflict'); e.status = 409; throw e } })
  vm.runInContext(fn(docs, 'async function saveNow('), c)
  await c.saveNow(false, false)
  assert.equal(posts.length, 1)
  assert.equal(posts[0].force, undefined)
  vm.runInContext("docId = 'd2'", c)
  toasts[0]()
  assert.equal(posts.length, 1) // another document is open now: the stale retry does nothing
})
