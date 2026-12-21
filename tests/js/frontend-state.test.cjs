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
  vm.runInContext(between(docs, 'let mainDirty', 'let connT') + between(login, "addEventListener('pagehide'", 'function oidcErrMsg'), c)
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
  const same = vm.runInContext(files.split('\n').find(l => l.startsWith('const uploadHere')) + '\nuploadHere', c)()
  assert.equal(same(), true)
  c.activeFile = 'm.typ'; assert.equal(same(), false)
  c.activeFile = ''; c.docId = 'B'; c.openN = 2; assert.equal(same(), false)
  c.docId = 'A'; c.window.changeSession = {}; assert.equal(same(), false)
})

const inbox = read('web/js/features/inbox.js')
const inboxCtx = extra => {
  const posts = []
  const c = vm.createContext({ posts, window: {}, pvJumpSeq: 0, docId: 'cur', docProject: 'p0', activeFile: '', hidePops() {}, loadInbox() {}, toast() {}, t: k => k,
    lastOwn: [{ id: 'd1', project_id: 'p1' }], lastShared: [], api: async (m, u) => { if (m === 'POST') posts.push(u); return { base: 's', snapshots: [] } },
    openChanges: async () => {}, ...extra })
  vm.runInContext(fn(inbox, 'async function inboxLeaveSession(') + fn(inbox, 'async function goInbox(') + fn(inbox, 'async function openProjectChanges('), c)
  return c
}

test('an inbox click marks the notification read only when its destination opened', async () => {
  const stay = inboxCtx({ openDoc: async () => {} }) // a draft prompt answered with Stay: nothing opens
  await stay.goInbox({ id: 'n1', type: 'mention', doc_id: 'd1', project_id: 'p1', ref: 'c1' })
  assert.deepEqual(stay.posts, [])
  const session = inboxCtx({ window: { changeSession: {} }, endChangeSession: async () => false, openDoc: async () => { throw new Error('must not open') } })
  await session.goInbox({ id: 'n2', type: 'changes', project_id: 'p1' })
  assert.deepEqual(session.posts, []) // declined leaving the session: no dialog, no read, no seen
  const ok = inboxCtx({ openDoc: async id => { ok.docId = id; ok.docProject = 'p1' } })
  await ok.goInbox({ id: 'n3', type: 'share', doc_id: 'd1', project_id: 'p1' })
  assert.deepEqual(ok.posts, ['/api/notifications/n3/read'])
})

test('the latest project or PDF comment wins even when the chapter GET finishes last', async () => {
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  const shown = [], chapter = 'chapter.typ', first = { id: 'a', path: chapter, a: 0, b: 4 }
  const c = inboxCtx({ activeFile: chapter, fileLive: { comments: pending }, tabSeq: 1,
    threads: [first, { id: 'b', path: chapter }], commentPackage: () => '', loadComments: async () => {},
    pvHideCommentHover() {}, pvPaperMatches: () => true, pvHasCommentDraft: () => false,
    jumpThread: th => shown.push(th.id), threadEditorRange: () => ({ from: 0, to: 4 }), pvSelectSource() {},
    cm: { state: { doc: { lineAt: () => ({ number: 1 }) } } }, openPop: (_, __, ___, id) => shown.push(id) })
  vm.runInContext(fn(read('web/js/features/preview-editor.js'), 'async function pvShowThread('), c)
  const opening = c.pvShowThread({ th: first, r: { startContainer: { isConnected: true } } })
  await c.goInbox({ type: 'comment', doc_id: 'cur', ref: 'b', path: chapter, is_read: true })
  finish()
  await opening
  assert.deepEqual(shown, ['b'])
})

const zz = read('web/js/features/zz-change-packages.js')

