// --- Live module files: a text file tab joins that file's own Yjs room, so everybody in the project types into the same module at once ---
const FILE_LIVE_WAIT = 5000 // ms until a tab falls back to the plain file (offline, no access)
function fileRoomName(project, path) { return 'file/' + project + '/' + path.split('/').map(encodeURIComponent).join('/') }
function canFileLive(path) { return TEXT_EXT.test(path) && !!docProject && !openedTrashed && !window.changeSession && !path.startsWith('@') }
function liveTab(path) { return !!fileLive && fileLive.synced && fileLive.path === path && activeFile === path && !window.changeSession }
function closeFileLive() {
  const f = fileLive
  if (!f) return
  // Before the first successful GET, [] is a placeholder, not an empty chapter.
  if (mainThreads !== null && lastC) {
    const ranges = new Map(threads.map(th => [th.id, { a: th.a, b: th.b, anchor: th.anchor_range }]))
    pvFileAnchors.set(f.path, { text: f.shadow, ranges })
  }
  fileLive = null
  stashFileLive(f)
  leaveFileComments()
  dropFileLive(f)
  renderPeers()
}
function dropFileLive(f) { f.prov.destroy(); f.ydoc.destroy() }
function stashFileLive(f) {
  if (!f?.dirty) return
  return lsSet(fileStashKey(f.doc, f.path), JSON.stringify({ t: Date.now(), user, c: f.ytext.toString(), base: f.base }))
}
function fileCommentsOk() { const p = typeof projects !== 'undefined' && projects.find(x => x.id === docProject); return !!p && p.role !== 'guest' } // module comments are for project members
function enterFileComments() { // the module's comments take over the editor; the document's wait in mainThreads
  if (mainThreads === null) mainThreads = threads
  threads = []; lastC = ''
  closePop(true); gutter(); refreshHl(); paintBadge()
  fileLive.comments = loadComments(true).catch(e => console.warn('comments failed', e))
}
function leaveFileComments() {
  if (mainThreads === null) return
  threads = mainThreads; mainThreads = null; lastC = ''
  closePop(true)
  loadComments().catch(() => {}) // the document's comments may have moved on meanwhile
}
function withMainThreads(fn) { // run fn on the document's comments while a module tab holds its own
  if (mainThreads === null) return fn()
  const file = threads
  threads = mainThreads; mainThreads = null
  try { return fn() } finally { mainThreads = threads; threads = file }
}
function openFileLive(path) { // resolves with the synced room, null when it is not reachable; the switch that asked commits it as fileLive or drops it
  const yd = new Y.Doc(), yt = yd.getText('typst')
  const pp = new WebsocketProvider(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`, fileRoomName(docProject, path), yd, {})
  const f = { path, project: docProject, doc: docId, ydoc: yd, ytext: yt, prov: pp, shadow: '', synced: false }
  yt.observe((e, tx) => { if (tx.origin !== 'local') fileRemote(f, e) })
  pp.awareness.on('change', () => { if (fileLive === f) renderPeers() })
  return new Promise(resolve => {
    const done = ok => {
      clearTimeout(timer)
      if (!ok) dropFileLive(f)
      resolve(ok ? f : null)
    }
    const timer = setTimeout(() => done(false), FILE_LIVE_WAIT)
    pp.on('synced', s => {
      if (s === true && !f.synced) { f.synced = true; f.shadow = yt.toString(); done(true) }
      else if (s === true && f.dirty) confirmFileLive(f).catch(() => {})
    })
    pp.on('connection-close', e => { if (!f.synced && e?.code === 4403) done(false) })
  })
}
async function confirmFileLive(f, flush = false) {
  if (!f?.dirty || !f.prov.synced || !tabCanEdit(f.path)) return
  const revision = f.revision
  const { text, version } = flush ? await api('POST', fileUrl(f.path, f.project)) : await fileRead(f.path)
  if (!flush) {
    // Background reads include unflushed room text. Only the list names committed versions.
    if (fileLive !== f || revision !== f.revision || !version || text !== f.ytext.toString()) return
    const { files } = await api('GET', `/api/projects/${f.project}/files`)
    if (!files.some(row => row.path === f.path && row.version === version)) return
  }
  if (fileLive !== f || revision !== f.revision || !f.dirty || !f.prov.synced || !tabCanEdit(f.path) ||
    text !== f.ytext.toString()) return
  clearFileStash(f.doc, f.path, text)
  f.dirty = false
  f.base = null
  $('save').textContent = t('docs.saved')
}
function fileLocal(changes, oldLen) { // own typing in the live tab -> its room
  const f = fileLive
  const before = f.shadow
  yPush(f.ydoc, f.ytext, f.shadow, changes, oldLen)
  f.shadow = getT()
  f.revision = (f.revision || 0) + 1
  // The socket can close after sending but before the server accepts this edit.
  if (!f.dirty) f.base = before
  f.dirty = true
  $('save').textContent = t(f.prov.wsconnected && f.prov.synced && navigator.onLine !== false ? 'docs.saving' : 'docs.offlineRetry')
}
function fileRemote(f, ev) { // a co-author's typing -> the editor (only while this tab shows that file)
  const v = f.ytext.toString()
  if (!f.synced || v === f.shadow) return
  const old = f.shadow
  f.shadow = v
  if (fileLive !== f || activeFile !== f.path || docId !== f.doc || window.changeSession || window.suggestionDraft) return
  editorTake(v, old, ev && ev.delta)
  if (mainThreads !== null && threads.length) { // relative positions in the room follow the peer's edit
    for (const th of threads) if (th.anchor_range) th.a = th.b = null
    reanchor(); refreshHl()
  }
  tabLive(); gutter(); paintOutline()
}
