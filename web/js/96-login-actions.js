// --- Login / Buttons ---
function paintMe() { // own blob in user box (image not color, missing = color)
  const dot = $('meDot')
  paintAvatar(dot, user || '?', colOf(user || '?'))
  dot.title = t('login.meSelf', { name: user || '?' }) // aria-hidden: name lives in #who
  const who = $('who')
  who.innerHTML = ''
  who.appendChild(document.createTextNode(user || ''))
  const sub = document.createElement('small')
  sub.textContent = t('login.settingsLink')
  who.appendChild(sub)
}
let avatarV = 0
const avUrl = n => `/api/avatar/${encodeURIComponent(n)}?v=${avatarV}`
const avProbes = new Map() // name|version -> Promise<bool>: does this person have an image? one request each, not one per render
function avProbe(n) {
  const key = `${n}|${avatarV}`
  if (avProbes.has(key)) return avProbes.get(key)
  if (globalThis.navigator?.onLine === false) return Promise.resolve(false) // offline: spare the request, a later render retries
  avProbes.set(key, new Promise(res => {
    const done = (img, sure) => { if (!sure) avProbes.delete(key); res(img) } // unsure (network down, 5xx): entry dropped, a later render retries
    fetch(avUrl(n)).then(r => done(r.ok, r.ok || r.status === 404)).catch(() => done(false, false)) // 200/404 are final; anything else may recover without a reload
  }))
  return avProbes.get(key)
}
function paintAvatar(node, n, c) { // initials on the color blob; once the image is known to exist it replaces them (no letters over a photo)
  const key = `${n}|${avatarV}`
  node.dataset.av = key
  node.style.background = c
  node.textContent = (n || '?').slice(0, 2).toUpperCase()
  if (n === user && !avatarV) return // own account without an image: nothing to fetch
  avProbe(n).then(ok => {
    if (!ok || node.dataset.av !== key) return
    node.style.background = `${c} url("${avUrl(n)}") center/cover`
    node.textContent = ''
  })
}
let regMode = false
const joinToken = () => new URLSearchParams(location.search).get('join') || '' // an invite link also admits its holder on an invite-only server
$('showPw').onclick = () => {
  const on = $('p').type === 'password'
  $('p').type = on ? 'text' : 'password'
  $('showPw').classList.toggle('on', on)
  $('showPw').setAttribute('aria-pressed', String(on))
  const label = t(on ? 'shell.hidePw' : 'shell.showPw')
  $('showPw').setAttribute('aria-label', label)
  $('showPw').title = label
}
let linkSignup = false
function paintRegFields() { // the join link itself admits the new account when the server says so (auth config)
  const code = regMode && !(joinToken() && linkSignup)
  $('inv').style.display = code ? '' : 'none'
  $('regHint').style.display = code ? '' : 'none'
}
$('mode').onclick = e => {
  e.preventDefault(); regMode = !regMode
  $('go').textContent = regMode ? t('login.signUp') : t('login.signIn')
  $('mode').innerHTML = regMode ? t('login.haveAccount') : t('login.noAccount')
  paintRegFields()
  $('err').textContent = ''
}
async function login(u, p) {
  const go = $('go'), mode = $('mode')
  go.disabled = true; mode.disabled = true; go.textContent = regMode ? t('login.signingUp') : t('login.signingIn')
  try {
    const body = regMode ? { username: u, password: p, invite: $('inv').value.trim() || joinToken() || undefined } : { username: u, password: p }
    const d = await api('POST', regMode ? '/api/register' : '/api/login', body)
    user = d.user // session via cookie only (HttpOnly)
    $('p').value = ''; $('inv').value = ''; if ($('u')) $('u').value = ''
    try { const who = user, me = await api('GET', '/api/me'); avatarV = me.hasAvatar ? 1 : 0; hasPassword = me.has_password !== false; importReady = !!me.import_files; loadSpell(me.spell_language, who) } catch (e) {} // avatar must show without reload
    const loginEl = $('login'); if (loginEl) { loginEl.style.display = 'none'; loginEl.remove?.() }
    $('app').classList.add('on')
    for (const id of ['q', 'wsQ', 'modQ', 'reviewQ', 'srcQ', 'fQ', 'fR', 'mInp']) { const n = $(id); if (n) { n.disabled = false; n.value = '' } }
    cm.measure() // built hidden (login): remeasure sync now, else cursor/clicks off
    paintMe()
    const hadJoin = !!new URLSearchParams(location.search).get('join') || remoteBoot()
    try { await sidebar(); } catch (e) {}
    loadInbox().catch(() => {}) // bell + unread count do not wait for the SSE stream
    loadServerFonts()
    watchSidebar()
    await loadTpl(); const joined = await checkJoin()
    if (openN === 0 && !docId && !tplName && !hadJoin && !joined) {
      const pick = (lastOwn.find(x => x.title === 'Tutorial') || lastOwn[0] || lastShared[0])
      if (pick) openDoc(pick.id)
    }
  } finally { go.disabled = false; mode.disabled = false; go.textContent = regMode ? t('login.signUp') : t('login.signIn') }
}
$('login').onsubmit = e => { e.preventDefault(); login($('u').value, $('p').value).catch(err => $('err').textContent = err.message) }
$('out').onclick = () => api('POST', '/api/logout').then(() => { // a failed logout keeps the session: say so, never reload into it as if signed out
  try { clearTimeout(sideESTimer); sideES?.close(); sideES = null } catch (e) {}
  try { sessionStorage.setItem('typst_logged_out', '1') } catch (e) {}
  try { // an explicit logout drops #token (or the legacy ?token) from this tab; a bookmark still has it
    const q = new URLSearchParams(location.search), h = new URLSearchParams((location.hash || '').replace(/^#/, ''))
    const hadQ = q.has('token'), hadH = h.has('token')
    if (hadQ) q.delete('token')
    if (hadH) h.delete('token')
    if (hadQ || hadH) {
      const rest = q.toString(), hash = h.toString()
      history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + (hash ? '#' + hash : ''))
    }
  } catch (e) {}
  location.reload()
}).catch(e => toast(e.message))
let renBusy = false // double-click: no second dialog/POST while one rename flies
$('renBtn').onclick = async () => { // rename inline right in the header (owner / editable file / module)
  if (renBusy) return; renBusy = true
  try {
    const host = $('docCrumb')
    if (tplName) { await renamePersonalResource(tplName, host); return }
    if (activeFile) { await renameProjectEntry(projects.find(x => x.id === docProject), activeFile, host); return }
    if (!docId || docRole !== 'owner') return
    const cur = (typeof docTitle !== 'undefined' && docTitle) || $('title').textContent
    await renameProjectDocument({ id: docId, title: cur }, host)
  } catch (e) { toast(e.message) } finally { renBusy = false }
}
$('wsDot').onclick = async () => { // cloud click: save now, but never submit a change package or suggestion (Ctrl+S does that)
  if (window.changeSession || window.suggestionDraft) return
  const d = $('wsDot'), t0 = Date.now()
  clickSaving = true; d.classList.add('is-saving')
  try { await (tplName ? flushTpl() : saveNow()) } finally { setTimeout(() => { clickSaving = false; d.classList.remove('is-saving') }, Math.max(0, 600 - (Date.now() - t0))) } // min 600ms: the spin stays visible
}
function askNewDoc({ project = false, template = 'blank', file = null } = {}) {
  return new Promise(res => {
    if (askRes) askRes(null)
    const prev = document.activeElement
    const ov = $('modal'); ov.style.display = 'flex'; modalInert(true)
    const head = project ? t('docs.newProjectTitle') : t('docs.newDocTitle')
    $('mHead').textContent = head
    const label = el('label', 'galName', project ? t('gallery.projectName') : t('docs.titlePh')); label.htmlFor = 'mInp'
    const inp = $('mInp'); inp.style.display = ''; inp.value = head; inp.placeholder = label.textContent; inp.maxLength = 100
    inp.removeAttribute('aria-label'); inp.before(label)
    const row = document.querySelector('#mCard .mRow'); row.style.display = ''
    const yes = $('mYes'); yes.disabled = false; yes.style.background = ''; yes.style.color = ''
    yes.textContent = project ? t('gallery.createProject') : t('common.create')
    const gallery = templateGallery(template, project, inp, yes)
    inp.after(gallery.rail, gallery.stage)
    const close = icoBtn('mCloseX', ICO_X); close.setAttribute('aria-label', t('common.close'))
    $('mHead').after(close)
    const done = v => {
      ov.style.display = 'none'; modalInert(false); askRes = null
      $('mNo').onclick = yes.onclick = inp.onkeydown = null
      yes.disabled = false
      close.remove(); label.remove(); gallery.close(); inp.removeAttribute('maxlength')
      prev?.focus?.(); res(v)
    }
    askRes = () => done(null)
    close.onclick = $('mNo').onclick = () => done(null)
    yes.onclick = () => { if (!gallery.convert()) done(gallery.result()) }
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); yes.click() } }
    if (mobileLayout.matches) gallery.focus()
    else { inp.focus(); inp.select() }
    if (file) gallery.choose(file)
  })
}
function askNewTpl(uploadName, headTitle) { // one dialog: name + folder radio (like askNewDoc, not 3 cascades)
  return new Promise(res => {
    if (askRes) askRes(null)
    const prev = document.activeElement
    const ov = $('modal'); ov.style.display = 'flex'; modalInert(true)
    $('mHead').textContent = headTitle || (uploadName ? t('files.upload') : t('templates.newTitle'))
    const inp = $('mInp'); inp.style.display = ''; inp.value = uploadName || ''; inp.placeholder = t('templates.namePh'); inp.setAttribute('aria-label', t('templates.nameAria'))
    const row = document.querySelector('#mCard .mRow'); row.style.display = ''
    const yes = $('mYes'); yes.disabled = false; yes.textContent = t('common.create'); yes.style.background = ''; yes.style.color = ''
    const box = document.createElement('div'); box.id = 'mExtra'
    $('mCard').insertBefore(box, row)
    const done = v => { ov.style.display = 'none'; modalInert(false); box.remove(); askRes = null; prev?.focus?.(); res(v) }
    askRes = () => done(null)
    $('mNo').onclick = () => done(null)
    yes.onclick = () => { done({ name: inp.value, folder: '' }) }
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); yes.onclick() } }
    inp.focus()
    if (inp.value) inp.setSelectionRange(nameStemStart(inp.value), nameStemEnd(inp.value)) // suggested name selected, extension stays out
  })
}
function openNewResourceMenu(anchor) {
  if (!window.showMenuAt) { newResource('resource'); return }
  window.showMenuAt(anchor, fileTypeMenuItems(ext => newResource('resource', ext).catch(e => toast(e.message))), 'left')
}
async function newProjectFromMenu(template, file) {
  const r = await askNewDoc({ project: true, template, file })
  if (!r) return
  const b = $('new'); b.disabled = true
  try {
    const title = r.title.trim() || t('projects.new')
    if (r.documents) {
      const result = await importProjectZip(r.file, title, r.documents)
      return await openImportedProject(result)
    }
    const content = r.file ? await r.file.text() : galleryContent(r.tpl)
    openDoc((await api('POST', '/api/docs/create', { title, content, folder: '' })).id)
  } catch (e) { toast(e.message) } finally { b.disabled = false }
}
window.newProjectFromMenu = newProjectFromMenu // menubar proxy (classic ui-layer): File > New project opens the centered dialog
$('new').onclick = e => { e.stopPropagation(); newProjectFromMenu() }
let upBusy = false // double-click: no second doc
$('upDoc').onclick = () => $('docPick').click()
const PROJECT_ZIP_MB = 100
async function zipPreview(f, project = '') {
  if (f.size > PROJECT_ZIP_MB * 1024 * 1024) throw new Error(t('gallery.maxZip', { mb: PROJECT_ZIP_MB }))
  const body = new FormData(); body.append('f', f)
  const response = await fetch('/api/zip-preview', { method: 'POST', body })
  if (!response.ok) throw new Error(expMsg(await response.text()))
  const { entries, suggested, included_by: includedBy = {}, others = [], git = {}, tex = [] } = await response.json()
  const box = el('div', 'mBody zipDocs')
  box.append(el('p', 'mText', t(entries.length ? 'docs.zipDocsNote' : 'docs.zipNoTyp')))
  const list = el('div', 'zipList')
  const checks = entries.map(path => {
    const label = el('label', 'mCheck'), check = document.createElement('input'), cut = path.lastIndexOf('/') + 1
    check.type = 'checkbox'; check.value = path; check.checked = suggested.includes(path)
    const name = el('span', 'zipName')
    if (cut) name.append(el('span', 'zipDir', path.slice(0, cut)))
    name.append(path.slice(cut))
    label.append(check, name)
    if (includedBy[path]) label.append(el('span', 'zipHint', t('docs.zipIncludedBy', { name: includedBy[path] })))
    list.append(label)
    return check
  })
  if (entries.length) box.append(list)
  if (entries.length && others.length) {
    const names = others.slice(0, 3).join(', ') + (others.length > 3 ? ', …' : '')
    box.append(el('p', 'mNote', t(others.length === 1 ? 'docs.zipOtherOne' : 'docs.zipOtherMany', { n: others.length, names })))
  }
  if (!project && git.remote) box.append(el('p', 'mNote', t('docs.zipGitRemote', { remote: git.remote, branch: git.branch }))) // a new project keeps the ZIP's Git history and remote
  else if (!project && git.history) box.append(el('p', 'mNote', t('docs.zipGitHistory')))
  return { box, texts: git.history ? [] : importZipTexts(entries, others, f.size, tex), count: entries.length + others.length, selected: () => checks.filter(c => c.checked).map(c => c.value) }
}
async function zipDocuments(f, project = '', preview = null) { // ticked files become documents, the rest project files (null = cancelled)
  preview ||= await zipPreview(f, project)
  const head = project ? t('docs.zipInto', { name: f.name, project }) : t('docs.zipNew', { name: f.name.replace(/\.zip$/i, '') })
  if (!await ask(head, { noInput: true, body: preview.box, ok: t('docs.zipImport') })) return null
  return preview.selected()
}
async function importProjectZip(f, name, documents) {
  const body = new FormData(); body.append('f', f); body.append('name', name); body.append('documents', JSON.stringify(documents))
  const response = await fetch('/api/docs/import-zip', { method: 'POST', body })
  if (!response.ok) throw new Error(expMsg(await response.text()))
  return response.json()
}
async function openImportedProject(result) {
  revealProject(result.project_id); saveShut()
  if (result.id) await openDoc(result.id)
  await sidebar()
}
async function importUpload(f) {
  if (!f || upBusy) return
  upBusy = true
  try {
    if (importable(f.name)) { newProjectFromMenu('blank', f); return }
    if (/\.zip$/i.test(f.name)) {
      const preview = await zipPreview(f)
      if (preview.texts.length) { newProjectFromMenu('blank', f); return }
      const documents = await zipDocuments(f, '', preview)
      if (documents == null) return
      const result = await importProjectZip(f, f.name, documents)
      upBusy = false // opening and repainting must not swallow the next upload
      return await openImportedProject(result)
    }
    if (f.size > (TEXT_EXT.test(f.name) ? roomMax(f.name) : 10 * 1024 * 1024)) { toast(t(TEXT_EXT.test(f.name) ? 'docs.maxKb' : 'docs.maxBinary')); return }
    if (!TEXT_EXT.test(f.name)) { await uploadToProject([f]); return }
    const txt = await f.text(), isTyp = /\.typ$/i.test(f.name), doc = docId, epoch = openN
    const targets = []
    if (isTyp) targets.push(['doc', t('docs.pickDoc'), t('docs.pickDocSub')])
    targets.push(['resource', t('files.uploadResource'), t('files.uploadResourceD')])
    if (docProject && !docResReadonly && !openedTrashed) targets.push(['file', t('files.uploadLocal'), t('files.uploadLocalD')])
    const i = await pickPop(t('files.uploadTarget'), targets.map(x => [x[1], x[2]]), $('upDoc'))
    if (i == null || !targets[i]) return
    const target = targets[i][0]
    if (target === 'file') { if (doc === docId && epoch === openN) { const path = await upText(f); if (path) await switchTab(path) } return }
    if (target === 'resource') {
      if (f.size > TEXT_MAX) { toast(t('docs.maxKb')); return } // a global module holds less than a project's .bib
      const r = await askNewTpl(f.name)
      if (!r || !r.name.trim()) return
      await loadTpl()
      if (myTpl.some(x => x.name === r.name.trim())) { toast(t('common.nameExists')); return }
      const result = await api('POST', '/api/templates', { name: r.name.trim(), content: txt, folder: '' })
      await loadTpl(); sidebar(); openTpl(result.name || r.name.trim()); return
    }
    const ttl = f.name.replace(/\.typ$/i, '').slice(0, 100)
    const name = await ask(t('docs.newDocTitle'), { value: ttl, ph: t('docs.titlePh'), ok: t('common.create'), selectAll: true })
    if (name == null) return
    openDoc((await api('POST', '/api/docs/create', { title: name.trim() || ttl, content: txt, folder: '' })).id)
  } catch (e) { toast(e.message) } finally { upBusy = false }
}
$('docPick').onchange = async () => {
  const files = [...$('docPick').files]; $('docPick').value = ''
  if (!files.length || upBusy) return
  if (files.length === 1) { await importUpload(files[0]); return }
  upBusy = true
  try { await uploadToProject(files) } catch (e) { toast(e.message) } finally { upBusy = false }
}
$('del').onclick = async () => {
  const doc = docId, resource = tplName, epoch = openN
  if (docId && isSourceTab(activeFile)) { const pdf = srcPdf(activeFile); if (pdf && srcMayAttach()) await removeSource(null, pdf); return }
  if (window.changeSession || window.suggestionDraft) {
    if (activeFile) await deleteProjectEntry({ id: docProject }, activeFile)
    else await stageDocumentDelete(doc)
    return
  }
  if (tplName) { // delete open template (reversible in trash)
    let res
    try { res = await api('DELETE', '/api/templates/' + encodeURIComponent(resource)) }
    catch (e) { toast(e.message); return }
    if (resource !== tplName || epoch !== openN) { loadTpl(); return }
    tplName = ''; tplDirty = false; clearTimeout(tplT)
    closeView(); $('viewSeg').style.display = '' // segment back: no doc, but view selectable
    await loadTpl(); sidebar()
    toast(t('docs.moveTrash'), res?.trash_id ? () => api('POST', `/api/trash/${res.trash_id}/restore`, {}).then(() => { loadTpl(); sidebar() }).catch(e => toast(e.message)) : null, t('docs.restore'), 8000)
    return
  }
  if (openedTrashed) {
    if (!await ask(t('docs.delGone'), { noInput: true, ok: t('common.delete'), danger: true })) return
  }
  if (!doc || doc !== docId || epoch !== openN) return
  const wasTrashed = openedTrashed
  api('DELETE', `/api/docs/${doc}`).then(() => {
    if (doc === docId) closeView()
    sidebar()
    if (!wasTrashed) toast(t('docs.moveTrash'), () => api('POST', `/api/docs/${doc}/restore`, {}).then(() => { sidebar(); openDoc(doc) }).catch(e => toast(e.message)), t('docs.restore'), 8000)
  }).catch(e => toast(e.message))
}
setInterval(() => {
  loadProjectComments()
  if (!docId) return
  loadComments().catch(e => console.warn('comments poll failed', e))
  if (docProject && navigator.onLine !== false) {
    const doc = docId, before = lastMedia
    loadProjectFiles(true).then(ok => { if (ok && doc === docId && before !== lastMedia) queueRender() }).catch(() => {})
  }
}, POLL_MS)
const unsafeState = () => { // edits that may not have reached the server yet
  if (window.changeSession?.dirty || window.suggestionDraft?.changed || tplDirty || tabDirty || fileLive?.dirty) return true
  const s = $('save').textContent || ''
  if (!docId && !tplName) return false
  if (openedTrashed || docRole === 'reviewer') return false
  if (ytext && mainEdited && !roomFits(ytext)) return true
  const dirtyMark = ['…', t('docs.offlineRetry'), t('docs.saveError', { msg: '' })]
  if (!dirtyMark.some(m => m && s.startsWith(m))) return false
  return !(prov && prov.wsconnected && synced && !activeFile && !tplName) // live the document text: Yjs already carried it
}
addEventListener('beforeunload', e => { if (unsafeState()) { e.preventDefault(); e.returnValue = '' } }) // offline/failed save: browser asks before closing
addEventListener('pagehide', () => { // stash latest edits, 2s save may still be pending
  stashMain()
  try { // file/template tab with unsaved edits: stash a copy (keepalive below may fail, switchTab offers restore)
    if (docId && activeFile && tabDirty) lsSet(fileStashKey(docId, activeFile), JSON.stringify({ t: Date.now(), user, c: getT() }))
    stashFileLive(fileLive)
  } catch (e) {}
  const head = { 'Content-Type': 'application/json' }
  if (tplName && tplDirty) {
    lsSet(resourceStashKey(tplName), JSON.stringify({ t: Date.now(), c: getT() }))
    fetch('/api/templates', { method: 'POST', headers: head,
      body: JSON.stringify({ name: tplName, content: getT(), ...(tplVer ? { version: tplVer } : {}) }), keepalive: true })
  } else if (docId && activeFile && tabDirty && tabCanEdit(activeFile)) {
    fetch(tabReq(activeFile), { method: 'PUT', body: getT(), keepalive: true })
  } // the live document text: Yjs persists it; a forced REST save of this tab's snapshot could overwrite a peer's newer edit
})