test('a proposal fetched for project A never starts a session in project B', async () => {
  const calls = []
  const c = vm.createContext({ docProject: 'B', openedTrashed: false, window: {}, sessionStarting: false, synced: true, api: async u => calls.push(u) })
  vm.runInContext(fn(zz, 'async function startChangeSession('), c)
  assert.equal(await c.startChangeSession({ id: 'p1', files: [] }, 'A'), undefined)
  assert.deepEqual(calls, [])
})

test('proposal navigation follows click order, not the order the preflights answer', async () => {
  const opened = [], pending = {}
  const c = vm.createContext({ window: { changeSession: { project: 'p' } }, opened,
    openDoc: async id => opened.push(id), sessionActivate: async () => {}, endChangeSession: async () => true,
    api: (m, u) => new Promise(r => { pending[u.split('/').pop()] = () => r({ project_id: 'p' }) }) })
  vm.runInContext(between(zz, 'const sessionOriginalOpenDoc', 'const sessionOriginalOpenTpl'), c)
  const a = c.openDoc('A'), b = c.openDoc('B')
  pending.B(); await b
  pending.A(); await a
  assert.deepEqual(opened, ['B'])
})

test('the document stash restore only writes into the document editor', () => {
  const src = docs.slice(docs.indexOf("toast(t('docs.stashFound'), async"), docs.indexOf("toast(t('docs.stashRestored'))"))
  assert.match(src, /activeFile && !await switchTab\(''\)/)
  assert.match(src, /activeFile \|\| window\.changeSession \|\| window\.suggestionDraft\) return/)
})

test('a module stash never lands in a proposal that shows the same path', () => {
  const toasts = [], saves = []
  const c = vm.createContext({ activeFile: 'a.typ', docId: 'd', tabSeq: 1, openN: 1, window: { changeSession: {} }, tabDirty: false, Date, getT: () => 'server',
    localStorage: { getItem: () => JSON.stringify({ t: Date.now(), c: 'server plus' }), removeItem() {} }, toast: (m, fn) => toasts.push(fn), t: k => k,
    fileStashKey: (d, k) => d + k, setT() { saves.push('setT') }, queueFileSave() { saves.push('save') }, queueRender() {} })
  vm.runInContext(fn(files, 'function offerFileStash('), c)
  c.offerFileStash('d', 'a.typ')
  toasts[0]()
  assert.deepEqual(saves, [])
})

test('a save conflict that answers after another document opened offers nothing for it', async () => {
  const toasts = [], save = { textContent: '' }
  let reject
  const c = vm.createContext({ window: {}, docId: 'A', tplName: '', activeFile: '', synced: true, docRole: 'owner', ytext: { toString: () => 'x' },
    prov: { wsconnected: true }, navigator: { onLine: true }, saveT: 0, tplT: 0, clearTimeout() {}, wsLive: () => true, t: k => k,
    $: () => save, toast: (msg, fn) => toasts.push(fn),
    api: () => new Promise((_, r) => { reject = r }) })
  vm.runInContext(fn(docs, 'async function saveNow('), c)
  const run = c.saveNow(false, false)
  vm.runInContext("docId = 'B'; prov = { wsconnected: true }", c)
  reject(Object.assign(new Error('conflict'), { status: 409 }))
  await run
  assert.deepEqual(toasts, [])
  assert.equal(save.textContent, '')
})

test('a proposal notification stays unread when its proposal did not open', async () => {
  const declined = inboxCtx({ openTopPackage: async () => false, docProject: 'p1' })
  await declined.goInbox({ id: 'n4', type: 'proposal', project_id: 'p1', ref: 'pkg' })
  assert.deepEqual(declined.posts, [])
  const opened = inboxCtx({ openTopPackage: async () => true })
  await opened.goInbox({ id: 'n5', type: 'proposal', project_id: 'p1', ref: 'pkg' })
  assert.deepEqual(opened.posts, ['/api/notifications/n5/read'])
})

