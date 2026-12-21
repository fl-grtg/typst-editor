// --- Project files: one tree per project, every document compiles against it; #image() at cursor ---
let mediaOpen = false, lastMedia = '', lastFiles = [] // lastFiles: [{path, size, version}] of the open document's project
let activeFile = '', fileT = 0, bibKeys = [] // '' = the document text (Yjs sync), else the project path of the open file
const bibMetaMap = new Map() // bib key -> { title, author, year, venue } for rich completion & hover
let fileLive = null // live room of the open text file tab: { path, project, doc, ydoc, ytext, prov, shadow, synced, dirty } (features/file-live.js)
let mainThreads = null // the document's comments while a live module tab shows its own: threads = comments of the text in the editor
const pvFileAnchors = new Map()
let docFolder = '' // the open document compiles as <folder>/__doc__.typ: its relative paths start in its folder
const docMain = () => '/' + (docFolder ? docFolder + '/' : '') + '__doc__.typ'
const fileUrl = (path, project = docProject) => `/api/projects/${project}/files/` + path.split('/').map(encodeURIComponent).join('/')
function refTo(path, dir = activeFile ? activeFile.split('/').slice(0, -1).join('/') : docFolder) { // quoted reference from the text in the editor: relative inside its folder, else from the project root
  return !dir ? path : path.startsWith(dir + '/') ? path.slice(dir.length + 1) : '/' + path
}
const cachedText = path => { const c = fileCache.get(path); return c ? new TextDecoder().decode(c.bytes) : '' } // text the preview already holds
async function fileRead(path) { // UTF-8 text of a project file and the version of exactly these bytes
  const r = await fetch(fileUrl(path))
  if (!r.ok) throw Object.assign(new Error(expMsg(await r.text())), { status: r.status })
  return { text: await r.text(), version: r.headers.get('X-File-Version') || '' }
}
const fileText = async path => (await fileRead(path)).text
async function putFile(url, body) { // raw PUT of a project file (?version= guards an overwrite); errors carry .status like api()
  if (window.offlineCopy) throw new Error(t('docs.offline'))
  filesDirty = true
  const r = await fetch(url, { method: 'PUT', body })
  const j = await r.json().catch(() => null)
  if (!r.ok) throw Object.assign(new Error((j && (j.detail?.message || j.detail)) || r.statusText), { status: r.status })
  return j
}
function mediaInsert(name) { // manager chip: loader matches kind (csv is data, fonts set text, rest image)
  if (FONT_EXT.test(name)) return `#set text(font: ${typstStr(projectFontByPath.get(name)?.[0] || name.split('/').pop().replace(/\.[^.]+$/, ''))})`
  name = refTo(name)
  if (/\.typ$/i.test(name)) return `#include "${name}"`
  if (/\.bib$/i.test(name)) return `#bibliography("${name}")`
  if (/\.csv$/i.test(name)) return `#csv("${name}")`
  const ext = name.split('.').pop().toLowerCase()
  const loader = { tsv: 'csv', json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'toml', xml: 'xml', txt: 'read', csl: 'read' }[ext]
  if (loader) return `#let data = ${loader}("${name}"${ext === 'tsv' ? ', delimiter: "\\t"' : ''})`
  return `#image("${name}", width: 80%)`
}
function renderMediaChips(files) {
  lastFiles = files
  paintTabs() // tabs follow file list (only on change, see shadowAll)
  const bar = $('media'); bar.replaceChildren()
  if (openedTrashed) { bar.style.display = 'none'; return } // trash: no manager at all
  bar.style.display = mediaOpen ? '' : 'none'
  if (!mediaOpen) return
  const reviewer = docRole === 'reviewer' || docResReadonly // readers browse + copy to library, no upload/delete/insert
  if (!reviewer) {
    const add = el('button', null, t('files.upload'))
    add.onclick = () => $('imgPick').click()
    bar.appendChild(add)
  }
  files.forEach(f => {
    const c = el('span', 'chip')
    const n = el(reviewer ? 'span' : 'button', 'name', f.path)
    if (!reviewer) { n.title = t('files.insertAt'); n.setAttribute('aria-label', t('files.insertName', { name: f.path })) }
    if (!reviewer) n.onclick = () => {
      if (!cm.state.facet(EditorView.editable)) { toast(t('projects.readonly')); return }
      const m = cm.state.selection.main
      const ins = mediaInsert(f.path)
      cm.dispatch({ changes: { from: m.from, to: m.to, insert: ins }, selection: { anchor: m.from + ins.length } })
      cm.focus()
    }
    c.appendChild(n)
    c.appendChild(el('span', 'sz', t('files.sizeKb', { kb: Math.round(f.size / 1024) })))
    if (!reviewer) {
      const x = icoBtn(null, ICO_X); x.title = t('files.del'); x.setAttribute('aria-label', t('files.delName', { name: f.path }))
      x.onclick = () => deleteFile(f.path)
      c.appendChild(x)
      if (window.changeSession && !window.changeSession.original && !TEXT_EXT.test(f.path)) { // swap an existing image's content inside the package (add would stumble over nameExists)
        const r = icoBtn(null, ICO_DUP); r.title = t('files.replaceName', { name: f.path }); r.setAttribute('aria-label', r.title)
        r.onclick = () => { pendingReplace = f.path; $('imgPick').click() }
        c.appendChild(r)
      }
    }
    if (TEXT_EXT.test(f.path)) { const copy = icoBtn(null, ICO_DUP); copy.title = t('projects.copy'); copy.setAttribute('aria-label', copy.title); copy.onclick = () => copyFileToPersonal(docProject, f.path).catch(e => toast(e.message)); c.appendChild(copy) }
    bar.appendChild(c)
  })
}
$('mediaBtn').onclick = () => { mediaOpen = !mediaOpen; renderMediaChips(lastFiles) }
// --- Tabs: the document text and the project files opened next to it ('' = the document text, else a project path) ---
let tabName = k => k || '__doc__.typ'
const tabKind = k => !k || k.startsWith('@doc/') ? 'typ' : ((/\.([a-z]+)$/i.exec(k) || [])[1] || '').toLowerCase() // extension-less: no badge, and never mistaken for editable typst
const tabPath = k => k ? '/' + tabName(k) : docMain() // compiler path of the tab's text (diagnostics carry it)
const TEXT_EXT = /\.(typ|bib|csv|tsv|json|yaml|yml|toml|xml|txt|csl)$/i
const fileExt = n => { const b = String(n || '').split('/').pop(), d = b.lastIndexOf('.'); return d > 0 ? b.slice(d + 1).toLowerCase() : '' }
const fmtSize = bytes => bytes < 1048576 ? t('files.sizeKb', { kb: Math.max(1, Math.round(bytes / 1024)) }) : t('docs.sizeMb', { mb: (bytes / 1048576).toFixed(1) })
const tabCanEdit = k => (!k || k.startsWith('@doc/') || TEXT_EXT.test(k)) && !openedTrashed && docRole !== 'reviewer' && (!k || k.startsWith('@doc/') || !docResReadonly)
const fileStashKey = (d, k) => 'typst-filestash-' + d + '-' + encodeURIComponent(k) // pagehide stash per file tab (keepalive may fail)
let tabSeq = 0 // switch generation: a slow fetch must not write into a newer tab
const tabVersions = new Map()
let tabLiveBase // the active REST tab can outlive its preview cache entry
let tabSaveFlight = null
let tabSig = '', tabT = 0, tabDirty = false
const tabState = new Map() // key -> {a, h, top}: cursor + scroll per tab
function projectTabEntry(key) {
  const added = [...(window.changeSession?.files.values() || [])].find(f => f.kind === 'document' && f.action === 'add' && key === sessionDocumentTab(f))
  if (added) return { document: added.doc_id, name: '' }
  if (key.startsWith('@doc/')) return { document: key.slice(5), name: '' }
  return { document: docId, name: key }
}
// Open tabs (VS Code style): the bar lists only what was opened; closing a tab never deletes anything.
// Entries are stored with stable keys ('d:<doc>', 'f:<path>') per project, in this browser only.
const OPEN_TABS_KEY = 'typst-open-tabs'
let openTabs = [], openTabsScope = '', tabPrev = ''
const tabScope = () => docProject || (docId ? 'doc:' + docId : '')
function tabAbs(k) { // key relative to the open document -> stable key
  if (!k) return 'd:' + docId
  if (k.startsWith('@doc/')) return 'd:' + k.slice(5)
  if (k.startsWith('@proposal-doc/')) return 'x:' + k
  return 'f:' + k
}
function tabRel(a) {
  const v = a.slice(2)
  if (a.startsWith('d:')) return v === docId ? '' : '@doc/' + v
  return v
}
function tabStoreRead() { try { const o = JSON.parse(localStorage.getItem(OPEN_TABS_KEY) || '{}'); return o && typeof o === 'object' ? o : {} } catch (e) { return {} } }
function tabStoreSave() {
  try {
    const all = tabStoreRead(); all[openTabsScope] = openTabs.slice(-60)
    const keys = Object.keys(all); if (keys.length > 40) delete all[keys[0]]
    localStorage.setItem(OPEN_TABS_KEY, JSON.stringify(all))
  } catch (e) {}
}
function tabEnsureOpen() { // scope switch loads that project's tabs; the active tab is always open (next to the previous one)
  const scope = tabScope()
  if (scope !== openTabsScope) {
    openTabsScope = scope; tabPrev = ''
    const stored = tabStoreRead()[scope]
    openTabs = Array.isArray(stored) ? stored.filter(x => typeof x === 'string') : []
  }
  const cur = tabAbs(activeFile)
  if (!openTabs.includes(cur)) {
    const at = openTabs.indexOf(tabPrev)
    openTabs.splice(at < 0 ? openTabs.length : at + 1, 0, cur)
    tabStoreSave()
  }
  tabPrev = cur
}
function tabRemap(scope, fn) { // renamed or moved entries keep their tab: rewrite the stored keys (memory too when it is the open project)
  const all = tabStoreRead(), list = (scope === openTabsScope ? openTabs : all[scope]) || []
  const next = list.map(fn)
  if (next.some((a, i) => a !== list[i])) {
    if (scope === openTabsScope) openTabs = next
    all[scope] = next
    try { localStorage.setItem(OPEN_TABS_KEY, JSON.stringify(all)) } catch (e) {}
    tabSig = ''
  }
}
const tabRemapEntry = (scope, from, to) => tabRemap(scope, a => a === from ? to : a)
function tabRemapPrefix(scope, from, to) { // folder rename: every tab below it follows
  tabRemap(scope, a => {
    const v = a.slice(2)
    return a.startsWith('f:') && (v === from || v.startsWith(from + '/')) ? 'f:' + to + v.slice(from.length) : a
  })
}
function tabExists(a, entries) {
  if (a.startsWith('x:')) return !!window.changeSession
  const v = a.slice(2)
  if (a.startsWith('d:')) return !entries || entries.documents.some(d => d.id === v)
  if (v === activeFile && (tabDirty || fileLive?.dirty)) return true // keep the draft even if a peer removed the file offline
  return a.startsWith('f:') && [...(entries?.files || []), ...lastFiles].some(f => f.path === v)
}
function tabItems() {
  const project = typeof projects !== 'undefined' && projects.find(p => p.id === docProject)
  const entries = project ? projectEntries(project) : null
  return [...new Set(openTabs.filter(a => tabExists(a, entries)).map(tabRel))]
}
async function closeTab(k) { // closing only hides the tab; the file stays in the project
  const a = tabAbs(k), items = tabItems()
  if (!openTabs.includes(a)) return
  const closingActive = k === activeFile
  if (closingActive) {
    const i = items.indexOf(k), next = items[i - 1] ?? items[i + 1]
    if (next === undefined) { // last tab: back to the empty view
      if (!await flushTab(true) || !closeView()) return
      openTabs = openTabs.filter(x => x !== a); tabStoreSave(); tabSig = ''; return
    }
    if (!await switchTab(next)) return
  }
  openTabs = openTabs.filter(x => x !== a); tabStoreSave(); tabSig = ''; paintTabs(closingActive); paintErr()
}
async function closeOtherTabs(k) {
  if (k !== activeFile && !await switchTab(k)) return
  openTabs = openTabs.filter(x => x === tabAbs(k)); tabStoreSave(); tabSig = ''; paintTabs(); paintErr()
}
async function closeAllTabs() {
  if (!await flushTab(true) || !closeView()) return
  openTabs = []; tabStoreSave(); tabSig = ''
}
function tabRun(fn) { return () => Promise.resolve().then(fn).catch(e => toast(e.message)) }
function tabMenuItems(k, name) {
  const p = typeof projects !== 'undefined' ? projects.find(x => x.id === docProject) : null
  const entry = projectTabEntry(k)
  const items = []
  const proposal = k.startsWith('@proposal-doc/')
  if (p && !proposal && !openedTrashed) {
    const doc = !entry.name ? p.documents?.find(d => d.id === entry.document) : null
    if (doc) { // document tab: title actions, exactly like the sidebar row
      if (projectEditable(p)) items.push({ label: t('docs.renameDoc'), run: tabRun(() => renameProjectDocument(doc)) })
      items.push({ label: t('projects.transfer'), run: tabRun(() => projectEntryMenu(p, { kind: 'document', doc_id: doc.id, name: doc.title })) })
      if (projectEditable(p) || canStageProjectDelete(p.id)) items.push({ label: t('docs.moveTrash'), danger: true, run: tabRun(() => moveDocToTrash(doc)) })
    } else if (entry.name) { // project file tab
      if (projectEditable(p)) items.push({ label: t('files.renameHead'), run: tabRun(() => renameProjectEntry(p, entry.name)) })
      items.push({ label: t('projects.transfer'), run: tabRun(() => projectEntryMenu(p, { kind: 'file', name: entry.name })) })
      if (projectEditable(p) || canStageProjectDelete(p.id)) items.push({ label: t('docs.moveTrash'), danger: true, run: tabRun(() => deleteProjectEntry(p, entry.name)) })
    }
  }
  if (items.length) items.push({ sep: true })
  items.push({ label: t('files.tabClose'), run: tabRun(() => closeTab(k)) })
  if (tabItems().length > 1) items.push(
    { label: t('files.tabCloseOthers'), run: tabRun(() => closeOtherTabs(k)) },
    { label: t('files.tabCloseAll'), run: tabRun(() => closeAllTabs()) }
  )
  return items
}
function tabMenu(k, name, anchor) {
  const items = tabMenuItems(k, name)
  if (window.showMenuAt) window.showMenuAt(anchor, items)
  else askPick(name, items.map(x => x.label)).then(i => { if (i != null && items[i]) items[i].run() })
}
const tabErrs = k => errLines.filter(e => e.path === tabPath(k)).length
function scrollTabIntoView(button) { // keep the active tab fully visible without scrolling the page (review #1)
  const bar = $('tabs')
  if (!bar || !button) return
  const pad = 14, r = button.getBoundingClientRect(), br = bar.getBoundingClientRect()
  if (r.left < br.left + pad) bar.scrollLeft -= br.left + pad - r.left
  else if (r.right > br.right - pad) bar.scrollLeft += r.right - br.right + pad
}
function queueTabs() { clearTimeout(tabT); tabT = setTimeout(paintTabs, 350) } // cheap: repaints only when the set or state changed
const tabReq = key => fileUrl(key) + (tabVersions.has(key) ? '?version=' + encodeURIComponent(tabVersions.get(key)) : '') // PUT target of a file tab: the known version guards the overwrite
function paintTabs(revealActive = true) {
  updateFileView() // the document text + text files + used templates as tabs, preview stays main
  const bar = $('tabs')
  if (!docId || tplName || openedTrashed) { bar.style.display = 'none'; tabSig = ''; return }
  tabEnsureOpen()
  let items = tabItems()
  if (activeFile && !items.includes(activeFile)) { closeFileLive(); activeFile = ''; tabDirty = false; setT(shadow); gutter(); refreshHl(); paintOutline(); tabEnsureOpen(); items = tabItems() } // deleted/removed: back to main, editor must show main again (else file text leaks into main)
  const canEdit = docRole !== 'reviewer'
  const labels = typeof projects !== 'undefined' ? projects.find(p => p.id === docProject)?.documents?.map(d => d.id + ':' + d.title).join('|') : ''
  const proposalState = [...(window.changeSession?.files.values() || [])].map(f => [f.kind, f.doc_id, f.path, f.action, f.target].join(':')).join('|')
  const sig = [docRole, activeFile, $('title').textContent, labels, proposalState, ...items.map(k => k + '\u0001' + tabErrs(k))].join('|')
  if (sig === tabSig && bar.firstChild) { bar.style.display = ''; paintSuggestionControls(); return }
  tabSig = sig
  const fk = bar.contains(document.activeElement) && document.activeElement.dataset ? (document.activeElement.dataset.k ?? null) : null // repaint drops focus: give it back below
  bar.style.display = ''
  bar.setAttribute('role', 'tablist'); bar.setAttribute('aria-label', t('files.tabsAria'))
  const scrollLeft = bar.scrollLeft
  bar.replaceChildren()
  for (const k of items) {
    const entry = projectTabEntry(k), main = !entry.name
    const document = typeof projects !== 'undefined' && projects.find(p => p.id === docProject)?.documents?.find(d => d.id === entry.document)
    const proposed = window.changeSession?.files.get(['document', entry.document, ''].join(':'))
    const title = (!window.changeSession?.original && proposed?.target) || document?.title || (typeof docTitle !== 'undefined' && docTitle) || $('title').textContent
    const on = k === activeFile, nm = main ? title.replace(/\.typ$/i, '') + '.typ' : entry.name
    const staged = window.changeSession?.files.get(main ? ['document', entry.document, ''].join(':') : ['file', '', entry.name].join(':'))
    const deleted = staged?.action === 'delete'
    const w = el('span', 'tabw' + (on ? ' on' : ''))
    w.classList.toggle('package-deleted', deleted)
    const b = el('button', 'tab')
    b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; b.dataset.k = k
    const ic = el('span', 'ti'); ic.dataset.kind = tabKind(k); ic.setAttribute('aria-hidden', 'true')
    b.title = '/' + nm + (tabCanEdit(k) ? '' : ' · ' + t('projects.readonly'))
    b.append(ic, nameSplitEl('tn', nm.split('/').pop()))
    const ec = tabErrs(k)
    if (ec) { const e = el('span', 'te', String(ec)); e.title = t('files.tabErrors', { n: ec }); b.appendChild(e) }
    b.setAttribute('aria-label', t('files.editTab', { name: nm }) + (ec ? ' · ' + t('files.tabErrors', { n: ec }) : ''))
    b.onclick = () => switchTab(k)
    b.ondblclick = tabRun(() => { if (canEdit) { const p = projects.find(p => p.id === docProject); if (main) return renameProjectDocument({ id: entry.document, title }); if (p) return renameProjectEntry(p, entry.name); toast(t('projects.contextGone')) } })
    w.appendChild(b)
    w.onauxclick = e => { if (e.button === 1) { e.preventDefault(); closeTab(k) } }
    w.oncontextmenu = e => { e.preventDefault(); tabMenu(k, nm, b) }
    const x = icoBtn('tx', deleted ? ICO_UNDO : ICO_TAB_CLOSE)
    x.title = deleted ? t('packages.discardFile') : t('files.tabCloseName', { name: nm }); x.setAttribute('aria-label', x.title); x.tabIndex = -1
    x.onclick = async e => { e.stopPropagation(); try { if (deleted) await discardSessionFile(staged); else await closeTab(k) } catch (error) { toast(error.message) } }
    w.appendChild(x)
    bar.appendChild(w)
  }
  bar.appendChild(el('span', 'tsp'))
  paintSuggestionControls()
  if (revealActive) scrollTabIntoView(bar.querySelector('button.tab[aria-selected="true"]'))
  else bar.scrollLeft = scrollLeft
  if (fk !== null) for (const b of bar.querySelectorAll('button.tab')) if (b.dataset.k === fk) { b.focus(); break } // focus was inside: same tab keeps it
}
function focusTab(k) { // after keyboard/proxy switches: selection and focus move together
  const tabs = [...$('tabs').querySelectorAll('button.tab')], b = tabs.find(x => x.dataset.k === k)
  if (b) { tabs.forEach(x => { x.tabIndex = x === b ? 0 : -1 }); b.focus() }
}
$('tabs').addEventListener('keydown', e => { // roving focus: arrows, Home/End move between tabs, Enter/Space activates (native), Delete removes a file
  const tabs = [...$('tabs').querySelectorAll('button.tab')], i = tabs.indexOf(document.activeElement)
  if (i < 0) return
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault(); closeTab(document.activeElement.dataset.k)
    return
  }
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
  e.preventDefault()
  const n = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
  tabs.forEach((b, j) => { b.tabIndex = j === n ? 0 : -1 }); tabs[n].focus()
})
async function cycleTab(d) {
  if (!docId || tplName || openedTrashed) return
  const items = tabItems(), i = items.indexOf(activeFile)
  const nk = items[(i + d + items.length) % items.length]
  if (await switchTab(nk)) focusTab(activeFile)
}
function tabSaveState(k) { try { const s = cm.state.selection.main; tabState.set(k, { a: s.anchor, h: s.head, top: cm.scrollDOM.scrollTop }) } catch (e) {} }
function tabRestoreState(k) {
  const s = tabState.get(k), n = cm.state.doc.length
  if (!s) { cm.scrollDOM.scrollTop = 0; pvSelfWrite(cm.scrollDOM); return }
  // Restoring a tab's cursor is not a request to navigate the PDF.
  pvSetSelection({ anchor: Math.min(s.a, n), head: Math.min(s.h, n) }, false)
  requestAnimationFrame(() => { cm.scrollDOM.scrollTop = s.top; pvSelfWrite(cm.scrollDOM) })
}
async function switchTab(name, nosave, preserveView = false, stillCurrent) { // true = switched, false = blocked/stale (caller keeps focus where it is)
  if (window.suggestionDraft && !await leaveSuggestionDraft()) return false
  if (name?.startsWith('@doc/')) {
    const entry = projectTabEntry(name), p = docProject
    if (entry.document !== docId) await openDoc(entry.document)
    if (docId !== entry.document || docProject !== p) return false
    return switchTab(entry.name, nosave, preserveView, stillCurrent)
  }
  if (name === activeFile || !docId) { tabSeq++; return true } // a click back on the shown tab cancels a pending switch
  const my = ++tabSeq, dk = docId, epoch = openN
  const stale = () => my !== tabSeq || dk !== docId || epoch !== openN || (stillCurrent && !stillCurrent())
  // Replacing identical pages would destroy the browser selection in the
  // fallback renderer and in documents that bypass the worker cache.
  const media = stillCurrent && lastMedia
  const renderTab = () => { if (!stillCurrent || media !== lastMedia || !pvPaperMatches()) queueRender() }
  if (!nosave && !await flushTab(true)) return false
  if (stale()) return false
  clearTimeout(fileT) // old tab's pending timer must not fire into the new tab
  if (typeof cancelSyncPv === 'function') { syncEdOff = 0; syncEdX = -1; cancelSyncPv(); cancelSyncEd(); smoothStop(cm.scrollDOM) } // drop old tab's reading offset and in-flight glide
  if (nosave) tabDirty = false // delete path: old text is gone by design
  tabSaveState(activeFile)
  if (!activeFile) saveDocScroll() // leaving the document text: keep its spot before the file buffer replaces it
  if (name && TEXT_EXT.test(name) || name && !lastFiles.some(f => f.path === name)) { try { await loadProjectFiles(true) } catch (e) {} } // fresh list: a new upload must not be dropped as 'deleted', a text tab starts from the current version
  if (stale()) return false
  if (!name) { closeFileLive(); activeFile = ''; setT(shadow); cm.dispatch({ effects: editableComp.reconfigure(editMode(tabCanEdit(''))) }); $('cNew').style.display = openedTrashed ? 'none' : ''; $('save').title = ''; paintTabs(); paintOwn(); paintShared(lastShared); gutter(); closePop(); paintOutline(); reanchor(); refreshHl(); tabRestoreState(''); scrollApplyEditor(); paintErr(); renderTab(); pushPresence(); renderPeers(); return true }
  let text, room = null, read = null // the old tab keeps its room until this switch commits
  const file = lastFiles.find(f => f.path === name)
  if (!TEXT_EXT.test(name)) {
    const kb = Math.round((file?.size || 0) / 1024)
    text = FONT_EXT.test(name)
      ? t('files.fontInfo', { name, kb, family: projectFontByPath.get(name)?.join(', ') || t('files.fontUnknown'), usage: mediaInsert(name) })
      : t('files.binaryInfo', { name, kb })
  } else {
    const offline = navigator.onLine === false || window.offlineCopy
    room = !offline && canFileLive(name) ? await openFileLive(name) : null
    if (!room) {
      if (stale()) return false
      try { if (!offline) read = await fileRead(name) }
      catch (e) { if (!(e instanceof TypeError)) { if (!stale()) toast(e.message); return false } }
      if (stale()) return false // late response: must not write into the newer tab
      if (!read) {
        const version = fileCache.get(name)?.readVersion
        if (!file || !version) { toast(t('docs.offline')); return false }
        read = { text: cachedText(name), version, cached: true, base: fileCache.get(name).liveText }
      }
      text = read.text
    }
  }
  if (stale() || tabDirty || fileLive?.dirty) { if (room) dropFileLive(room); return false }
  tabLiveBase = read?.base
  if (read) {
    tabVersions.set(name, read.version)
    if (!read.cached) fileCache.set(name, { version: read.version, readVersion: read.version, bytes: new TextEncoder().encode(text) })
  }
  closeFileLive(); fileLive = room
  if (room) text = room.shadow = room.ytext.toString() // peers may have typed since the sync
  activeFile = name; tabDirty = false; setT(text, preserveView)
  if (liveTab(name)) {
    // Opening a live tab is not an edit: keep the preview input if the room agrees.
    const cached = fileCache.get(name)
    if (!cached || new TextDecoder().decode(cached.bytes) !== text) tabLive()
    if (fileCommentsOk()) enterFileComments()
  }
  cm.dispatch({ effects: editableComp.reconfigure(editMode(tabCanEdit(name))) })
  $('cNew').style.display = mainThreads !== null ? '' : 'none'
  $('save').textContent = tabCanEdit(name) ? t('docs.saved') : ''
  $('save').title = tabCanEdit(name) ? '' : t('shell.readOnly')
  tabSig = ''; paintTabs(); paintOwn(); paintShared(lastShared); gutter(); closePop(); paintOutline()
  cm.dispatch({ effects: setHl.of(RangeSet.of([])) }) // file tab: no main highlights as ghosts
  if (mainThreads === null) pvQueueComments() // a cached PDF can outlive the switch to a non-live file
  if (!preserveView) tabRestoreState(activeFile)
  if (TEXT_EXT.test(name)) offerFileStash(dk, name) // pagehide stash differs from server: opt-in restore, never silent
  paintErr()
  renderTab()
  pushPresence(); renderPeers()
  return true
}
function stashTab() {
  const value = { t: Date.now(), user, c: getT(), version: tabVersions.get(activeFile), base: tabLiveBase }
  return lsSet(fileStashKey(docId, activeFile), JSON.stringify(value))
}
function keepaliveTab() {
  // Only flushTab can validate a live snapshot against the current server text.
  if (navigator.onLine === false || window.offlineCopy || !tabCanEdit(activeFile) ||
    !tabVersions.get(activeFile) || tabLiveBase != null) return
  fetch(tabReq(activeFile), { method: 'PUT', body: getT(), keepalive: true }).catch(() => {})
}
function clearFileStash(doc, name, text) {
  // A different tab may have stashed a newer draft while this save was in flight.
  const key = fileStashKey(doc, name)
  try {
    const draft = JSON.parse(localStorage.getItem(key))
    if (draft?.user === user && draft.c === text) localStorage.removeItem(key)
  } catch (e) {}
}
function offerFileStash(dk, name) { // unsent pagehide copy vs fresh server text: user decides
  const key = fileStashKey(dk, name)
  let o, raw
  try {
    raw = localStorage.getItem(key)
    if (!raw) return
    o = JSON.parse(raw)
  } catch (e) { return }
  if (!o || typeof o.c !== 'string') return
  const shown = getT()
  if (o.c === shown || o.user && o.user !== user) return
  const seq = tabSeq, epoch = openN
  const current = () => activeFile === name && docId === dk && seq === tabSeq && epoch === openN && !window.changeSession && !window.suggestionDraft
  const conflict = () => toast(t('templates.saveConflict'), () => copyTxt(o.c), t('common.copy'), 15000)
  toast(t('presentation.fileStashFound'), async () => {
    if (!current()) return
    // A REST draft belongs to the version it was edited against, not the
    // version just opened. A live room can be ahead of the persisted file.
    let matches = o.base != null && o.base === shown
    if (o.base == null && o.version) {
      if (liveTab(name) || tabLiveBase != null) {
        // A cached room snapshot can still carry the version of an older HTTP read.
        if (navigator.onLine === false || window.offlineCopy) return conflict()
        try {
          const file = await fileRead(name)
          matches = file.version === o.version && file.text === shown
        } catch (e) { if (current()) conflict(); return }
      } else matches = tabVersions.get(name) === o.version
    }
    if (!current()) return
    if (!matches || !tabCanEdit(name) || shown !== getT()) return conflict()
    try { if (localStorage.getItem(key) !== raw) return conflict() } catch (e) { return conflict() }
    const cur = getT(), { a, b } = diffSpan(cur, o.c)
    cm.dispatch({ changes: { from: a, to: cur.length - b, insert: o.c.slice(a, o.c.length - b) } }) // a normal edit: a live room gets it through its Y.Doc, a plain file through the versioned save
    if (liveTab(name)) {
      fileLive.base = shown
      fileLive.dirty = true // keep the recovered draft until the poll confirms it
      $('save').textContent = t('docs.saving')
    } else tabDirty = true
  }, t('docs.restore'), 15000)
}
async function flushTab(allowStash = false) {
  if (window.changeSession) return true // silent save on tab switch; true = clean/saved, false = failed (caller must block the switch, edits stay)
  if (tabSaveFlight) { const ok = await tabSaveFlight; if (!ok) return false }
  const live = fileLive?.dirty ? fileLive : null
  if (!activeFile || !docId || !(tabDirty || live)) return true
  if (!tabCanEdit(activeFile)) {
    clearTimeout(fileT)
    $('save').textContent = t('projects.localDraft')
    $('save').title = t('projects.readonlyDraft')
    if (!allowStash) return false
    const dk = docId, key = activeFile, epoch = openN, seq = tabSeq
    if (await askPick(t('projects.readonlyDraft'), [[t('projects.keepDraftLeave'), ''], [t('projects.stay'), '']]) !== 0) return false
    if (docId !== dk || activeFile !== key || openN !== epoch || tabSeq !== seq || tabCanEdit(key)) return false
    if (live && fileLive !== live) return false
    if (!(live ? stashFileLive(live) : stashTab())) { toast(t('projects.draftStorageFailed')); return false }
    const cache = fileCache.get(key)
    if (cache) cache.version = '' // refresh the preview from the server after leaving the local draft
    if (live) live.dirty = false
    tabDirty = false
    return true
  }
  if (live) {
    if (live.prov?.synced && navigator.onLine !== false) {
      try { await confirmFileLive(live, true) } catch (e) {
        if (fileLive === live && live.dirty) $('save').textContent = t('docs.saveError', { msg: e.message })
      }
    }
    return fileLive === live && !live.dirty
  }
  clearTimeout(fileT)
  if (navigator.onLine === false || window.offlineCopy) { $('save').textContent = t('docs.offlineRetry'); return false }
  const dk = docId, key = activeFile, text = getT(), room = prov
  const sameTab = () => docId === dk && prov === room && activeFile === key && !fileLive
  tabSaveFlight = (async () => {
  try {
    // The cached Yjs text may be newer than the last HTTP read. Only adopt
    // a newer version if it describes exactly the base edited offline.
    const base = tabLiveBase
    if (base != null) {
      const server = await fileRead(key)
      if (!sameTab() || !tabDirty || !tabCanEdit(key) || window.changeSession) return false
      if (!server.version || server.text !== base) throw Object.assign(new Error(t('templates.saveConflict')), { status: 409 })
      tabVersions.set(key, server.version)
    }
    const result = await putFile(tabReq(key), text)
    if (!sameTab()) return false
    const bytes = new TextEncoder().encode(text), row = lastFiles.find(f => f.path === key)
    tabVersions.set(key, result.version)
    tabLiveBase = undefined
    if (row) { row.version = result.version; row.size = bytes.length }
    if (getT() === text) {
      clearFileStash(dk, key, text)
      tabDirty = false
      fileCache.set(key, { version: result.version, readVersion: result.version, bytes })
      $('save').textContent = t('docs.saved')
    } else if (tabDirty) {
      if (base != null && fileCache.has(key)) fileCache.get(key).liveText = undefined
      queueFileSave()
      return false
    }
    return true
  } catch (e) {
    if (sameTab()) { // same tab: error stays visible, dirty stays set (no silent discard)
      // The online event can precede working requests. Only retry a versioned write, never an HTTP conflict.
      if (e instanceof TypeError && tabVersions.get(key) && tabDirty && tabCanEdit(key)) {
        queueFileSave()
        $('save').textContent = t('docs.offlineRetry')
        return false
      }
      $('save').textContent = navigator.onLine === false ? t('docs.offlineRetry') : t('docs.saveError', { msg: e.message })
      if (navigator.onLine !== false) {
        const seq = tabSeq, epoch = openN
        const current = () => sameTab() && tabSeq === seq && openN === epoch &&
          tabDirty && !window.changeSession && !window.suggestionDraft && getT() === text
        if (e.status === 409) toast(t('templates.saveConflict'), () => loadTabTheirs(key, current), t('templates.loadTheirs'))
        else toast(t('presentation.saveBlocked', { name: tabName(key), msg: e.message }), () => { if (current()) flushTab().then(ok => { if (ok) queueRender() }) }, t('common.retry'))
      }
    }
    return false
  }
  })()
  try { return await tabSaveFlight } finally { tabSaveFlight = null }
}
async function loadTabTheirs(key, current) { // discard only the exact draft the conflict was shown for
  if (!current()) return
  try {
    const { text, version } = await fileRead(key)
    if (!current()) return
    clearFileStash(docId, key, getT())
    tabVersions.set(key, version)
    tabLiveBase = undefined
    tabDirty = false; setT(text)
    fileCache.set(key, { version, readVersion: version, bytes: new TextEncoder().encode(text) })
    $('save').textContent = t('docs.saved')
    gutter(); paintOutline(); paintErr(); queueRender()
  } catch (e) { if (current()) toast(e.message) }
}
function tabLive() { // compiler copy follows typing: the preview updates before the save lands
  const cached = fileCache.get(activeFile), text = getT()
  fileCache.set(activeFile, { version: cached?.version ?? '', readVersion: cached?.readVersion,
    liveText: liveTab(activeFile) ? text : tabLiveBase, bytes: new TextEncoder().encode(text) })
  queueRender(); queueTabs()
}
function queueFileSave() { // file/template tab: only that text + preview, no Yjs
  clearTimeout(fileT)
  if (!tabCanEdit(activeFile)) return // shared read-only: no save timer
  tabDirty = true
  if (navigator.onLine === false || window.offlineCopy) { $('save').textContent = t('docs.offlineRetry'); return }
  $('save').textContent = t('docs.saving')
  const dk = docId, key = activeFile
  fileT = setTimeout(async () => {
    if (docId !== dk || activeFile !== key) return // switched meanwhile: the newer tab owns the editor
    if (await flushTab()) queueRender()
  }, SAVE_MS)
}
const bibStaged = () => !!(window.suggestionDraft || window.changeSession) // edits go through the editor into the draft, never into the live text
const mainText = () => bibStaged() ? getT() : (ytext?.toString() ?? shadow ?? '')
const bibRef = (r, folder = docFolder) => (r.startsWith('/') ? r : (folder ? folder + '/' : '') + r).split('/') // a quoted path as project path
  .reduce((a, x) => x === '..' ? a.slice(0, -1) : x && x !== '.' ? [...a, x] : a, []).join('/')