function oidcErrMsg(code) {
  if (code === 'access_denied') return t('login.oidcAccessDenied')
  if (code === 'registration_disabled') return t('login.oidcRegDisabled')
  if (code === 'state_invalid') return t('login.oidcStateInvalid')
  if (code === 'rate_limited') return t('login.oidcRateLimited')
  return t('login.oidcFailed')
}
function checkOidcError() {
  const q = new URLSearchParams(location.search)
  if (!q.has('oidc_error')) return false
  const code = q.get('oidc_error') || ''
  q.delete('oidc_error')
  const rest = q.toString()
  history.replaceState(null, '', location.pathname + (rest ? '?' + rest : ''))
  $('err').textContent = oidcErrMsg(code)
  return true
}
function consumeLoggedOut() {
  try {
    const v = sessionStorage.getItem('typst_logged_out') === '1'
    if (v) sessionStorage.removeItem('typst_logged_out')
    return v
  } catch (e) { return false }
}
function loadAuthConfig(hadOidcErr, hadInvite, hadLogout = consumeLoggedOut(), badToken = false) {
  return api('GET', '/api/auth/config').then(cfg => {
    if (!cfg) return
    linkSignup = !!cfg.invite_links; paintRegFields()
    const oidc = cfg.oidc || {}
    const joinTok = new URLSearchParams(location.search).get('join') || ''
    const oidcHref = '/api/oidc/login' + (joinTok ? '?join=' + encodeURIComponent(joinTok) : '')
    if (oidc.enabled) {
      const btn = $('oidcBtn')
      if (btn) {
        btn.textContent = t('login.signInWith', { provider: oidc.provider_name || t('login.ssoDefault') })
        btn.href = oidcHref
      }
      $('oidcBox').style.display = ''
      $('oidcBox').classList.toggle('only', cfg.password_login === false)
      if (oidc.auto_redirect && !hadOidcErr && !hadInvite && !hadLogout && !badToken) {
        location.assign(oidcHref)
        return
      }
    }
    if (cfg.password_login === false) {
      $('pwLoginFields').style.display = 'none'
      $('oidcSep').style.display = 'none'
    } else if (cfg.registration === 'closed') {
      if (regMode) {
        $('mode').click()
        $('inv').value = ''
      }
      $('mode').style.display = 'none'
    }
  }).catch(e => console.warn('auth-config', e))
}
const hadOidcErr = checkOidcError()
const hadInvite = new URLSearchParams(location.search).has('invite')
const readTok = new URLSearchParams(location.search).get('read')
if (readTok) {
  Promise.resolve(openReadView(readTok)).finally(() => { window.__ready = true })
} else {
  $('joinNote').hidden = !joinToken()
  checkInvite() // ?invite=CODE: registration view + prefilled code (join handled separately by checkJoin)
  let tokenInvalid = false, bootOpen = null // bootOpen: the document of the last visit, opened again
  function bootSession() { // #token= stays in the URL: exchange it for a cookie, then use the normal session path
    let token = ''
    try {
      const h = new URLSearchParams((location.hash || '').replace(/^#/, ''))
      token = h.get('token') || new URLSearchParams(location.search).get('token') || ''
      const q = new URLSearchParams(location.search)
      if (q.has('token')) { q.delete('token'); const rest = q.toString(); history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + location.hash) } // the legacy query form reaches request logs and history: drop it, the cookie carries the session
    } catch (e) {}
    if (!token) return api('GET', '/api/me')
    return api('POST', '/api/login/token', { token })
      .catch(e => { if (e.status === 401) tokenInvalid = true })
      .then(() => api('GET', '/api/me'))
  }
  bootSession().then(async d => { // session via cookie only (HttpOnly)
    user = d.user; avatarV = d.hasAvatar ? 1 : 0; hasPassword = d.has_password !== false; importReady = !!d.import_files; loadSpell(d.spell_language) // persist avatar across reloads
    const loginEl = $('login'); if (loginEl) { loginEl.style.display = 'none'; loginEl.remove?.() }
    $('app').classList.add('on')
    for (const id of ['q', 'wsQ', 'modQ', 'reviewQ', 'srcQ', 'fQ', 'fR', 'mInp']) { const n = $(id); if (n) { n.disabled = false; n.value = '' } }
    cm.measure() // see above: built hidden -> remeasure sync
    paintMe()
    const hadJoin = !!new URLSearchParams(location.search).get('join') || remoteBoot()
    try { await sidebar(); } catch (e) {}
    loadInbox().catch(() => {}) // bell + unread count do not wait for the SSE stream
    loadServerFonts()
    watchSidebar()
    await loadTpl(); const joined = await checkJoin()
    if (location.hash === '#inbox') {
      history.replaceState(null, '', location.pathname + location.search)
      $('inboxBtn').click()
    } else if (!docId && !openingDoc && !tplName && !hadJoin && !joined && bootDoc?.user === user && [...lastOwn, ...lastShared].some(x => x.id === bootDoc.id)) bootOpen = openDoc(bootDoc.id, { keepMenu: true })
  }).catch(e => { console.warn('session restore failed', e); return loadAuthConfig(hadOidcErr, hadInvite, undefined, tokenInvalid).then(() => { if (tokenInvalid) $('err').textContent = t('login.linkInvalid') }) })
    .finally(async () => { try { await bootOpen } finally { window.__ready = true } }) // test hook: login form usable, or sidebar painted and the last document open again
  try { (window.requestIdleCallback || (fn => setTimeout(fn, 1500)))(() => { if (!window.__noWarm && (typeof matchMedia !== 'function' || matchMedia('(pointer:fine)').matches)) ensureTypst().catch(() => {}) }) } catch (e) {} // warm compiler when idle on desktop: iPad avoids duplicate 42 MB bundle + WASM alongside the worker; browser tests skip it with __noWarm
}
window.__booted = true // module alive: login guard in classic script stands down
document.getElementById('booterr')?.remove() // module running: remove boot error box
