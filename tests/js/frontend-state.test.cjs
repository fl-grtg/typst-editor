const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const read = f => fs.readFileSync(f, 'utf8')
const between = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); return src.slice(i, j < 0 ? src.length : j) }
const login = read('web/js/96-login-actions.js')
const docs = read('web/js/60-docs.js')
const files = read('web/js/80-files-images.js')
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

const preview = read('web/js/50-preview.js')
const pvCtx = (files, fetch) => {
  const c = vm.createContext({ docId: 'doc', docProject: 'p', openN: 1, docMain: () => '/__doc__.typ', fileUrl: p => p, renderMediaChips() {}, queueTabs() {},
    updateProjectFontMeta() {}, lastMedia: '', docResReadonly: false, tabSig: '', console: { warn() {} }, filesDirty: false, filesAt: Date.now(), FILES_TTL: 15000,
    lastFiles: files, fileCache: new Map(), activeFile: '', tabDirty: false, fetch, api: async () => ({ files }), pvFileSig: n => n, pvBibSig: '', bibKeys: [],
    TextDecoder, Uint8Array, liveTab: () => false, t: (_k, a) => a.name, setTimeout: f => f() })
  vm.runInContext(between(preview, 'async function pvFiles()', 'async function shadowAll('), c)
  return c
}

test('a preview fetch never overwrites bytes written while it was in flight', async () => {
  let answer
  const c = pvCtx([{ path: 'm.typ', version: 'v1' }], () => new Promise(r => { answer = r }))
  const run = c.pvFiles()
  await new Promise(r => setImmediate(r))
  const live = { version: 'v1', bytes: new Uint8Array([9]) }
  c.fileCache.set('m.typ', live) // the live module text arrived meanwhile
  answer({ ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer })
  await run
  assert.equal(c.fileCache.get('m.typ'), live)
})

test('a late 404 from a reopened document does not evict a file from the current list', async () => {
  let answer
  const files = [{ path: 'x.typ', version: 'v1' }]
  const c = pvCtx(files, () => answer ? Promise.resolve({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) }) : new Promise(r => { answer = r }))
  const run = c.pvFiles()
  await new Promise(r => setImmediate(r))
  c.openN = 2 // navigation while the request ran
  c.api = async () => { throw new Error('offline') } // the list refresh cannot heal it
  answer({ ok: false, status: 404 })
  await run
  assert.deepEqual(c.lastFiles.map(f => f.path), ['x.typ'])
})

test('a finished upload only inserts where it was started', () => {
  const c = vm.createContext({ docId: 'A', openN: 1, activeFile: '', window: {} })
  const same = vm.runInContext(files.split('\n').find(l => l.startsWith('const uploadHere')) + ';uploadHere', c)()
  assert.equal(same(), true)
  c.activeFile = 'm.typ'; assert.equal(same(), false)
  c.activeFile = ''; c.docId = 'B'; c.openN = 2; assert.equal(same(), false)
  c.docId = 'A'; c.window.changeSession = {}; assert.equal(same(), false)
})
