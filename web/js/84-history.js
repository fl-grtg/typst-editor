function historyUrl(doc = docId) {
  const project = projects.find(p => p.id === docProject)
  return docProject && project?.role !== 'guest' ? `/api/projects/${docProject}/snapshots` : `/api/docs/${doc}/snapshots`
}
// --- History: save state, view diff, restore ---
function histMarker() {
  const marker = el('span', 'histMarker')
  marker.innerHTML = svgI('<circle cx="8" cy="8" r="6.8" stroke-width="2.4"/>')
  return marker
}
let histSeq = 0, histOpening = false, histComparing = false
function cancelHistOpen() {
  if (!histOpening) return
  histOpening = false; histSeq++
  $('histBtn').setAttribute('aria-busy', 'false')
}
$('histBtn').onclick = e => {
  e.stopPropagation()
  if (histOpening) { cancelHistOpen(); return }
  if ($('histPop').style.display !== 'none') { histSeq++; showPop('histPop'); return }
  hidePops(); closePop(true)
  renderHist(true)
}
async function renderHist(open = false) {
  const doc = docId, epoch = openN, project = docProject, seq = ++histSeq
  if (!doc) { cancelHistOpen(); return }
  if (open) {
    histOpening = true
    $('histBtn').setAttribute('aria-busy', 'true')
  }
  const shouldOpen = histOpening
  const canEdit = ['owner', 'editor'].includes(projects.find(p => p.id === project)?.role || docRole)
  const isOwner = projects.find(p => p.id === project)?.role === 'owner'
  let list = [], git = { git: false, remote: false }, loadErr = ''
  try { const r = await api('GET', historyUrl(doc)); list = r.snapshots; git = { git: !!r.git, remote: !!r.remote } }
  catch (e) { loadErr = e.message }
  if (seq !== histSeq) return
  if (shouldOpen) {
    histOpening = false
    $('histBtn').setAttribute('aria-busy', 'false')
  }
  if (doc !== docId || epoch !== openN) return
  const p = $('histPop')
  if (!shouldOpen && p.style.display === 'none') return
  const frag = document.createDocumentFragment()
  const body = el('div', 'histList')
  const fade = () => {
    const top = body.scrollTop, bottom = body.scrollHeight - body.clientHeight - top
    body.classList.toggle('moreAbove', top > 1)
    body.classList.toggle('moreBelow', bottom > 1)
  }
  hideVerCard()
  body.onscroll = () => { hideVerCard(); fade() }
  const top = el('div', 'sTop'), save = icoBtn('save', ICO_PLUS)
  const saveLabel = el('span', null, t('history.saveSnap'))
  save.append(saveLabel)
  top.append(el('b', null, t('history.title')))
  const doSave = async label => {
    if (doc !== docId || epoch !== openN || save.disabled) return
    save.disabled = true; saveLabel.textContent = t('history.saving')
    try {
      if (!await flushTab() || !await flushTpl() || doc !== docId || epoch !== openN) return
      await api('POST', historyUrl(doc), label ? { label } : {})
      if (doc === docId && epoch === openN) await renderHist()
    } catch (e) { toast(e.message) }
    finally { save.disabled = false; saveLabel.textContent = t('history.saveSnap') }
  }
  save.onclick = () => {
    if (!historyUrl(doc).includes('/projects/')) return doSave('')
    const row = el('form', 'srow histDraft'), fields = el('div', 'histCompare')
    const inp = el('input')
    inp.placeholder = t('history.namePh'); inp.maxLength = 100; inp.setAttribute('aria-label', inp.placeholder)
    fields.append(inp)
    const go = icoBtn('histMore', ICO_CHECK), cancel = icoBtn('histMore', ICO_X)
    go.type = 'submit'; go.title = t('common.save'); go.setAttribute('aria-label', go.title)
    cancel.type = 'button'; cancel.title = t('common.cancel'); cancel.setAttribute('aria-label', cancel.title)
    cancel.onclick = e => {
      e.stopPropagation()
      row.remove(); fade(); save.focus()
    }
    row.onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); cancel.click() } }
    row.onsubmit = async e => {
      e.preventDefault()
      go.disabled = cancel.disabled = inp.disabled = true
      await doSave(inp.value.trim())
      go.disabled = cancel.disabled = inp.disabled = false
    }
    row.append(histMarker(), fields, go, cancel)
    body.prepend(row)
    body.scrollTop = 0; fade()
    inp.focus()
  }
  if (canEdit) top.appendChild(save)
  if (historyUrl(doc).includes('/projects/') && isOwner) {
    const set = icoBtn('histSet', ICO_SLIDERS); set.title = t('history.settings'); set.setAttribute('aria-label', set.title)
    set.onclick = () => versionSettings(project)
    top.appendChild(set)
  }
  frag.appendChild(top)
  if (loadErr) {
    body.appendChild(el('div', 'srow', t('history.loadError', { msg: loadErr })))
    frag.appendChild(body)
    p.replaceChildren(frag)
    if (shouldOpen) showPop('histPop')
    fade()
    return
  }
  if (!list.length) { const em = el('div', 'histEmpty'); em.textContent = t('history.autoHint'); body.appendChild(em) }
  const projUrl = historyUrl(doc).includes('/projects/')
  const canDelete = s => projUrl ? canEdit && (isOwner || s.author === user) : docRole === 'owner'
  const selected = new Set(), rows = []
  const selectedVersions = () => list.filter(v => selected.has(v.id)) // newest first, independent of click order
  let anchor = -1
  function paintSelection() {
    hideVerCard()
    rows.forEach((row, i) => {
      const active = selected.has(list[i].id)
      row.classList.toggle('selected', active)
      row.querySelector('.histCompare')?.setAttribute('aria-pressed', String(active))
    })
  }
  async function deleteVersions(ids) {
    hideVerCard()
    const prompt = ids.length === 1 ? t('history.delSnapConfirm') : t('history.deleteMany', { n: ids.length })
    if (!await ask(prompt, { noInput: true, ok: t('common.delete'), danger: true })) return
    if (doc !== docId || epoch !== openN || !body.isConnected) return
    try {
      if (ids.length === 1) await api('DELETE', `${historyUrl(doc)}/${ids[0]}`)
      else await api('POST', `${historyUrl(doc)}/delete`, { ids })
      if (doc === docId && epoch === openN) await renderHist()
    } catch (e) { toast(e.message) }
  }
  body.onkeydown = e => {
    if (!selected.size || e.target.tagName === 'INPUT') return
    if (e.key === 'Delete') {
      e.preventDefault(); e.stopPropagation()
      if (selectedVersions().every(canDelete)) deleteVersions([...selected])
    }
    if (e.key === 'Escape') { e.stopPropagation(); selected.clear(); anchor = -1; paintSelection() }
  }
  list.forEach((s, index) => {
    const row = el('div', 'srow')
    rows.push(row)
    const compare = async (sid = s.id, after) => {
      if (histComparing) return
      histComparing = true
      try {
        if (projUrl) await openChanges({ url: historyUrl(doc), sid, after, list })
        else await showDiff(sid, row, doc, after)
      } finally { histComparing = false }
    }
    const tx = el('button', 'histCompare')
    const when = versionDateTime(s.created_at)
    const name = versionName(s)
    tx.append(el('span', 'nm', name), el('time', null, when))
    tx.setAttribute('aria-label', [t('history.compare'), name, when, s.label && versionKind(s), s.summary].filter(Boolean).join(', '))
    tx.onclick = e => {
      const toggle = e.ctrlKey || e.metaKey
      if (!toggle && !e.shiftKey) {
        if (selected.size) { selected.clear(); paintSelection() }
        anchor = index
        return compare()
      }
      if (e.shiftKey && anchor >= 0) {
        if (!toggle) selected.clear()
        for (let i = Math.min(anchor, index); i <= Math.max(anchor, index); i++) selected.add(list[i].id)
      } else {
        anchor = index
        if (selected.has(s.id)) selected.delete(s.id)
        else selected.add(s.id)
      }
      paintSelection()
    }
    row.append(histMarker(), tx)
    const gitRun = async (action, done) => {
      try { await api('POST', `${historyUrl(doc)}/${s.id}/${action}`); toast(t(done)); if (doc === docId && epoch === openN) renderHist() }
      catch (e) { toast(gitError(e)) }
    }
    const doRestore0 = async () => {
      if (!await ask(t('history.restoreConfirm'), { noInput: true, ok: t('common.ok') })) return
      if (doc !== docId || epoch !== openN) return
      if (!await flushTab()) return
      const doRestore = async force => {
        if (doc !== docId || epoch !== openN) return
        try { await api('POST', `${historyUrl(doc)}/${s.id}/restore`, { ...(force ? { force: true } : {}) }); if (doc === docId && epoch === openN) { await sidebar(); const p = projects.find(p => p.id === project); const next = p?.documents.find(d => d.id === doc)?.id || p?.documents[0]?.id; if (next) openDoc(next); else closeView() } } // server saves the pre-restore snapshot atomically
        catch (e) {
          if (e.status === 409 && !force) toast(t('history.conflict'), () => doRestore(true), t('history.forceRestore'))
          else toast(t('history.restoreFail', { msg: e.message }), () => doRestore(force), t('common.retry'))
        }
      }
      doRestore()
    }
    const rename = () => {
      hideVerCard()
      const cur = s.label === 'Before restore' ? '' : s.label || ''
      const inp = el('input', 'renameInput')
      inp.value = cur; inp.placeholder = t('history.namePh'); inp.maxLength = 100
      inp.setAttribute('aria-label', t('history.renameSnap'))
      tx.replaceWith(inp)
      let done = false
      const finish = async apply => {
        if (done) return; done = true
        const next = inp.value.trim()
        inp.replaceWith(tx)
        if (!apply || next === cur || doc !== docId || epoch !== openN) return
        try { await api('PATCH', `${historyUrl(doc)}/${s.id}`, { label: next }); if (doc === docId && epoch === openN) renderHist() } catch (err) { toast(err.message) }
      }
      inp.onclick = e => e.stopPropagation()
      inp.onkeydown = e => {
        if (e.key === 'Enter') { e.preventDefault(); finish(true) }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false) }
      }
      inp.onblur = () => finish(true)
      setTimeout(() => { inp.focus(); inp.select() }, 0)
    }
    const items = [{ label: t('history.compare'), title: t('history.compareTitle'), run: () => compare() }]
    if (canEdit && projUrl) items.push({ label: t('history.renameSnap'), run: rename })
    if (canEdit) items.push({ label: t('docs.restore'), title: t('history.restoreTitle'), run: doRestore0 })
    if (projUrl && isOwner && git.git && !s.commit_hash) items.push({ label: t('history.commitVer'), run: () => gitRun('commit', 'history.committed') })
    if (projUrl && isOwner && git.remote && s.commit_hash && !s.pushed) items.push({ label: t('history.pushVer'), run: () => gitRun('push', 'history.setPushOk') })
    if (canDelete(s)) items.push({ label: t('history.delSnap'), danger: true, run: () => deleteVersions([s.id]) })
    const more = icoBtn('histMore', ICO_MORE); more.title = t('shell.menuMore'); more.setAttribute('aria-label', `${name}, ${when}: ${more.title}`)
    more.setAttribute('aria-haspopup', 'menu'); more.setAttribute('aria-expanded', 'false')
    more.dataset.sideMenu = ''
    more.sideMenuItems = () => {
      hideVerCard()
      if (selected.size < 2 || !selected.has(s.id)) return items
      const versions = selectedVersions(), ids = versions.map(v => v.id)
      const actions = []
      if (ids.length === 2) actions.push({ label: t('history.compareSelected'), run: () => compare(ids[1], ids[0]) })
      if (versions.every(canDelete)) actions.push({ label: t('history.deleteSelected', { n: ids.length }), danger: true, run: () => deleteVersions(ids) })
      return actions.length ? actions : items.filter(item => !item.danger)
    }
    row.onpointerenter = e => { if (e.pointerType !== 'touch' && tx.isConnected && more.getAttribute('aria-expanded') !== 'true') queueVerCard(row, s, git) }
    row.onpointerleave = e => { if (e.pointerType !== 'touch') hideVerCard() }
    tx.onfocus = () => { if (tx.matches(':focus-visible')) queueVerCard(row, s, git) }
    tx.onblur = hideVerCard
    if (window.matchMedia('(any-pointer: coarse)').matches) {
      const info = icoBtn('histInfo', svgI('<circle cx="8" cy="8" r="6.5"/><path d="M8 7.5v4M8 4.5v.3"/>'))
      info.setAttribute('aria-label', `${t('history.details')}: ${name}`)
      info.onclick = () => showVerCard(row, s, git)
      row.appendChild(info)
    }
    row.appendChild(more)
    body.appendChild(row)
  })
  frag.appendChild(body)
  p.replaceChildren(frag)
  if (shouldOpen) showPop('histPop')
  fade()
}
const ICO_SLIDERS = svgI('<path d="M2.5 4.5h2M7.5 4.5h6M2.5 11.5h6.5M12 11.5h1.5"/><circle cx="6" cy="4.5" r="1.5"/><circle cx="10.5" cy="11.5" r="1.5"/>')
function versionTime(iso) { return new Date(iso).toLocaleTimeString(document.documentElement?.lang || undefined, { hour: '2-digit', minute: '2-digit' }) }
function versionDateTime(iso) { return new Date(iso).toLocaleString(document.documentElement?.lang || undefined, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) }
function versionName(s) {
  if (s.label) return s.label === 'Before restore' ? t('history.autoRestore') : s.label
  return t(s.kind === 'auto' ? 'history.autoVersion' : s.kind ? 'history.manualVersion' : 'history.version')
}
function versionKind(s) { return s.kind ? t(s.kind === 'auto' ? 'history.autoName' : 'history.kindManual') : '' }
function versionEditors(s) { return [...new Set((s.editors || '').split(',').filter(Boolean))].join(', ') }
function versionInfo(s, git) {
  const rows = [], editors = versionEditors(s)
  if (s.kind && s.label) rows.push(['history.infoKind', versionKind(s)])
  if (editors) rows.push(['history.infoEditors', editors])
  if (s.summary) rows.push(['changes.title', s.summary])
  if (s.commit_hash) rows.push(['history.infoCommit', s.commit_hash.slice(0, 7) + (git.remote ? ' · ' + t(s.pushed ? 'history.pushed' : 'history.notPushed') : '')])
  else if (git.git && s.kind) rows.push(['history.infoCommit', t('history.notCommitted')])
  return rows
}
function versionDetails(s, git) {
  const c = el('div', 'verCard')
  const time = new Date(s.created_at).toLocaleString(document.documentElement.lang || undefined, { dateStyle: 'medium', timeStyle: 'short' })
  c.append(el('strong', null, versionName(s)), el('time', null, time))
  for (const [k, v] of versionInfo(s, git)) {
    const line = el('div')
    line.append(el('span', null, t(k) + (k === 'history.infoEditors' ? ' ' : ': ')), el('b', null, v))
    c.append(line)
  }
  return c
}
const VER_CARD_DELAY = 500
let verCard = null, verCardTimer = 0
function hideVerCard() { clearTimeout(verCardTimer); verCardTimer = 0; verCard?.remove(); verCard = null }
function queueVerCard(row, s, git) { hideVerCard(); verCardTimer = setTimeout(() => { verCardTimer = 0; showVerCard(row, s, git) }, VER_CARD_DELAY) }
function showVerCard(row, s, git) { // hover card left of the popover, below the row when there is no room
  hideVerCard()
  const hist = $('histPop')
  if (!row.isConnected || !hist || hist.style.display === 'none') return
  const c = versionDetails(s, git); c.setAttribute('role', 'tooltip')
  document.body.appendChild(c)
  const pop = hist.getBoundingClientRect(), r = row.getBoundingClientRect(), w = c.offsetWidth, h = c.offsetHeight
  let left = pop.left - w - 10, top = (r.top + r.bottom - h) / 2
  if (left < 8) { left = Math.min(Math.max(8, r.left), innerWidth - w - 8); top = r.bottom + 6 }
  c.style.left = left + 'px'; c.style.top = Math.max(8, Math.min(top, innerHeight - h - 8)) + 'px'
  verCard = c
}
document.addEventListener('pointerdown', hideVerCard, true)
document.addEventListener('keydown', e => { if (e.key === 'Escape') hideVerCard() }, true)
const ICO_EYE = svgI('<path d="M1.7 8s2.3-4.2 6.3-4.2S14.3 8 14.3 8s-2.3 4.2-6.3 4.2S1.7 8 1.7 8Z"/><circle cx="8" cy="8" r="1.9"/>')
const ICO_EYE_OFF = svgI('<path d="M6.1 4a6.6 6.6 0 0 1 1.9-.2c4 0 6.3 4.2 6.3 4.2a12.6 12.6 0 0 1-2.4 3"/><path d="M4 4.9A12.8 12.8 0 0 0 1.7 8s2.3 4.2 6.3 4.2a7 7 0 0 0 2.1-.3"/><path d="M6.6 6.6a2 2 0 0 0 2.8 2.8"/><path d="M2.2 2.2l11.6 11.6"/>')
const VERSION_GAPS = [0, 5, 30, 60, 360, 1440, 4320, 10080] // minutes offered for the gap between automatic versions
function gapLabel(m) {
  if (!m) return t('history.gapNow')
  if (m % 1440 === 0) return t(m === 1440 ? 'history.gapDay' : 'history.gapDays', { n: m / 1440 })
  if (m % 60 === 0) return t(m === 60 ? 'history.gapHour' : 'history.gapHours', { n: m / 60 })
  return t('history.gapMinutes', { n: m })
}
const GIT_PROBLEMS = { // codes from backend/services/project_git.py
  access_denied: 'history.gitLogAccessDenied', bad_branch: 'history.gitLogBadBranch', bad_url: 'history.gitLogBadUrl', commit_first: 'history.gitLogCommitFirst',
  conflict: 'history.gitLogPushConflict', failed: 'history.gitLogUnknown', full: 'history.gitLogGitFull', git_off: 'history.gitLogTurnOnGit', git_old: 'history.gitLogGitOld',
  host_not_found: 'history.gitLogHostNotFound', no_remote: 'history.tokenTestNoRemote', no_token: 'history.tokenTestNoToken', other_host: 'history.gitLogOtherHost',
  private_host: 'history.gitLogPrivateHost', repo_not_found: 'history.gitLogRepoNotFound', timeout: 'history.gitLogTimeout',
  token_unreadable: 'history.gitLogUnreadable', version_not_found: 'history.gitLogVersionNotFound',
}
const GIT_FIELD = { bad_branch: 'branch', conflict: 'branch', bad_url: 'remote', host_not_found: 'remote', no_remote: 'remote', private_host: 'remote', repo_not_found: 'remote', access_denied: 'token', no_token: 'token', other_host: 'token', token_unreadable: 'token' } // which input to fix
const gitError = e => GIT_PROBLEMS[e.detail?.code] ? t(GIT_PROBLEMS[e.detail.code]) : e.message
function gitLogText(e) {
  if (!e.ok) return GIT_PROBLEMS[e.code] ? t(GIT_PROBLEMS[e.code]) : e.detail || t('history.gitLogUnknown')
  if (e.kind === 'push') return t('history.gitLogPushOk')
  return t('history.gitLogTokenOk') + (e.code === 'new_branch' ? ' ' + t('history.gitLogBranchMissing', { branch: e.detail }) : '')
}
function gitLogTime(iso) {
  const d = new Date(iso)
  if (!iso || isNaN(d)) return ''
  const time = d.toLocaleTimeString(document.documentElement.lang || undefined, { hour: 'numeric', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? time : dayLabel(iso) + ', ' + time
}
const LOG_MIN = 64 // px, about one and a half entries: enough to see that the list scrolls
let vsReturnDraft = null // unsaved edits kept while the Git help link detours into the main Settings
let vsReopening = false // single-flight guard for the observer-driven return trip below
async function versionSettings(project, draft = null) { // owner: rules for automatic versions and the Git mirror
  let s, serverRemote = '', recent = { entries: [] }
  const returning = !draft && vsReturnDraft?.project === project ? vsReturnDraft : null // consumed only after a successful load below: a failed reopen keeps the parked edits
  if (returning) draft = returning.next
  try { let fresh; [fresh, recent] = await Promise.all([api('GET', `/api/projects/${project}/versioning`), api('GET', `/api/projects/${project}/versioning/log`).catch(() => recent)]); serverRemote = fresh.remote; s = { ...fresh, ...draft }; if (returning) { clearTimeout(returning.timer); if (vsReturnDraft === returning) vsReturnDraft = null; vsReopening = false } } catch (e) { vsReopening = false; if (draft && !returning) { const dObj = { project, next: draft, timer: setTimeout(() => { if (vsReturnDraft === dObj) { vsReturnDraft = null; toast(t('history.gitLogDraftExpired')) } }, 300000) }; vsReturnDraft = dObj } toast(e.message); return } // fresh.remote: the host the saved token actually belongs to (drafts may carry an edited one); an explicit draft survives a failed load instead of vanishing
  const histWasOpen = returning?.histWasOpen || (!!$('histPop') && $('histPop').style.display !== 'none') // picker menus close the popover behind the modal: restore it after the dialog; a Settings detour carries the original state in its draft
  let projName = projects.find(p => p.id === project)?.title || ''
  if (!projName) { try { projName = (await api('GET', `/api/projects/${project}`)).title || '' } catch {} }
  const body = el('form', 'mBody vsCard'), box = el('div'), gitBox = el('div'); box.id = 'mExtra'; body.autocomplete = 'off'; body.onsubmit = e => e.preventDefault(); body.appendChild(box)
  body.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing && e.target.tagName === 'INPUT' && ['text', 'url', 'number', 'password', ''].includes(e.target.type)) { e.preventDefault(); $('mYes').click() } }) // Enter in a text field saves (Save lives outside the form); switches and IME confirmation never do
  const cell = (into, key, input) => {
    const c = el('div'), lb = el('label', null, t(key)); lb.htmlFor = input.id = 'vs-' + key.split('.').pop()
    if (input.tagName === 'BUTTON') lb.onclick = () => input.focus() // forward the label click to the picker button (focus here; label activation clicks it too)
    c.append(lb, input); into.appendChild(c); return input
  }
  const field = (into, key, type, value, attrs = {}) => {
    const inp = el('input'); inp.type = type; inp.value = value ?? ''
    for (const [k, v] of Object.entries(attrs)) inp.setAttribute(k, v)
    return cell(into, key, inp)
  }
  const toggle = (into, key, on) => { // same switch as in the settings
    const lb = el('label', 'vsSwitch'), sw = el('input', 'settingSwitch'); sw.type = 'checkbox'; sw.setAttribute('role', 'switch'); sw.checked = !!on
    lb.append(el('span', null, t(key)), sw); into.appendChild(lb); return sw
  }
  const grid = into => { const g = el('div', 'vsRow'); into.appendChild(g); return g }
  const secret = (into, key, value, saved, fallbackPh = '', labelKey = null) => { // the saved token never comes back: the placeholder says so, typing replaces it, X removes it
    const c = el('div'), lb = labelKey === '' && !mobileLayout.matches ? null : el('label', null, t(labelKey === '' ? 'history.tokenManual' : labelKey || key)), wrap = el('div', 'vsSecret'), inp = el('input'), tools = el('span', 'vsTools') // desktop: label-less beside the picker; stacked mobile keeps a distinct visible label
    inp.value = value; inp.maxLength = 500; inp.id = 'vs-' + key.split('.').pop(); if (lb) lb.htmlFor = inp.id; else inp.setAttribute('aria-label', t(key)); inp._box = c
    const eye = icoBtn('vsEye', ICO_EYE), clear = icoBtn('vsClear', ICO_X); eye.type = clear.type = 'button'
    clear.title = t('history.tokenClear'); clear.setAttribute('aria-label', clear.title)
    const show = tokenVisibility(inp, eye, 'history.tokenShow', 'history.tokenHide'); inp._show = show // paintTokenMode re-hides a shown token when leaving manual mode
    const paint = () => { eye.hidden = !inp.value; clear.hidden = !inp.value && !saved; inp.placeholder = saved ? t('history.setTokenKept') : fallbackPh }
    clear.onclick = () => { let hostOk = false; try { const h = u => { const x = new URL((u || '').trim()); return x.protocol === 'https:' && !x.username && !x.password ? x.hostname.replace(/^\[(.*)\]$/, '$1') + ':' + (x.port || 443) : '' }; hostOk = s.has_token && h(remote.value) === h(serverRemote) } catch {} if (s.has_token && !remote.value.trim() && !serverRemote.trim()) hostOk = true; inp.forget = inp.forget || (hostOk && (saved || s.has_token) && !inp.value.trim()); saved = false; inp.value = ''; inp._manual = ''; show(false); paint(); inp.focus() } // forget only ever targets the saved token of the currently entered host (erasing typing for another host must not delete it; both remotes blank counts as that host); _manual dies with the clear
    inp.oninput = paint
    paint()
    tools.append(eye, clear); wrap.append(inp, tools); if (lb) c.appendChild(lb); c.appendChild(wrap); into.appendChild(c); return inp
  }
  box.appendChild(el('div', 'mLabel', t('history.setGeneral')))
  const genRow = grid(box) // Keep at most and Save automatically side by side in one row
  const keep = field(genRow, 'history.setKeep', 'number', s.auto_keep, { min: 1, max: 200, step: 1 })
  const keepN = () => keep.value.trim() === '' ? s.auto_keep : Math.min(200, Math.max(1, Number.isFinite(+keep.value) ? Math.round(+keep.value) : s.auto_keep)) // empty keeps the previous value (never prune to 1 by accident); an explicit 0 clamps to 1
  const stepBtns = [-1, 1].map(d => { const b = el('button', 'vsStepBtn', d < 0 ? '−' : '+'); b.type = 'button'; b.setAttribute('aria-label', t(d < 0 ? 'history.decrement' : 'history.increment') + ': ' + t('history.setKeep')); b.onclick = () => { keep.value = Math.min(200, Math.max(1, keepN() + d)); if (!mobileLayout.matches) keep.focus() }; return b }) // no virtual keyboard surprise on touch, matching the dialog's initial focus
  const keepWrap = el('div', 'vsStep'), keepCell = keep.parentNode; keepWrap.append(keep, ...stepBtns); keepCell.appendChild(keepWrap) // own −/+ buttons instead of the native number spinners
  let autoEnabled = !!s.auto, autoMinutes = s.auto_minutes
  const paintKeep = () => { keep.disabled = !autoEnabled; stepBtns.forEach(b => b.disabled = !autoEnabled) }
  const autoPicker = settingPicker(t('history.setAutoOn'), s.auto ? s.auto_minutes : 'disabled', [
    ['disabled', t('history.autoDisabled')],
    ...[...new Set([...VERSION_GAPS, s.auto_minutes])].sort((a, b) => a - b).map(m => [m, gapLabel(m)]),
  ], v => { autoEnabled = v !== 'disabled'; if (autoEnabled) autoMinutes = v; paintKeep() }, { checked: true })
  cell(genRow, 'history.setAutoOn', autoPicker); paintKeep()
  box.appendChild(el('hr', 'vsSep'))
  let openIntegrationsAfterClose = false
  const gitHead = el('div', 'mLabel vsGitHead', t('settings.gitGroup'))
  const gitHelp = settingHelp('vsGitHelp', t('history.gitHelp'), null, t('history.gitHelpSettings'), t('history.gitHelpText')) // ? button with the Settings help card pattern
  const gitHelpLink = el('a', 'vsGitHelpLink', t('history.gitHelpSettings')); gitHelpLink.href = '#'; gitHelpLink.onclick = e => { e.preventDefault(); const dn = { auto: autoEnabled, auto_minutes: autoMinutes, auto_keep: keepN(), git: git.checked, remote: normRemote(remote.value.trim()), branch: branch.value.trim() || 'main', push: push.checked, token_mode: tokenMode, forget: !!token.forget, manual_token: token._manual || '', token: tokenMode === 'global' ? '' : token.value.trim() }; if (tokenMode === 'manual' && !dn.token && s.has_token && !token.forget) delete dn.token; const draftObj = { project, next: dn, histWasOpen, detour: true, timer: setTimeout(() => { if (vsReturnDraft === draftObj) { vsReturnDraft = null; toast(t('history.gitLogDraftExpired')) } }, 300000) }; vsReturnDraft = draftObj; openIntegrationsAfterClose = true; document.querySelector('.mCloseX')?.click() } // edits survive the Settings detour (bounded to 5 minutes with an announced expiry, identity-checked timer) and reopen with the dialog
  gitHelp.querySelector('.setHelpCard').appendChild(gitHelpLink) // settingHelp only appends its own link for external hrefs, so ours goes in directly
  const ghCard = gitHelp.querySelector('.setHelpCard'), ghBtn = gitHelp.querySelector('.setHelpBtn'); ghCard.removeAttribute('role'); ghBtn.setAttribute('aria-controls', ghCard.id); if (!mobileLayout.matches) { ghBtn.setAttribute('aria-expanded', 'false'); ghBtn.addEventListener('focus', () => ghBtn.setAttribute('aria-expanded', 'true')); ghBtn.addEventListener('blur', e => { if (!ghCard.contains(e.relatedTarget)) ghBtn.setAttribute('aria-expanded', 'false') }); gitHelp.addEventListener('focusout', e => { if (!gitHelp.contains(e.relatedTarget)) ghBtn.setAttribute('aria-expanded', 'false') }) } // interactive card content is no tooltip (role off, describedby kept); visibility wiring stays with settingHelp (hover/focus on desktop, toggle on touch) because [hidden] is !important in this app, with expanded synced to keyboard focus on desktop only (touch toggles hidden itself)
  gitHead.appendChild(gitHelp); box.appendChild(gitHead)
  const git = toggle(box, 'history.setGit', s.git); git.disabled = !s.git_available && !s.git
  if (!s.git_available) { git.parentNode.title = t('history.setNoGit'); box.appendChild(el('p', 'sub', t('history.setNoGit'))) }
  box.appendChild(gitBox)
  const remotePh = 'https://github.com/user/repo.git'
  const gitTop = grid(gitBox); gitTop.classList.add('vsGitTop') // line 1: repository URL and branch side by side
  const remote = field(gitTop, 'history.setRemote', 'url', s.remote, { placeholder: remotePh, maxlength: 300 })
  const normRemote = u => { try { return new URL(u).href } catch { return u } } // sent form is punycode-normalized like the comparison; the field keeps what was typed
  const branch = field(gitTop, 'history.setBranch', 'text', s.branch || 'main', { maxlength: 100 })
  const gitRow = grid(gitBox); gitRow.classList.add('vsGit') // line 2: token source, token field, test icon
  let tokenMode = draft?.token_mode || (s.has_token ? 'manual' : s.has_global_token ? 'global' : 'manual')
  if (tokenMode === 'global' && !s.has_global_token) tokenMode = 'manual'
  const tokenPicker = settingPicker(t('history.tokenSource'), tokenMode, [
    ['global', s.has_global_token ? t('history.tokenDefault') : t('history.tokenDefaultNone'), undefined, !s.has_global_token],
    ['manual', t('history.tokenManual')],
  ], v => { if (v === 'manual') { if (token._manual && !token.value.trim()) token.value = token._manual } else { token._manual = token.value; token.value = '' } tokenMode = v; paintTokenMode(); clearTest() }, { checked: true }) // park/restore only here: paintTokenMode also runs on remote edits and must never wipe the parked token
  cell(gitRow, 'history.tokenSource', tokenPicker)
  const token = secret(gitRow, 'history.tokenManual', draft?.token || '', s.has_token && draft?.token !== '', t('history.tokenManualPh'), '') // key gives the input its own id (vs-tokenManual) and accessible name ("Own token"); the picker beside it owns "Access token"
  token.forget = !!draft?.forget; token._manual = draft?.manual_token || ''; if (tokenMode === 'manual' && token._manual && !token.value) token.value = token._manual // clear intention and parked manual token survive a failed save and the Settings detour, including a forced manual reopen
  const tokHint = el('p', 'sub', t('history.gitLogOtherHost')); tokHint.hidden = true; tokHint.id = 'vsTokenHint'; token._box.appendChild(tokHint) // visible note while the entered remote is not the saved token's host (touch has no title tooltip)
  const testBtn = el('button', 'vsTestBtn', t('history.tokenTest'))
  testBtn.type = 'button'; testBtn.title = t('history.tokenTestHint')
  gitRow.appendChild(testBtn)
  let testSeq = 0, log = recent.entries.slice().reverse(), notice = null, logOpen = false // log: newest first; notice: a problem with the form itself, never stored
  const logWrap = el('div', 'vsLog'), logMore = el('button', 'vsLogMore', t('history.gitLog')), logNow = el('div'), logOld = el('div'), logList = el('div', 'vsLogList') // logList scrolls the newest and the older entries as one
  logMore.type = 'button'; logMore.setAttribute('aria-controls', logOld.id = 'vsLogOld'); logNow.setAttribute('role', 'status')
  logList.setAttribute('role', 'region'); logList.setAttribute('aria-label', t('history.gitLog'))
  logMore.insertAdjacentHTML('beforeend', svgI('<path d="M4.5 6.5L8 10l3.5-3.5"/>')); logList.append(logNow, logOld); logWrap.append(logMore, logList)
  const logLine = e => {
    const line = el('div', 'vsLogLine' + (e.ok ? '' : ' err')), ico = el('span', 'vsLogIco')
    ico.innerHTML = svgI(e.ok ? '<path d="M3.5 8.5l3 3 6-7"/>' : '<path d="M8 4.5v4.2M8 11.4v.1"/><circle cx="8" cy="8" r="6.3"/>')
    line.append(ico, el('span', 'vsLogText', e.text || gitLogText(e)), el('time', 'vsLogTs', gitLogTime(e.ts)))
    return line
  }
  const logFade = () => {
    logList.classList.toggle('moreAbove', logList.scrollTop > 1)
    logList.classList.toggle('moreBelow', logList.scrollHeight - logList.clientHeight - logList.scrollTop > 1)
  }
  const fitLog = () => { // too little room: the entries scroll first, the whole dialog only once they are down to LOG_MIN
    if (!body.isConnected) return removeEventListener('resize', fitLog)
    logList.style.maxHeight = ''
    const card = $('mCard'), over = card.scrollHeight - card.clientHeight
    if (over > 0) logList.style.maxHeight = Math.max(uiPx(LOG_MIN), logList.offsetHeight - over) + 'px'
    logList.style.paddingRight = uiPx(16) - (logList.offsetWidth - logList.clientWidth) + 'px' // the bar takes its width from the margin, so the times stay put
    logList.tabIndex = logList.scrollHeight > logList.clientHeight + 1 ? 0 : -1
    logFade()
  }
  logList.onscroll = logFade
  const paintLog = () => {
    const all = notice ? [notice, ...log] : log
    logWrap.hidden = !all.length || !git.checked
    logNow.replaceChildren(...all.slice(0, 1).map(logLine)); logOld.replaceChildren(...all.slice(1, 4).map(logLine))
    logMore.disabled = all.length < 2; logOld.hidden = !logOpen || all.length < 2
    logMore.setAttribute('aria-expanded', String(logOpen)); fitLog()
  }
  logMore.onclick = () => { logOpen = !logOpen; paintLog() }
  const setTesting = on => { testBtn.disabled = on || !git.checked; testBtn.toggleAttribute('aria-busy', on); if (on) testBtn.setAttribute('aria-busy', 'true') }
  const clearTest = () => { testSeq++; setTesting(false); if (notice) { notice = null; paintLog() } } // an edit outdates a running test and any complaint about the form
  const paintTokenMode = () => { // Default from Settings: the manual field stays visible but disabled, without its X; a typed token is parked while away from manual mode
    token.disabled = tokenMode !== 'manual' || !git.checked; if (tokenMode !== 'manual') token._show?.(false)
    const eyeBtn = token._box.querySelector('.vsEye'); if (eyeBtn) eyeBtn.hidden = !token.value // secret()'s paint() only runs on token input: keep the eye in sync after parking/restoring
    if (tokenMode === 'manual' && !token.value.trim()) token._manual = '' // deleting the restored value by keyboard must not resurrect it on the next reopen
    const hostOf = u => { try { const x = new URL(u.trim()); return x.protocol === 'https:' && !x.username && !x.password ? x.hostname.replace(/^\[(.*)\]$/, '$1') + ':' + (x.port || 443) : '' } catch { return '' } }, savedHere = s.has_token && (hostOf(remote.value) !== '' ? hostOf(remote.value) === hostOf(serverRemote) : !remote.value.trim() && !serverRemote.trim()) // same normalized origin as the backend (https only, like check_remote): only the exact origin the token was saved against shows a "saved" state, matching what Save will keep; both blank counts as that origin, a malformed entry never does
    token._box.querySelectorAll('.vsTools button').forEach(b => { b.disabled = token.disabled })
    const clearBtn = token._box.querySelector('.vsClear'); if (clearBtn) clearBtn.hidden = tokenMode !== 'manual' || (!token.value && !(savedHere && !token.forget))
    token.placeholder = tokenMode === 'manual' ? (savedHere && !token.forget && !token.value.trim() ? t('history.setTokenKept') : t('history.tokenManualPh')) : t('history.setTokenGlobal')
    tokHint.textContent = hostOf(remote.value) === '' && remote.value.trim() ? t('history.gitLogBadUrl') : t('history.gitLogOtherHost') // a malformed entry is a URL problem, a parsed different host is a token problem: say which
    token.title = tokenMode === 'manual' && s.has_token && !savedHere && (remote.value.trim() || serverRemote.trim()) ? tokHint.textContent : '' // saving drops the other host's token (also when the remote was cleared): say so instead of silently
    tokHint.hidden = !(tokenMode === 'manual' && s.has_token && !savedHere && (remote.value.trim() || serverRemote.trim()))
    if (tokHint.hidden) token.removeAttribute('aria-describedby'); else token.setAttribute('aria-describedby', tokHint.id)
  }
  paintTokenMode()
  for (const inp of [remote, branch, token]) inp.addEventListener('input', clearTest)
  for (const inp of [remote, token]) inp.addEventListener('input', paintTokenMode) // host/token edits flip the saved-token state immediately (after secret()'s own paint, so this placeholder wins)
  token._box.querySelector('.vsClear')?.addEventListener('click', () => { clearTest(); paintTokenMode() }) // secret()'s own paint ran first with its local saved flag: repaint so placeholder/X reflect the saved token again after clearing typed text
  testBtn.onclick = async () => {
    clearTest()
    const run = testSeq, body = { remote: normRemote(remote.value.trim()), branch: branch.value.trim() || 'main' }
    if (tokenMode === 'global') body.use_global = true
    else if (token.value.trim() || token.forget || !s.has_token) body.token = token.value.trim() // else: test the saved one
    setTesting(true)
    let code = ''
    try {
      const entry = await api('POST', `/api/projects/${project}/versioning/test-token`, body)
      log = [entry, ...log]; code = entry.code
      if (run !== testSeq) return paintLog()
    } catch (e) {
      if (run !== testSeq) return
      notice = { ok: false, text: gitError(e), ts: '' }; code = e.detail?.code
    }
    setTesting(false); paintLog()
    logWrap.scrollIntoView({ block: 'nearest' })
    const wrong = GIT_FIELD[code] === 'branch' ? branch : GIT_FIELD[code] === 'remote' ? remote : GIT_FIELD[code] === 'token' ? (tokenMode === 'manual' ? token : tokenPicker) : testBtn
    if (document.activeElement === document.body || document.activeElement === testBtn) wrong.focus({ preventScroll: true }) // never pull focus from a field the user moved to
  }
  const push = toggle(gitBox, 'history.setPush', s.push)
  box.appendChild(logWrap)
  git.onchange = () => { clearTest(); gitBox.classList.toggle('off', !git.checked); gitBox.querySelectorAll('input, button, select').forEach(x => { x.disabled = !git.checked }); paintTokenMode(); paintLog() }
  git.onchange()
  const restoreHist = () => { if (histWasOpen && $('histPop')?.style.display === 'none') { $('histPop').style.display = ''; const hb = $('histBtn'); if (hb) { hb.setAttribute('aria-expanded', 'true'); hb.focus({ preventScroll: true }) } renderHist(); return true } return false }
  const askPromise = ask(t('history.settings'), { noInput: true, body, ok: t('common.save'), noCancel: true, closeX: true })
  addEventListener('resize', fitLog)
  if (projName) { const badge = el('span', 'vsProjectName', projName); badge.title = projName; $('mHead').appendChild(badge) } if (mobileLayout.matches) { if (draft?.focusField === 'branch') branch.focus(); else if (draft?.focusField === 'remote') remote.focus(); else { $('mCard').scrollTop = 0; document.querySelector('.mCloseX')?.focus({ preventScroll: true }) } } else (draft?.focusField === 'branch' ? branch : draft?.focusField === 'remote' ? remote : keep.disabled ? autoPicker : keep).focus() // plain project name beside the title; first focus on the first field (or the field a failed save complained about, also on touch where the user just acted), not on Save (and no scroll-to-bottom surprise on a fresh open)
  if (!await askPromise) { clearTest(); if (!openIntegrationsAfterClose) setTimeout(restoreHist); /* after this click: it counts as outside the popover and would close it again */ if (openIntegrationsAfterClose) { if (window.openSettingsCategory) window.openSettingsCategory('integrations'); else setTimeout(() => $('userMain')?.click(), 0) } return } // detour: the draft carries histWasOpen, restore happens on the return trip instead of flashing the popover under Settings
  clearTest() // dialog is closing: an in-flight test must not finish into detached DOM
  const next = { auto: autoEnabled, auto_minutes: autoMinutes, auto_keep: keepN(), git: git.checked, remote: normRemote(remote.value.trim()), branch: branch.value.trim() || 'main', push: push.checked, token_mode: tokenMode, forget: !!token.forget, manual_token: token._manual || '' }
  if (tokenMode === 'global') next.token = '' // no project token: pushes fall back to the Default from Settings
  else if (token.value.trim()) next.token = token.value.trim()
  else if (token.forget) next.token = ''
  const payload = { ...next }; delete payload.token_mode; delete payload.forget; delete payload.manual_token; delete payload.focusField
  try { await api('PUT', `/api/projects/${project}/versioning`, payload) }
  catch (e) { toast(gitError(e)); next.focusField = GIT_FIELD[e.detail?.code] || ''; restoreHist(); versionSettings(project, next); return } // reopen with the edits, on the offending field
  if (histWasOpen && !restoreHist()) renderHist().then(() => $('histBtn')?.focus({ preventScroll: true })) // restore/render only after the PUT: a lowered keep cap is already pruned by then; focus lands on the history trigger either way
  toast(t('history.setSaved'))
}
const setPopEl = $('setPop')
if (setPopEl) new MutationObserver(() => { if (!vsReopening && vsReturnDraft?.detour && setPopEl.style.display === 'none' && $('modal').style.display === 'none') { vsReopening = true; versionSettings(vsReturnDraft.project) } }).observe(setPopEl, { attributes: true, attributeFilter: ['style'] }) // Settings detour return trip: reopen with the parked edits when Settings closes (detour drafts only, single-flight; the 5-minute draft timer bounds the window)
function dayLabel(iso) {
  const d = new Date(iso), now = new Date(), start = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((start(now) - start(d)) / 864e5)
  return diff <= 0 ? t('common.today') : diff === 1 ? t('common.yesterday') : d.toLocaleDateString(document.documentElement?.lang || undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
}
function lineDiff(a, b) { // LCS on lines (caps see above), output max DIFF_OUT lines
  const A = a.split('\n').slice(0, DIFF_MAX), B = b.split('\n').slice(0, DIFF_MAX)
  const cut = A.length === DIFF_MAX || B.length === DIFF_MAX
  const n = A.length, m = B.length
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out = []
  let i = 0, j = 0
  while (i < n && j < m) {
    if (A[i] === B[j]) { i++; j++ }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(['a', A[i++]])
    else out.push(['b', B[j++]])
  }
  while (i < n) out.push(['a', A[i++]])
  while (j < m) out.push(['b', B[j++]])
  if (cut || out.length > DIFF_OUT) out.push([' ', t('history.truncated')])
  return out.slice(0, DIFF_OUT + 1)
}
async function showDiff(sid, row, doc = docId, after) {
  const epoch = openN
  if (!row.isConnected || doc !== docId) return
  const open = row.nextSibling && row.nextSibling.classList && row.nextSibling.classList.contains('diff')
  row.parentNode.querySelectorAll('pre.diff').forEach(x => x.remove())
  if (open && !after) return // was open: just collapse
  if (!await flushTab() || !await flushTpl()) return
  const url = historyUrl(doc)
  let s, target
  try {
    s = await api('GET', `${url}/${sid}`)
    if (after) target = await api('GET', `${url}/${after}`)
  } catch (e) { toast(e.message); return }
  if (doc !== docId || epoch !== openN || !row.isConnected) return
  const pre = el('pre', 'diff')
  const changes = s.changes || [{ name: '', before: s.content, after: target ? target.content : activeFile ? shadow : getT() }]
  if (!changes.length) pre.appendChild(el('span', null, t('history.identical')))
  for (const change of changes) {
    if (change.name) pre.appendChild(el('span', null, (change.status === 'added' ? '+ ' : change.status === 'deleted' ? '− ' : '') + change.name + '\n'))
    const lines = lineDiff(change.before, change.after)
    if (!lines.length) pre.appendChild(el('span', null, t('history.identical') + '\n'))
    lines.forEach(([k, ln]) => pre.appendChild(el('span', k, (k === 'a' ? '− ' : k === 'b' ? '+ ' : '') + ln.slice(0, 200) + '\n')))
  }
  row.after(pre)
}