test('closing a connected tab stashes text the socket has not sent yet', () => {
  const stash = {}, handlers = {}
  const c = vm.createContext({ handlers, fetch() {}, addEventListener: (ev, fn) => { handlers[ev] = fn },
    user: 'alice', Y: { encodeStateAsUpdate: () => [1] }, bytesToBase64: () => 'AQ==',
    prov: { wsconnected: true, ws: { bufferedAmount: 12 } }, synced: true, ydoc: {}, ytext: { toString: () => 'last words' }, docId: 'd1', docRole: 'owner', openedTrashed: false,
    tplName: '', tplDirty: false, tabDirty: false, activeFile: '', fileLive: null, localStorage: { getItem() { return null } }, lsSet: (k, v) => { stash[k] = JSON.parse(v).c; return true },
    $: () => ({ textContent: 'docs.saved' }), t: k => k })
  vm.runInContext(between(docs, 'let mainDirty', 'let connT') + between(login, 'const unsafeState', 'function oidcErrMsg'), c)
  handlers.pagehide()
  assert.deepEqual(stash, { 'typst-pending-d1': 'last words' })
  c.prov.ws.bufferedAmount = 0
  c.docRole = 'reviewer'
  c.activeFile = 'chapter.typ'
  c.ytext.toString = () => ''
  vm.runInContext('mainDirty = true', c)
  assert.equal(vm.runInContext('unsafeState()', c), true)
  handlers.pagehide()
  assert.equal(stash['typst-pending-d1'], '') // deleting the whole main document is also an edit
})

test('an older GET cannot confirm an undo, and pagehide preserves two independent drafts', async () => {
  const entries = new Map(), key = 'typst-pending-d'
  const c = vm.createContext({ docId: 'd', docRole: 'owner', user: 'alice', prov: { synced: true },
    ytext: { toString: () => c.text }, text: 'B', openedTrashed: false, ydoc: {}, Y: { encodeStateAsUpdate() {} },
    bytesToBase64: () => 'large', localStorage: { get length() { return entries.size }, key: i => [...entries.keys()][i], getItem: k => entries.get(k) },
    lsSet: (k, v) => { if (JSON.parse(v).update) return false; entries.set(k, v); return true },
    api: async () => ({ content: 'A' }), paintConn() {} })
  vm.runInContext(between(docs, 'let mainDirty', 'let connT') + 'mainDirty = true', c)
  const checked = c.confirmMain()
  c.text = 'A'
  vm.runInContext('mainRevision++', c)
  await checked
  assert.equal(vm.runInContext('mainDirty', c), true)
  c.text = 'B'
  assert.equal(c.stashMain(true), true)
  vm.runInContext('mainPending = null', c)
  c.text = 'C'
  assert.equal(c.stashMain(true), true)
  assert.equal(entries.size, 2)
  assert.deepEqual(Array.from(c.mainDrafts('d'), s => s.draft.c), ['C', 'B'])
  assert.equal(JSON.parse(entries.get(key)).c, 'B') // the unclaimed draft was never overwritten
  vm.runInContext('mainPending = null', c)
  c.text = 'D'
  assert.equal(c.stashMain(true), true)
  assert.deepEqual(Array.from(c.mainDrafts('d'), s => s.draft.c), ['D', 'C', 'B'])
})