const BIB_GAP = /^(LeftParen|RightParen|Comma|Space|LineComment|BlockComment)$/
const BIB_SCOPE = /^(LetBinding|Closure|Conditional|ForLoop|WhileLoop)$/
function bibCall(s) { // the document's one unambiguous bibliography call: null = none, false = leave to the user
  let found = null, count = 0
  typstParser.parse(s).iterate({ enter(n) {
    if (found === false) return false // ambiguity is sticky: a later valid call never erases it
    if (n.name === 'Ident' && s.slice(n.from, n.to) === 'bibliography') {
      const parent = n.node.parent
      const isCallee = parent?.name === 'FuncCall' && parent.firstChild?.from === n.from
      const isNamedKey = parent?.name === 'Named' && parent.firstChild?.from === n.from
      if (!isCallee && !isNamedKey) { found = false; return false } // indirect reference (e.g. #let refs = bibliography)
      return
    }
    const callee = n.name === 'FuncCall' && n.node.firstChild
    if (!callee || callee.name !== 'Ident' || s.slice(callee.from, callee.to) !== 'bibliography') return
    if (++count > 1) { found = false; return false } // more than one bibliography call: ambiguous
    for (let p = n.node.parent; p; p = p.parent) if (BIB_SCOPE.test(p.name)) { found = false; return false }
    let arg = callee.nextSibling?.firstChild
    while (arg && (BIB_GAP.test(arg.name) || arg.name === 'Named')) arg = arg.nextSibling
    const strs = arg && arg.name !== 'Array' ? [arg] : []
    for (let x = arg?.name === 'Array' ? arg.firstChild : null; x; x = x.nextSibling) if (!BIB_GAP.test(x.name)) strs.push(x)
    found = (!strs.length || strs.some(x => x.name !== 'Str')) ? false : { arg, refs: strs.map(x => s.slice(x.from + 1, x.to - 1)), last: strs.at(-1) }
  } })
  return found
}
function bibReadSource(path) { // cached text of a project file matching its latest known version, or null if missing/stale
  if (typeof fileCache !== 'undefined' && typeof fileCache?.get === 'function') {
    const entry = fileCache.get(path)
    if (!entry) return null
    const isLiveActive = typeof activeFile === 'string' && activeFile === path && typeof tabDirty !== 'undefined' && tabDirty
    if (typeof lastFiles !== 'undefined' && Array.isArray(lastFiles)) {
      const meta = lastFiles.find(f => f.path === path)
      if (!meta) return null
      if (!isLiveActive && meta.version && entry.version !== meta.version) return null
    }
    return cachedText(path)
  }
  if (typeof cachedText === 'function') { const txt = cachedText(path); return txt == null ? null : txt }
  return null
}
function hasImportedBib(s, folder = docFolder, seen = new Set()) { // true if an imported/included file declares a bibliography or cannot be inspected
  let found = false
  typstParser.parse(s).iterate({ enter(n) {
    if (found) return false
    if (n.name !== 'ModuleImport' && n.name !== 'ModuleInclude') return
    let src = n.node.firstChild
    while (src && /^(Import|Include|Space|LineComment|BlockComment)$/.test(src.name)) src = src.nextSibling
    if (!src || src.name !== 'Str') { found = true; return false } // dynamic include/import: cannot verify
    const target = s.slice(src.from + 1, src.to - 1)
    if (!target || target.startsWith('@')) { found = true; return false } // package import/include: cannot inspect
    const p = bibRef(target, folder)
    if (seen.has(p)) return
    seen.add(p)
    const txt = bibReadSource(p)
    if (txt === null) { found = true; return false } // uncached include: cannot verify safe
    const nextFolder = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
    if (bibCall(txt) !== null || hasImportedBib(txt, nextFolder, seen)) { found = true; return false }
  } })
  return found
}
const docBibPaths = (text = mainText()) => (bibCall(text) || { refs: [] }).refs.map(r => bibRef(r)) // project paths the bibliography reads
function mainBibliography(path) { // Typst allows one bibliography per document: a further .bib joins its list; false = left to the user
  const staged = bibStaged()
  if (staged ? !!activeFile : (!ytext || docRole === 'reviewer')) return false
  const s = mainText(), c = bibCall(s), ref = refTo(path, docFolder)
  if (c && c.refs.some(r => bibRef(r) === path)) return true
  if (c === false || hasImportedBib(s)) return false
  const [from, to, insert] = !c ? [s.length, s.length, (s && !s.endsWith('\n') ? '\n' : '') + `#bibliography("${ref}")\n`]
    : c.arg.name === 'Str' ? [c.arg.from, c.arg.to, `(${s.slice(c.arg.from, c.arg.to)}, "${ref}")`] : [c.last.to, c.last.to, `, "${ref}"`]
  if (staged) cm.dispatch({ changes: { from, to, insert } })
  else ydoc.transact(() => { ytext.delete(from, to - from); ytext.insert(from, insert) }, 'tabs')
  return true
}
const FILE_TYPES = ['typ', 'bib', 'csv', 'tsv', 'json', 'yaml', 'toml', 'xml', 'txt', 'csl']
function fileTypeMenuItems(run) {
  const labels = [t('files.type_typ'), t('files.type_bib'), t('files.type_csv'), t('files.type_tsv'), t('files.type_json'), t('files.type_yaml'), t('files.type_toml'), t('files.type_xml'), t('files.type_txt'), t('files.type_csl')]
  const hints = ['files.type_typD', 'files.type_bibD', 'files.type_csvD', 'files.type_tsvD', 'files.type_jsonD', 'files.type_yamlD', 'files.type_tomlD', 'files.type_xmlD', 'files.type_txtD', 'files.type_cslD'].map(k => t(k))
  return FILE_TYPES.map((ext, i) => ({ label: labels[i], title: hints[i], kbd: '.' + ext, run: () => run('.' + ext) }))
}
function fileStart(ext) { return ({ json: '{}\n', yaml: '{}\n', yml: '{}\n', toml: '', xml: '<data/>\n', csl: '<?xml version="1.0" encoding="utf-8"?>\n<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0">\n  <info><title>Style</title><id>https://example.com/style</id></info>\n  <citation><layout><text variable="title"/></layout></citation>\n</style>\n' })[ext] || '' }
async function chooseFileType() {
  const labels = [t('files.type_typ'), t('files.type_bib'), t('files.type_csv'), t('files.type_tsv'), t('files.type_json'), t('files.type_yaml'), t('files.type_toml'), t('files.type_xml'), t('files.type_txt'), t('files.type_csl')]
  const i = await pickPop(t('files.chooseType'), FILE_TYPES.map((ext, i) => ['.' + ext, labels[i]]), document.activeElement)
  return Number.isInteger(i) && i >= 0 && i < FILE_TYPES.length ? '.' + FILE_TYPES[i] : null
}
async function deleteFile(name) { // manager chip: same trash path as the sidebar row
  return deleteProjectEntry(projects.find(p => p.id === docProject) || { id: docProject }, name)
}
let imgIns = false // only via image button, not via manager upload
let pendingReplace = '' // one-shot chip target - the next picked file replaces this file's content inside the change session
function insImage(name) { // #image() at cursor
  if (!cm.state.facet(EditorView.editable)) { toast(t('projects.readonly')); return }
  const m = cm.state.selection.main, ins = `#image("${refTo(name)}", width: 80%)`
  cm.dispatch({ changes: { from: m.from, to: m.to, insert: ins }, selection: { anchor: m.from + ins.length } })
  cm.focus()
}
const uploadName = n => n.normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\ud800-\udfff]+/gu, '_').replace(/^\.+/, '') // what the server accepts as a path segment: any script, not the file system's delimiters
async function upFile(f, url = fileUrl((docFolder ? docFolder + '/' : '') + uploadName(f.name))) { // upload into the document's folder, returns the project path ('' on error)
  try { return (await putFile(url, f)).path }
  catch (e) { toast(t('files.uploadFail', { msg: e.message }), () => upFile(f, url), t('common.retry')); return '' } // a retry goes where the first try went
}
const uploadHere = () => { const d = docId, n = openN, a = activeFile, s = window.changeSession, g = window.suggestionDraft; return () => d === docId && n === openN && a === activeFile && s === window.changeSession && g === window.suggestionDraft } // a finished upload only inserts/opens where it was started
const TEXT_UP = /\.(typ|bib|csv|tsv|json|yaml|yml|toml|xml|txt|csl)$/i // text file: save + open as tab (no #image)
const textCap = name => /\.bib$/i.test(name) ? 2000 * 1000 : 200 * 1024 // project text files: 200 KB, .bib up to 2 MB
async function upText(f) { // text file next to the document
  if (f.size > textCap(f.name)) { toast(t('files.maxText')); return '' }
  return upFile(f)
}
$('imgBtn').onclick = () => { imgIns = true; $('imgPick').click() }
$('imgPick').addEventListener('cancel', () => { pendingReplace = '' }) // picker dismissed: the one-shot swap must not leak into the next upload
async function normalizeUploadImage(f) { // iPadOS picker can return HEIC/HEIF which Safari decodes but Typst cannot
  if (!/^image\/hei[cf]$/i.test(f.type || '') && !/\.hei[cf]$/i.test(f.name || '')) return f
  try {
    let src, w, h, close = () => {}
    if (typeof createImageBitmap === 'function') {
      try { src = await createImageBitmap(f, { imageOrientation: 'from-image' }) } catch (_) { src = await createImageBitmap(f) }
      w = src.width; h = src.height; close = () => src.close?.()
    } else {
      const url = URL.createObjectURL(f)
      try {
        src = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url })
        w = src.naturalWidth; h = src.naturalHeight
      } finally { URL.revokeObjectURL(url) }
    }
    try {
      const maxSide = 4096, scale = Math.min(1, maxSide / Math.max(w || 1, h || 1))
      const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale))
      const c = document.createElement('canvas'); c.width = cw; c.height = ch
      c.getContext('2d').drawImage(src, 0, 0, cw, ch)
      const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.92))
      if (!blob) return f
      const base = (f.name || 'photo').replace(/\.hei[cf]$/i, '')
      return new File([blob], base + '.jpg', { type: 'image/jpeg' })
    } finally { close() }
  } catch (e) { return f }
}
$('imgPick').onchange = async () => {
  const picked = $('imgPick').files[0]; $('imgPick').value = ''
  if (!picked || !docId) return
  const swap = pendingReplace, same = uploadHere(); pendingReplace = '' // one-shot: never leaks into the next pick
  try {
    const f = await normalizeUploadImage(picked)
    if (!same()) { imgIns = false; return }
    if (swap && window.changeSession) { // chip replace swaps the content inside the package
      if (await sessionReplaceFile(swap, f)) { imgIns = false; queueRender(); return }
    }
    if (TEXT_UP.test(f.name)) { const n = await upText(f); if (n && same()) switchTab(n) }
    else {
      const name = await upFile(f)
      if (name && FONT_EXT.test(name)) toast(t('files.fontUploaded', { name }))
      else if (name && imgIns && same()) insImage(name)
    }
  } catch (e) { toast(e.message) }
  imgIns = false; queueRender()
}
cm.contentDOM.addEventListener('paste', async e => { // paste screenshot/image: upload + #image() at cursor
  const imgs = [...((e.clipboardData && e.clipboardData.files) || [])].filter(f => /^image\//.test(f.type))
  if (!imgs.length || !docId || tplName || openedTrashed || docRole === 'reviewer') return
  e.preventDefault()
  toast(imgs.length > 1 ? t('files.uploadingMany', { n: imgs.length }) : t('files.uploadingOne'))
  const same = uploadHere()
  for (const f of imgs) {
    if (!same()) break // navigated away: the remaining images would land in another document's folder or project
    const ext = ((f.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/\+.*$/, '')).toLowerCase()
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
    const named = new File([f], (f.name && f.name !== 'image.png' ? uploadName(f.name) : `paste-${stamp}-${Math.random().toString(36).slice(2, 6)}.${ext}`), { type: f.type })
    try { const name = await upFile(named); if (name && same()) insImage(name) } catch (err) { toast(err.message) }
  }
  queueRender()
})

$('tabs').addEventListener('wheel', e => {
  const bar = $('tabs')
  if (e.ctrlKey || bar.scrollWidth <= bar.clientWidth) return
  const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
  if (!delta) return
  e.preventDefault(); bar.scrollLeft += delta * (e.deltaMode === 1 ? 24 : e.deltaMode === 2 ? bar.clientWidth : 1)
}, { passive: false })

function paintFileInfo() { // hover card facts that do not change per keystroke: type, binary size, dimensions, font family
  const ft = $('ftype'), fs = $('fsize'), fd = $('fdims'), ff = $('ffamily')
  if (!ft) return
  ft.textContent = ''; fd.textContent = ''; ff.textContent = ''
  const nm = activeFile || tplName, ext = fileExt(nm || 'x.typ') // every tab has a type: main doc counts as typ
  const label = { typ: t('files.type_typ'), txt: t('files.type_txt'), bib: t('files.type_bib'), csv: t('files.type_csv'), tsv: t('files.type_tsv'), json: t('files.type_json'), yaml: t('files.type_yaml'), yml: t('files.type_yaml'), toml: t('files.type_toml'), xml: t('files.type_xml'), csl: t('files.type_csl') }[ext]
  ft.textContent = label || (ext ? ext.toUpperCase() : t('docs.typeNone'))
  if (!nm) return // main document: size counts live in updPos, which owns fsize for every text tab
  if (FONT_EXT.test(nm)) ff.textContent = projectFontByPath.get(nm)?.join(', ') || ''
  if (!TEXT_EXT.test(nm)) { // binary: static meta size, images get dimensions once the preview img is there (image-file.js hooks the first load)
    const meta = lastFiles.find(f => f.path === nm)
    fs.textContent = meta ? fmtSize(meta.size || 0) : ''
    const img = document.querySelector('#imageFile img')
    if (img?.complete && img.naturalWidth) fd.textContent = `${img.naturalWidth} \u00d7 ${img.naturalHeight} px`
  }
}
let pvHoldBar = false, pvBarScroll = null
function releasePreviewBar() { pvBarScroll = null }
function previewBarAnchor(pv) {
  if (!pv.scrollTop) return null
  const page = pvViewPage(pv), slot = pvSlots[page]
  if (!slot?.clientHeight) return null
  // Pin the nearest printed line, not scrollTop: every preceding page also changes size.
  const r = slot.getBoundingClientRect(), mid = pv.getBoundingClientRect().top + pv.clientHeight / 2
  const center = (mid - r.top) / r.height
  let fraction = center, distance = Infinity
  for (const item of pvTexts[page] || []) {
    const y = (item.y0 - item.h * .32) / item.vh, d = Math.abs(y - center)
    if (d < distance && item.s.trim()) { distance = d; fraction = y }
  }
  return { slot, fraction, top: r.top + fraction * r.height }
}
function followPreviewBar() {
  if (window.Present?.isOn()) return releasePreviewBar()
  const pv = $('preview'), bar = $('pvFor'), zoom = pvZoom
  if (pvZoomMode === 'page') pvModeApply()
  if (zoom !== pvZoom) pvRelayout()
  if (pvBarScroll?.slot.isConnected) {
    const { slot, fraction, top } = pvBarScroll, r = slot.getBoundingClientRect()
    pv.scrollTop = Math.round(pv.scrollTop + r.top + fraction * r.height - top)
    pvSelfWrite(pv)
  }
  if (!bar.getAnimations().length) releasePreviewBar()
}
let pvBarHeight = 0
new ResizeObserver(() => {
  const height = $('pvFor').offsetHeight
  if (height === pvBarHeight) return
  pvBarHeight = height
  followPreviewBar()
}).observe($('pvFor'), { box: 'border-box' })
for (const ev of ['transitionend', 'transitioncancel']) $('pvFor').addEventListener(ev, followPreviewBar)
for (const ev of ['wheel', 'pointerdown', 'touchstart', 'keydown']) $('preview').addEventListener(ev, releasePreviewBar, { passive: true })
function updatePreviewBar() {
  if (pvHoldBar) return // opening a chapter mid-drag must not move text under the pointer
  const tab = !!activeFile && !!docId && !tplName
  const bar = $('pvFor')
  if (tab) bar.textContent = t('preview.forDoc', { title: (docTitle || $('title').textContent).replace(/\.typ$/i, '') + '.typ' })
  if (bar.classList.contains('on') === tab) return
  pvBarScroll = previewBarAnchor($('preview'))
  bar.classList.toggle('on', tab)
  bar.setAttribute('aria-hidden', String(!tab))
}
function updateFileView() {
  const file = !!tplName // personal module without a document: no preview; file tabs of a document keep the document preview
  document.body.classList.toggle('file-view', file)
  if (file) { clearTimeout(renderT); window.__pvQueued = false; ++renderN }
  $('viewSeg').style.display = file || !docId ? 'none' : ''
  $('pvTools').style.display = file || !docId ? 'none' : ''
  $('cBadge').hidden = !!activeFile && !TEXT_EXT.test(activeFile)
  updatePreviewBar()
  const filename = tplName || (activeFile ? tabName(activeFile) : (docTitle || 'document').replace(/\.typ$/i, '') + '.typ')
  const extension = fileExt(filename)
  paintImageFile(filename)
  $('fontBtn').classList.toggle('type-hidden', $('cmWrap').hidden) // font slider belongs to the source view, not the rendered files
  $('dlTyp').dataset.extension = extension
  $('dlTyp').dataset.kind = file ? 'file' : 'document'
  $('dlTyp').textContent = extension ? '.' + extension : filename.split('/').pop()
  $('dlZip').style.display = docProject && !tplName ? '' : 'none'
  for (const id of ['dlPdf', 'dlPng', 'dlSvg']) $(id).style.display = file || !docId ? 'none' : ''
  if (docId && !openedTrashed) $('histBtn').style.display = ''
  if (!tplName && docId) { // topbar shows the active file, doc title stays in docTitle
    const want = activeFile ? tabName(activeFile) : docTitle
    if (want && $('title').textContent !== want) {
      if (activeFile) { // split spans keep the extension visible no matter how long the stem is
        $('title').classList.add('nameSplit')
        $('title').replaceChildren(...nameSplitEl('', want).childNodes)
      } else { $('title').classList.remove('nameSplit'); $('title').textContent = want }
    }
    const p = projects.find(x => x.id === docProject)
    $('renBtn').style.display = activeFile ? (p && projectEditable(p) && !openedTrashed && !window.changeSession ? '' : 'none') : (docRole === 'owner' && !openedTrashed ? '' : 'none')
    paintCrumb()
  }
  paintFileInfo()
}
