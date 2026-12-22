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
      catch (e) { toast(e.message) }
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
async function versionSettings(project, draft = null) { // owner: rules for automatic versions and the Git mirror
  let s
  try { s = { ...await api('GET', `/api/projects/${project}/versioning`), ...draft } } catch (e) { toast(e.message); return }
  const histWasOpen = !!$('histPop') && $('histPop').style.display !== 'none' // picker menus close the popover behind the modal: restore it after the dialog
  let projName = projects.find(p => p.id === project)?.title || ''
  if (!projName) { try { projName = (await api('GET', `/api/projects/${project}`)).title || '' } catch {} }
  const body = el('form', 'mBody vsCard'), box = el('div'), gitBox = el('div'); box.id = 'mExtra'; body.autocomplete = 'off'; body.onsubmit = e => e.preventDefault(); body.appendChild(box)
  const cell = (into, key, input) => {
    const c = el('div'), lb = el('label', null, t(key)); lb.htmlFor = input.id = 'vs-' + key.split('.').pop()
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
    const c = el('div'), lb = labelKey === '' ? null : el('label', null, t(labelKey || key)), wrap = el('div', 'vsSecret'), inp = el('input'), tools = el('span', 'vsTools')
    inp.value = value; inp.maxLength = 500; inp.id = 'vs-' + key.split('.').pop(); if (lb) lb.htmlFor = inp.id; else inp.setAttribute('aria-label', t(key)); inp._box = c
    const eye = icoBtn('vsEye', ICO_EYE), clear = icoBtn('vsClear', ICO_X); eye.type = clear.type = 'button'
    clear.title = t('history.tokenClear'); clear.setAttribute('aria-label', clear.title)
    const show = tokenVisibility(inp, eye, 'history.tokenShow', 'history.tokenHide')
    const paint = () => { eye.hidden = !inp.value; clear.hidden = !inp.value && !saved; inp.placeholder = saved ? t('history.setTokenKept') : fallbackPh }
    clear.onclick = () => { inp.forget = saved || inp.forget || s.has_token; saved = false; inp.value = ''; show(false); paint(); inp.focus() } // s.has_token: a reopened draft may show the saved placeholder although its local saved flag is false
    inp.oninput = paint
    paint()
    tools.append(eye, clear); wrap.append(inp, tools); if (lb) c.appendChild(lb); c.appendChild(wrap); into.appendChild(c); return inp
  }
  box.appendChild(el('div', 'mLabel', t('history.setGeneral')))
  const genRow = grid(box) // Keep at most and Save automatically side by side in one row
  const keep = field(genRow, 'history.setKeep', 'number', s.auto_keep, { min: 1, max: 200, step: 1 })
  const stepBtns = [-1, 1].map(d => { const b = el('button', 'vsStepBtn', d < 0 ? '−' : '+'); b.type = 'button'; b.setAttribute('aria-label', t(d < 0 ? 'history.decrement' : 'history.increment')); b.onclick = () => { keep.value = Math.min(200, Math.max(1, (Math.round(+keep.value) || s.auto_keep) + d)); keep.focus() }; return b })
  const keepWrap = el('div', 'vsStep'), keepCell = keep.parentNode; keepWrap.append(keep, ...stepBtns); keepCell.appendChild(keepWrap) // own −/+ buttons instead of the native number spinners
  let autoEnabled = !!s.auto, autoMinutes = s.auto_minutes
  const paintKeep = () => { keep.disabled = !autoEnabled; stepBtns.forEach(b => b.disabled = !autoEnabled) }
  const autoPicker = settingPicker(t('history.setAutoOn'), s.auto ? s.auto_minutes : 'disabled', [
    ['disabled', t('history.autoDisabled')],
    ...[...new Set([...VERSION_GAPS, s.auto_minutes])].sort((a, b) => a - b).map(m => [m, gapLabel(m)]),
  ], v => { autoEnabled = v !== 'disabled'; if (autoEnabled) autoMinutes = v; paintKeep() })
  cell(genRow, 'history.setAutoOn', autoPicker); paintKeep()
  box.appendChild(el('hr', 'vsSep'))
  let openIntegrationsAfterClose = false
  const gitHead = el('div', 'mLabel vsGitHead', t('settings.gitGroup'))
  const gitHelp = settingHelp('vsGitHelp', t('history.gitHelp'), null, t('history.gitHelpSettings'), t('history.gitHelpText')) // ? button with the Settings help card pattern
  const gitHelpLink = el('a', 'vsGitHelpLink', t('history.gitHelpSettings')); gitHelpLink.href = '#'; gitHelpLink.onclick = e => { e.preventDefault(); openIntegrationsAfterClose = true; document.querySelector('.mCloseX')?.click() }
  gitHelp.querySelector('.setHelpCard').appendChild(gitHelpLink) // settingHelp only appends its own link for external hrefs, so ours goes in directly
  gitHead.appendChild(gitHelp); box.appendChild(gitHead)
  const git = toggle(box, 'history.setGit', s.git); git.disabled = !s.git_available && !s.git
  if (!s.git_available) { git.parentNode.title = t('history.setNoGit'); box.appendChild(el('p', 'sub', t('history.setNoGit'))) }
  box.appendChild(gitBox)
  const remotePh = 'https://github.com/user/repo.git'
  const gitTop = grid(gitBox); gitTop.classList.add('vsGitTop') // line 1: repository URL and branch side by side
  const remote = field(gitTop, 'history.setRemote', 'url', s.remote, { placeholder: remotePh, maxlength: 300 })
  const branch = field(gitTop, 'history.setBranch', 'text', s.branch || 'main', { maxlength: 100 })
  const gitRow = grid(gitBox); gitRow.classList.add('vsGit') // line 2: token source, token field, test icon
  let tokenMode = draft?.token_mode || (s.has_token ? 'manual' : s.has_global_token ? 'global' : 'manual')
  if (tokenMode === 'global' && !s.has_global_token) tokenMode = 'manual'
  const tokenPicker = settingPicker(t('history.tokenSource'), tokenMode, [
    ['global', s.has_global_token ? t('history.tokenDefault') : t('history.tokenDefaultNone'), undefined, !s.has_global_token],
    ['manual', t('history.tokenManual')],
  ], v => { tokenMode = v; paintTokenMode(); clearTest() })
  cell(gitRow, 'history.tokenSource', tokenPicker)
  const token = secret(gitRow, 'history.tokenManual', draft?.token || '', s.has_token && draft?.token !== '', t('history.tokenManualPh'), '')
  token.forget = !!draft?.forget // a clear intention survives a failed save and reopen, like token_mode
  const testBtn = el('button', 'vsTestBtn') // icon-only test button right of the token field; outcomes go to the log, never inline
  testBtn.type = 'button'; testBtn.innerHTML = svgI('<path d="M6.5 2h3M7 2v4L3.6 12.8A1.4 1.4 0 0 0 5 14.5h6a1.4 1.4 0 0 0 1.4-1.7L9 6V2M5.9 10.5h4.2"/>')
  testBtn.title = t('history.tokenTest'); testBtn.setAttribute('aria-label', t('history.tokenTest'))
  gitRow.appendChild(testBtn)
  let testSeq = 0, testing = false, logSeq = 0
  const logWrap = el('div', 'vsLogWrap'), logToggle = el('button', 'vsLogToggle'), logErr = el('span', 'vsLogErr', t('history.gitLogError')), logPanel = el('div', 'vsLogPanel'), logBox = el('div', 'vsLog')
  logToggle.type = 'button'; logToggle.setAttribute('aria-expanded', 'false'); logToggle.setAttribute('aria-controls', logPanel.id = 'vsGitLog')
  logErr.hidden = true; logPanel.hidden = true; logPanel.tabIndex = 0; logPanel.setAttribute('role', 'log'); logPanel.setAttribute('aria-label', t('history.gitLog')); logBox.appendChild(el('div', 'vsLogLine', t('history.gitLogEmpty'))); logPanel.appendChild(logBox); logToggle.append(el('span', null, t('history.gitLog')), logErr); logWrap.append(logToggle, logPanel)
  const setLogOpen = on => { logPanel.hidden = !on; logToggle.setAttribute('aria-expanded', String(on)) }
  logToggle.onclick = () => setLogOpen(logPanel.hidden)
  const plainLogMsg = msg => { // server messages are technical: show plain sentences instead
    if (msg.startsWith('Push failed: ')) return plainLogMsg(msg.slice(13))
    if (msg === 'Push successful') return t('history.gitLogPushOk')
    const bm = msg.match(/branch (\S+) does not exist/)
    if (msg.includes('Token test successful')) return t('history.gitLogTokenOk') + (bm ? ' ' + t('history.gitLogBranchMissing', { branch: bm[1] }) : '')
    const hit = [['Access denied', 'history.gitLogAccessDenied'], ['Repository not found', 'history.gitLogRepoNotFound'], ['different repository host', 'history.gitLogOtherHost'], ['cannot be read', 'history.gitLogUnreadable'], ['timed out', 'history.gitLogTimeout'], ['Enter a repository URL', 'history.tokenTestNoRemote'], ['Enter a token first', 'history.tokenTestNoToken'], ['No default token saved', 'history.gitLogNoDefault'], ['No token saved for this project', 'history.gitLogNoTokenSaved'], ['No token to test', 'history.gitLogNoTokenSaved'], ['Remote must be', 'history.gitLogBadUrl'], ['Remote host', 'history.gitLogBadUrl'], ['Invalid branch', 'history.gitLogBadBranch'], ['needs Git', 'history.gitLogGitOld'], ['remote branch has commits', 'history.gitLogPushConflict']].find(([sub]) => msg.includes(sub))
    return hit ? t(hit[1]) : t('history.gitLogUnknown') // unknown server wording never reaches the dialog raw
  }
  const paintLogState = ok => { logErr.hidden = ok !== false } // "Log" and the chevron stay normal; the word Error appears in red beside Log after a failure
  const logLine = (msg, ok) => { if (logBox.children.length === 1 && logBox.firstChild.textContent === t('history.gitLogEmpty')) logBox.replaceChildren(); logBox.prepend(el('div', 'vsLogLine ' + (ok ? 'ok' : 'err'), msg)); paintLogState(ok); logPanel.scrollTop = 0 } // newest on top
  const renderLog = entries => { // every entry gets its own line; displayed newest first, bottom is the oldest
    logBox.replaceChildren(...(entries.length ? entries.slice().reverse().map(e => el('div', 'vsLogLine ' + (e.ok ? 'ok' : 'err'), plainLogMsg(e.msg))) : [el('div', 'vsLogLine', t('history.gitLogEmpty'))])); paintLogState(entries.length ? entries[entries.length - 1].ok : null); logPanel.scrollTop = 0
  }
  const refreshLog = async () => { const run = ++logSeq; try { const d = await api('GET', `/api/projects/${project}/versioning/log`); if (run !== logSeq) return true; renderLog(d.entries || []); return true } catch { return false } } // never auto-expands: the line turns red on a last error instead; a stale refresh never overwrites a newer one
  const clearTest = () => { testSeq++ } // edits invalidate an in-flight test; log entries stay as history
  const paintTokenMode = () => { // Default from Settings: the manual field stays visible but disabled, without its X
    token.disabled = tokenMode !== 'manual' || !git.checked
    token._box.querySelectorAll('.vsTools button').forEach(b => { b.disabled = token.disabled })
    const clearBtn = token._box.querySelector('.vsClear'); if (clearBtn) clearBtn.hidden = tokenMode !== 'manual' || (!token.value && !(s.has_token && !token.forget))
    token.placeholder = tokenMode === 'manual' ? (s.has_token && !token.forget && !token.value.trim() ? t('history.setTokenKept') : t('history.tokenManualPh')) : t('history.setTokenGlobal')
  }
  paintTokenMode()
  for (const inp of [remote, branch, token]) inp.addEventListener('input', clearTest)
  token._box.querySelector('.vsClear')?.addEventListener('click', clearTest)
  testBtn.onclick = async () => {
    if (testing || testBtn.disabled) return
    const body = { remote: remote.value.trim(), branch: branch.value.trim() || 'main' } // every outcome goes through the server so it stays in the log history
    if (tokenMode === 'global') body.use_global = true
    else if (token.value.trim()) body.token = token.value.trim()
    else if (s.has_token && !token.forget) body.token = null
    else body.token = ''
    const focusEl = !body.remote ? remote : tokenMode === 'manual' && !token.value.trim() && !(s.has_token && !token.forget) ? token : null
    testing = true; const run = ++testSeq; testBtn.disabled = true
    try {
      const d = await api('POST', `/api/projects/${project}/versioning/test-token`, body)
      if (run !== testSeq) return
      setLogOpen(true) // open first: entries rendered into the live region while visible get announced
      if (!await refreshLog()) logLine(plainLogMsg(d.message), d.ok)
    } catch (e) { if (run === testSeq) { setLogOpen(true); logLine(plainLogMsg(e.message), false) } }
    finally { testing = false; testBtn.disabled = !git.checked; focusEl?.focus() }
  }
  const push = toggle(gitBox, 'history.setPush', s.push)
  box.appendChild(logWrap) // current log at the end of the Git section, above the footer
  git.onchange = () => { clearTest(); gitBox.classList.toggle('off', !git.checked); gitBox.querySelectorAll('input, button, select').forEach(x => { x.disabled = !git.checked }); testBtn.disabled = !git.checked || testing; paintTokenMode() }
  git.onchange()
  const restoreHist = () => { if (histWasOpen && $('histPop')?.style.display === 'none') { $('histPop').style.display = ''; renderHist() } }
  refreshLog() // fills the log; it stays collapsed and shows the red Error word when the last entry failed
  const askPromise = ask(t('history.settings'), { noInput: true, body, ok: t('common.save'), noCancel: true, closeX: true })
  if (projName) { const badge = el('span', 'vsProjectName', projName); badge.title = projName; $('mHead').appendChild(badge) } // plain project name right beside the dialog title, no pill and no dot, just a gap
  if (!await askPromise) { restoreHist(); if (openIntegrationsAfterClose) { if (window.openSettingsCategory) window.openSettingsCategory('integrations'); else setTimeout(() => $('userMain')?.click(), 0) } return }
  restoreHist()
  const next = { auto: autoEnabled, auto_minutes: autoMinutes, auto_keep: Math.min(200, Math.max(1, Math.round(+keep.value) || s.auto_keep)), git: git.checked, remote: remote.value.trim(), branch: branch.value.trim() || 'main', push: push.checked, token_mode: tokenMode, forget: !!token.forget }
  if (tokenMode === 'global') next.token = '' // no project token: pushes fall back to the Default from Settings
  else if (token.value.trim()) next.token = token.value.trim()
  else if (token.forget) next.token = ''
  const payload = { ...next }; delete payload.token_mode; delete payload.forget
  try { await api('PUT', `/api/projects/${project}/versioning`, payload) }
  catch (e) { toast(plainLogMsg(e.message)); versionSettings(project, next); return } // reopen with what was typed
  if (histWasOpen) renderHist() // a lower cap prunes at once
  toast(t('history.setSaved'))
}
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