test('a shorter second draft fits without first duplicating the unclaimed one', async () => {
  const key = 'typst-pending-d', first = JSON.stringify({ t: 1, user: 'alice', c: 'B'.repeat(500) })
  const entries = new Map([[key, first]])
  const c = vm.createContext({ docId: 'd', docRole: 'owner', user: 'alice', prov: { synced: true },
    ytext: { toString: () => c.text }, text: 'C', openedTrashed: false, ydoc: {}, Y: { encodeStateAsUpdate() {} },
    bytesToBase64: () => 'x'.repeat(900), paintConn() {}, api: async () => ({ content: c.text }),
    localStorage: { getItem: k => entries.get(k), removeItem: k => entries.delete(k) },
    lsSet(k, v) {
      const size = [...entries.values()].reduce((a, b) => a + b.length, 0) - (entries.get(k)?.length || 0)
      if (size + v.length > first.length + 100) return false
      entries.set(k, v)
      return true
    } })
  vm.runInContext(between(docs, 'let mainDirty', 'let connT') + 'mainDirty = true', c)
  assert.equal(c.stashMain(), false)
  assert.equal(c.stashMain(true), true)
  c.text = 'C edited'
  assert.equal(c.stashMain(true), true)
  assert.equal(c.mainDrafts('d')[0].draft.c, c.text)
  assert.equal(entries.get(key), first)
  await c.confirmMain()
  assert.equal(entries.size, 1)
  assert.equal(c.mainDrafts('d')[0].raw, first)
})

test('only matching persisted text from the same room releases the offline warning', async () => {
  const c = vm.createContext({ docId: 'd', docRole: 'editor', prov: { synced: true }, ytext: { toString: () => 'ABC' },
    user: 'alice', paintConn() {}, localStorage: { getItem() { return null } } })
  vm.runInContext(between(docs, 'let mainDirty', 'let connT') + 'mainDirty = true', c)
  for (const [role, content, reopen] of [['reviewer', 'ABC'], ['editor', 'AB'], ['editor', 'ABC', true], ['editor', 'ABC']]) {
    c.api = async () => ({ content, role })
    const checked = c.confirmMain()
    if (reopen) c.prov = { synced: true }
    await checked
    assert.equal(vm.runInContext('mainDirty', c), !!reopen || role === 'reviewer' || content !== 'ABC')
  }
})

const live = read('web/js/features/file-live.js')
const liveCtx = extra => {
  const stash = {}, handlers = {}, save = { textContent: '' }
  const prov = { wsconnected: true, on: (ev, fn) => { handlers[ev] = fn }, awareness: { on() {} }, destroy() {} }
  const c = vm.createContext({ stash, handlers, save, user: 'alice', TEXT_EXT: /\.typ$/, docProject: 'p', docId: 'd', activeFile: 'a.typ', window: {}, fileLive: null, mainThreads: null,
    location: { protocol: 'http:', host: 'h' }, setTimeout: () => 0, clearTimeout() {}, t: k => k, $: () => save, text: 'abc',
    Y: { Doc: class { getText() { return { observe() {}, toString: () => c.text } } destroy() {} } }, WebsocketProvider: function () { return prov },
    yPush() {}, getT: () => c.text, renderPeers() {}, closePop() {}, loadComments: async () => {}, lsSet: (k, v) => { stash[k] = JSON.parse(v).c },
    fileStashKey: (d, k) => d + '/' + k, ...extra })
  vm.runInContext(fn(files, 'function clearFileStash(') + live, c)
  return { c, prov, handlers, save, stash }
}

test('typing in a live module while its room is down marks it unsaved and stashes it before the room is dropped', async () => {
  const { c, prov, handlers, save, stash } = liveCtx()
  const opened = c.openFileLive('a.typ')
  handlers.synced(true)
  c.fileLive = await opened
  assert.equal(c.fileLive.ytext.toString(), 'abc')
  prov.wsconnected = false
  c.text = 'abc offline'
  c.fileLocal(null, 3)
  assert.equal(c.fileLive.dirty, true)
  assert.equal(save.textContent, 'docs.offlineRetry')
  c.closeFileLive() // tab switch while offline
  assert.deepEqual({ ...stash }, { 'd/a.typ': 'abc offline' })
})

test('a live file keeps the last online edit when the socket drops before acknowledgement', async () => {
  const { c, prov, handlers, stash } = liveCtx({ navigator: { onLine: true } })
  const opened = c.openFileLive('a.typ')
  prov.synced = true
  handlers.synced(true)
  c.fileLive = await opened
  c.text = 'abc last edit'
  c.fileLocal(null, 3)
  prov.wsconnected = prov.synced = false
  handlers['connection-close']({ code: 4409 })
  c.closeFileLive()
  assert.deepEqual(stash, { 'd/a.typ': 'abc last edit' })
})

test('a live module waits for the server to reflect offline typing before releasing its draft', async () => {
  const { c, prov, handlers, save, stash } = liveCtx({ tabCanEdit: () => true, fileRead: async () => ({ text: 'old' }) })
  const opened = c.openFileLive('a.typ'); handlers.synced(true); c.fileLive = await opened
  prov.wsconnected = false; c.fileLocal(null, 3)
  handlers.synced(false); prov.wsconnected = prov.synced = true; handlers.synced(true)
  await c.confirmFileLive(c.fileLive)
  assert.equal(c.fileLive.dirty, true)
  c.fileRead = async () => ({ text: c.text, version: 'live' })
  c.api = async () => ({ files: [{ path: 'a.typ', version: 'disk' }] })
  await c.confirmFileLive(c.fileLive)
  assert.equal(c.fileLive.dirty, true)
  c.api = async () => ({ files: [{ path: 'a.typ', version: 'live' }] })
  const pending = c.confirmFileLive(c.fileLive)
  c.fileLive.revision++
  await pending
  assert.equal(c.fileLive.dirty, true)
  await c.confirmFileLive(c.fileLive)
  assert.equal(c.fileLive.dirty, false)
  assert.equal(save.textContent, 'docs.saved')
  c.closeFileLive()
  assert.deepEqual({ ...stash }, {})
})

test('a tab switch waits for the current live edit to reach disk, including edits during the flush', async () => {
  const { c, prov, handlers } = liveCtx({ tabCanEdit: () => true, navigator: { onLine: true },
    tabSaveFlight: null, tabDirty: false, fileUrl: path => '/files/' + path })
  vm.runInContext(fn(files, 'async function flushTab('), c)
  const opened = c.openFileLive('a.typ')
  prov.synced = true
  handlers.synced(true)
  c.fileLive = await opened
  c.fileLocal(null, 3)
  c.api = async () => { throw new Error('quota') }
  assert.equal(await c.flushTab(true), false)
  c.api = async () => ({ text: 'older' })
  assert.equal(await c.flushTab(true), false)
  c.api = async () => ({ text: c.text })
  const pending = c.flushTab(true)
  c.text += '!'
  c.fileLocal(null, 3)
  assert.equal(await pending, false)
  assert.equal(c.fileLive.dirty, true)
  assert.equal(await c.flushTab(true), true)
  assert.equal(c.fileLive.dirty, false)
})

test('restoring a module stash is a normal editor edit (the live room gets it), never a REST save around the room', async () => {
  const dispatched = [], toasts = []
  const raw = JSON.stringify({ t: Date.now(), c: 'server plus', base: 'server' })
  const c = vm.createContext({ activeFile: 'a.typ', docId: 'd', window: {}, tabDirty: false, text: 'server', Date, tabSeq: 1, openN: 1, tabCanEdit: () => true,
    fileLive: {}, $: () => ({}),
    localStorage: { getItem: () => raw, removeItem() {} },
    getT: () => c.text, liveTab: () => true, toast: (m, fn) => toasts.push(fn), t: k => k, fileStashKey: (d, k) => d + k,
    cm: { dispatch: tr => dispatched.push(tr) }, queueFileSave: () => { throw new Error('no REST save for a live tab') } })
  vm.runInContext(read('web/js/40-editor-sync.js').split('const deltaMap')[0] + fn(files, 'function offerFileStash('), c)
  c.offerFileStash('d', 'a.typ')
  await toasts[0]()
  assert.deepEqual(JSON.parse(JSON.stringify(dispatched)), [{ changes: { from: 6, to: 6, insert: ' plus' } }])
  assert.equal(c.tabDirty, false)
  c.window.changeSession = {} // a proposal shows this path now: the stash must not land in it
  await toasts[0]()
  assert.equal(dispatched.length, 1)
})

test('anchor shifts retry on reconnect and a late acknowledgement keeps the latest move', async () => {
  const posts = [], tick = () => new Promise(resolve => setImmediate(resolve))
  const c = vm.createContext({ docId: 'A', user: 'alice', commentsSeq: 0, navigator: { onLine: false }, window: {},
    setTimeout() {}, clearTimeout() {}, console: { warn() {} },
    api: (_, url, body) => new Promise((resolve, reject) => posts.push({ url, body, resolve, reject })),
  })
  vm.runInContext(between(read('web/js/30-highlight-theme.js'), 'let anchorT', 'function commentReplacement'), c)
  c.dirtyAnchor({ id: 'one', anchor: 2, anchor_range: 'b' }, 'a')
  c.flushAnchors()
  assert.equal(posts.length, 0)
  c.navigator.onLine = true
  c.flushAnchors()
  posts[0].reject(new TypeError('offline'))
  await tick()
  c.flushAnchors()
  c.dirtyAnchor({ id: 'one', anchor: 3, anchor_range: 'c' }, 'b')
  c.flushAnchors()
  assert.equal(posts.length, 2)
  posts[1].resolve()
  await tick()
  c.docId = 'B'
  c.flushAnchors()
  assert.equal(posts[2].url, '/api/docs/A/comments/one/anchor')
  assert.deepEqual({ ...posts[2].body }, { anchor: 3, anchor_range: 'c', previous_range: 'b' })
  posts[2].resolve()
  await tick()
  c.flushAnchors()
  assert.equal(posts.length, 3)
})

test('a lost anchor reply must not skip a committed intermediate range', async () => {
  for (const committed of [true, false]) {
    let stored = 'a', calls = 0
    const c = vm.createContext({ docId: 'A', user: 'alice', commentsSeq: 0, navigator: { onLine: true }, window: {},
      setTimeout() {}, clearTimeout() {}, console: { warn() {} },
      api: async (_, url, body) => {
        if ((calls || committed) && stored === body.previous_range) stored = body.anchor_range
        if (!calls++) throw new TypeError('reply lost')
      },
    })
    vm.runInContext(between(read('web/js/30-highlight-theme.js'), 'let anchorT', 'function commentReplacement'), c)
    const poll = async () => { c.flushAnchors(); await new Promise(resolve => setImmediate(resolve)) }
    c.dirtyAnchor({ id: 'one', anchor: 2, anchor_range: 'b' }, 'a')
    await poll()
    c.dirtyAnchor({ id: 'one', anchor: 3, anchor_range: 'c' }, 'b')
    await poll()
    assert.equal(stored, 'c')
  }
})

const sync = read('web/js/40-editor-sync.js')

test('a delayed PDF click follows an unchanged passage, not its old offset', async () => {
  const map = read('web/js/89-sync-map.js'), source = read('web/js/89-sync-source.js')
  const key = 'chapter.typ'
  for (const [text, next, at] of [['Target', 'Before\nTarget', 2], ['Target', 'Target after', 2], ['Target', 'Deleted', 2],
    ['Target', 'Tarif\nTarget', 2], ['#image("a.png")', '#image("new.png")\n#image("a.png")', 1]]) {
    const c = vm.createContext({ docId: 'd', openN: 1, activeFile: '', pvHasCommentDraft: () => false,
      pvSrcList: () => [{ key, text }], getT: () => next, cm: { state: { doc: next } },
      posOfLine: () => 0, switchTab: async () => { c.activeFile = key; return true }, jumpPos: at => { c.at = at },
    })
    vm.runInContext(sync.split('const deltaMap')[0] + between(map, 'function smLineStart', 'function smGroup') +
      between(map, 'let pvJumpSeq', 'async function smClick(') + fn(source, 'async function pvJumpSrc('), c)
    for (const jump of [c.smGo, c.pvJumpSrc]) {
      c.activeFile = ''; c.at = null
      await jump({ key, at, line: 1 }, at)
      assert.equal(c.at, next === 'Deleted' ? null : next.indexOf(text) + at, next)
    }
  }
})

test('a peer edit to the main room in proposal mode moves the document comments, not the module ones', () => {
  const seen = []
  const c = vm.createContext({ window: { changeSession: {} }, shadow: 'abc', ytext: { toString: () => 'xabc' }, synced: true,
    threads: [{ id: 'module' }], mainThreads: [{ id: 'main' }], queueContentRefresh() {}, sessionRemote() {}, refreshHl() {}, queueRender() {},
    mapThreads: () => seen.push(c.threads[0].id) })
  vm.runInContext(sync.split('function setYText')[0] + fn(sync, 'function pullRemote(') + fn(live, 'function withMainThreads('), c)
  c.pullRemote({ delta: [{ insert: 'x' }] })
  assert.deepEqual(seen, ['main'])
  assert.equal(c.threads[0].id, 'module')
})

test('a tab switch keeps the old room until it commits, and a click back on the shown tab cancels it', async () => {
  const src = fn(files, 'async function switchTab(')
  const order = []
  let release
  const room = { path: 'b.typ', ytext: { toString: () => 'B live' }, shadow: '' }
  const c = vm.createContext({ window: {}, navigator: { onLine: true }, docId: 'd', openN: 1, tabSeq: 0, activeFile: 'a.typ', tabDirty: false, fileT: 0, lastFiles: [{ path: 'b.typ' }],
    TEXT_EXT: /\.typ$/, fileLive: { path: 'a.typ' }, lastMedia: '', clearTimeout() {}, flushTab: async () => true, tabSaveState() {}, saveDocScroll() {},
    loadProjectFiles: async () => {}, canFileLive: () => true, openFileLive: () => new Promise(r => { release = () => r(room) }),
    closeFileLive: () => order.push('close'), dropFileLive: r => order.push('drop ' + r.path), setT() { order.push('setT') } })
  vm.runInContext(src, c)
  const pending = c.switchTab('b.typ')
  await new Promise(r => setTimeout(r))
  assert.equal(c.fileLive.path, 'a.typ') // a stays live while b loads
  assert.equal(await c.switchTab('a.typ'), true)
  release()
  assert.equal(await pending, false)
  assert.deepEqual(order, ['drop b.typ']) // only the canceled request's own room goes; a's room is untouched
  assert.equal(c.activeFile, 'a.typ')

  // Clearing a preview selection does not start another tab switch or advance tabSeq.
  let selected = true
  const preview = c.switchTab('b.typ', false, false, () => selected)
  await new Promise(r => setTimeout(r))
  selected = false
  release()
  assert.equal(await preview, false)
  assert.deepEqual(order, ['drop b.typ', 'drop b.typ'])
  assert.equal(c.fileLive.path, 'a.typ')
  assert.equal(c.activeFile, 'a.typ')

  const map = read('web/js/89-sync-map.js'), source = read('web/js/89-sync-source.js')
  c.pvSrcList = () => [{ key: 'b.typ', text: 'B live' }]
  c.posOfLine = () => 0
  vm.runInContext(between(map, 'let pvJumpSeq', 'async function smClick(') + fn(source, 'async function pvJumpSrc('), c)
  for (const jump of [c.smGo, c.pvJumpSrc]) {
    let reply = ''
    c.pvHasCommentDraft = () => !!reply
    const click = jump({ key: 'b.typ', at: 0, line: 1 })
    await new Promise(r => setImmediate(r))
    reply = 'Keep this'
    release()
    assert.equal(await click, false)
    assert.equal(c.fileLive.path, 'a.typ')
    assert.equal(order.at(-1), 'drop b.typ')
  }
})
