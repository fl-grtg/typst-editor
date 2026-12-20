// --- Connection status and pending edits ---
const offBar = $('offline'); const updOff = () => { offBar.style.display = navigator.onLine === false || window.offlineCopy ? 'block' : 'none' }
addEventListener('online', updOff); addEventListener('offline', updOff); updOff()
addEventListener('online', resumeEditing)
async function resumeEditing() {
  if (window.offlineCopy && !await resumeOfflineCopy()) return
  for (const room of [mainDirty && prov, fileLive?.dirty && fileLive.prov]) {
    if (room?.wsconnected) { room.disconnect(); room.connect() } // some browsers keep the socket open through an offline event
  }
  updConn()
  flushAnchors()
  if (activeFile && tabDirty) flushTab()
}
addEventListener('offline', () => { try { updConn() } catch (e) {} }) // WS drops too: status flips to Offline at once
// --- Share as popup next to comment button (not sidebar) ---
let shares = [], shareAgents = [], shareProjectRole = '', shareN = 0
async function loadShares() {
  const id = ++shareN, doc = docId, project = docProject
  let next
  try {
    const result = await api('GET', project ? `/api/projects/${project}` : `/api/docs/${doc}`)
    next = project ? result.members : result.shares
    if (project && result.role === 'owner') {
      const detail = await api('GET', `/api/docs/${doc}`)
      const members = new Set((next || []).map(m => m.username))
      next = [...(next || []), ...(detail.shares || []).filter(m => !members.has(m.username)).map(m => ({ ...m, doc_id: doc }))]
    }
    if (id !== shareN || doc !== docId || project !== docProject) return
    shareProjectRole = project ? result.role : ''
    shareAgents = result.agents || []
  } catch (e) { console.warn('shares failed', e); return }
  if (id !== shareN || doc !== docId || project !== docProject) return
  shares = next
  renderShares()
}
function roleSel(cur) { // Reviewer/Editor options, translated labels, backend values untouched
  const s = el('select')
  ;[['reviewer', t('common.roleReviewer')], ['editor', t('common.roleEditor')]].forEach(([v, lab]) => {
    const o = el('option', null, lab); o.value = v; if (v === cur) o.selected = true; s.appendChild(o)
  })
  return s
}
function renderShares() {
  const doc = docId, project = docProject
  if (!doc || (project ? shareProjectRole !== 'owner' : docRole !== 'owner') || openedTrashed) { $('sharePop').style.display = 'none'; return } // not shareable here: no stale list behind an open pop
  const shareUrl = project ? `/api/projects/${project}/members` : `/api/docs/${doc}/share`
  const p = $('sharePop'); p.replaceChildren()
  const top = el('div', 'sTop')
  const close = icoBtn(null, ICO_X); close.title = t('common.close'); close.setAttribute('aria-label', close.title)
  close.onclick = e => { e.stopPropagation(); p.style.display = 'none' }
  top.append(el('b', null, t('share.title')), close); p.appendChild(top)
  const row = el('div', 'row')
  const inp = el('input'); inp.placeholder = t('share.userPh'); inp.setAttribute('aria-label', t('share.userPh'))
  const sel = roleSel('reviewer'); sel.setAttribute('aria-label', t('common.roleAria'))
  const ok = icoBtn('shareGo', ICO_PLUS); ok.title = t('share.add'); ok.setAttribute('aria-label', ok.title)
  const go = () => { if ((doc !== docId || project !== docProject) || ok.disabled || !inp.value.trim()) return; ok.disabled = true; api('POST', shareUrl,
    { username: inp.value.trim(), role: sel.value })
    .then(() => { if (doc === docId) { inp.value = ''; loadShares() } }).catch(e => toast(e.status === 400 ? t('share.addFailed') : e.message)).finally(() => ok.disabled = false) }
  ok.onclick = go; inp.onkeydown = e => { if (e.key === 'Enter') go() }
  row.append(inp, sel, ok); p.appendChild(row)
  const list = el('div'); list.id = 'shares'
  shares.filter(s => s.role !== 'owner').forEach(s => {
    const div = el('div')
    const memberUrl = s.doc_id ? `/api/docs/${s.doc_id}/share` : shareUrl
    div.appendChild(el('span', 'who', s.username + (s.doc_id ? ' / ' + t('projects.documentOnly') : '') + ' '))
    const rs = roleSel(s.role); rs.setAttribute('aria-label', t('share.roleFor', { user: s.username })) // role editable inline (same endpoint as invite)
    rs.onchange = async () => {
      if (s.role === 'editor' && rs.value === 'reviewer' && !await ask(t('share.downgradeConfirm'), { noInput: true, danger: true, ok: t('share.downgrade') })) { rs.value = s.role; return }
      if (doc !== docId || project !== docProject) return
      api('POST', memberUrl, { username: s.username, role: rs.value })
        .then(() => { if (doc === docId) loadShares() }).catch(e => { rs.value = s.role; toast(e.message) })
    }
    const x = icoBtn(null, ICO_X); x.title = t('share.removeShare'); x.setAttribute('aria-label', x.title)
    x.onclick = async () => {
      const warning = project && !s.doc_id ? t('projects.removeMemberWarning') : ''
      if (!await ask([t('share.removeConfirm', { user: s.username }), warning].filter(Boolean).join('\n'), { noInput: true, danger: true, ok: t('share.remove') })) return
      if (doc !== docId || project !== docProject) return
      api('DELETE', memberUrl + '/' + encodeURIComponent(s.username)).then(() => { if (doc === docId) loadShares() }).catch(e => toast(e.message))
    }
    div.append(rs, x); list.appendChild(div)
  })
  for (const { name, owner } of shareAgents) {
    const agent = el('div', 'shareAgent')
    agent.appendChild(el('span', 'who', agentLabel(name, owner)))
    list.appendChild(agent)
  }
  p.appendChild(list)
  renderInviteLinks(p, project ? `/api/projects/${project}` : `/api/docs/${doc}`, !!project)
  renderReadLinks(p, doc)
  loadMembers()
}
const ICO_LINK = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.8 9.2a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-.7.7"/><path d="M9.2 6.8a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l.7-.7"/></svg>'
function linkBox(url) { // Only the creation response contains the URL.
  const box = el('div', 'row readLinkBox')
  const code = el('code', 'readLinkUrl', url); code.title = url
  const copy = icoBtn('ghost', ICO_DUP); copy.type = 'button'; copy.title = t('share.copyLink'); copy.setAttribute('aria-label', copy.title)
  box.append(code, copy)
  code.onclick = () => { const s = getSelection(), r = document.createRange(); r.selectNodeContents(code); s.removeAllRanges(); s.addRange(r) }
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(code.textContent); toast(t('common.copied')) }
    catch (e) { code.click(); try { document.execCommand('copy') } catch (_) {} toast(t('common.copied')) }
  }
  return box
}
function linkSection(p, title, hint) { // section head: the explanation sits in its tooltip, not in the popover
  const head = el('b', 'shareSec', title); head.title = hint; p.appendChild(head)
  const row = el('div', 'row readCreateRow')
  const btn = icoBtn('ghost', ICO_PLUS); btn.title = t('share.createLink') + ' – ' + hint; btn.setAttribute('aria-label', t('share.createLink'))
  return { row, btn }
}
async function linkBusy(btn, fn) { // one request at a time; the icon stays, the button only greys out
  if (btn.disabled) return
  btn.disabled = true
  try { await fn() } catch (e) { toast(e.message) } finally { btn.disabled = false }
}
const shortDate = iso => { try { return new Date(iso).toLocaleDateString(document.documentElement.lang || undefined, { day: '2-digit', month: '2-digit' }) } catch (e) { return (iso || '').slice(5, 10) } }
function linkList(p, row, id, url, key, label) {
  const list = el('div'), doc = docId
  list.id = id; p.append(row, list)
  let seq = 0, fresh = null
  async function load() {
    const n = ++seq
    let links
    try { links = (await api('GET', url))[key] } catch (e) { console.warn(key, e); return }
    if (n !== seq || doc !== docId || !list.isConnected) return
    if (fresh && !links.some(item => item.hint === fresh.hint)) { fresh.box.remove(); fresh = null }
    list.replaceChildren()
    for (const item of links) {
      const div = el('div', 'readRow'), ico = el('span', 'readRowIco')
      ico.innerHTML = ICO_LINK
      const x = icoBtn(null, ICO_X); x.title = t('share.revoke'); x.setAttribute('aria-label', x.title)
      x.onclick = () => linkBusy(x, async () => {
        await api('DELETE', `${url}/${item.hint}`)
        if (fresh?.hint === item.hint) { fresh.box.remove(); fresh = null }
        div.remove()
        load()
      })
      div.append(ico, label(item), x)
      if (fresh?.hint === item.hint) div.append(fresh.box)
      list.append(div)
    }
  }
  load()
  return (hint, link) => {
    if (doc !== docId || !list.isConnected) return
    fresh?.box.remove()
    fresh = { hint, box: linkBox(link) }
    row.after(fresh.box) // Keep the one-time URL available even if the refresh fails.
    load()
  }
}
function renderInviteLinks(p, base, project) { // join links: project links add the person as a member, doc links share one document
  const doc = docId
  const { row, btn } = linkSection(p, t('share.inviteTitle'), t(project ? 'share.inviteProjectHint' : 'share.inviteHint'))
  const sel = roleSel('reviewer'); sel.setAttribute('aria-label', t('common.roleAria'))
  row.append(sel, btn)
  const show = linkList(p, row, 'invList', base + '/invites', 'invites', inv => {
    const roleName = ({ editor: t('common.roleEditor'), reviewer: t('common.roleReviewer') })[inv.role] || inv.role
    const who = el('span', 'who', t('share.inviteRow', { role: roleName, date: shortDate(inv.created_at) }))
    who.title = t('share.inviteRowTip', { date: (inv.created_at || '').slice(0, 10) })
    return who
  })
  btn.onclick = () => doc === docId && linkBusy(btn, async () => {
    const r = await api('POST', base + '/invite', { role: sel.value })
    show(r.hint, location.origin + '/?join=' + r.token)
  })
}
function renderReadLinks(p, doc) { // account-less read-only links (/api/docs/{id}/read-token*)
  const { row, btn } = linkSection(p, t('share.readTitle'), t('share.readHint'))
  const exp = el('select'); exp.setAttribute('aria-label', t('share.readExpiry'))
  ;[['', t('share.readNever')], ['7', t('share.readDays', { n: 7 })], ['30', t('share.readDays', { n: 30 })], ['90', t('share.readDays', { n: 90 })]].forEach(([v, lab]) => {
    const o = el('option', null, lab); o.value = v; exp.appendChild(o)
  })
  row.append(exp, btn)
  const show = linkList(p, row, 'readList', `/api/docs/${doc}/read-tokens`, 'tokens', tok => {
    const label = tok.expires_at ? t('share.readRowExp', { exp: shortDate(tok.expires_at) }) : t('share.readRow', { date: shortDate(tok.created_at) })
    const who = el('span', 'who', label); who.title = (tok.created_at || '').slice(0, 10)
    return who
  })
  btn.onclick = () => doc === docId && linkBusy(btn, async () => {
    const r = await api('POST', `/api/docs/${doc}/read-token`, exp.value ? { expires_in_days: +exp.value } : {})
    show(r.hint, location.origin + '/?read=' + r.token)
  })
}
async function checkJoin() { // redeem ?join=TOKEN invite link via POST body (no token in URL/logs); returns doc id or null
  const j = new URLSearchParams(location.search).get('join')
  if (!j) return null
  history.replaceState(null, '', location.pathname) // always clear: never leave token in URL/history, even on error
  try {
    const r = await api('POST', '/api/join', { token: j })
    if (r.project) await sidebar().catch(() => {}) // the new project shows up before its document opens
    if (r.id) await openDoc(r.id)
    else toast(t('share.joinedEmpty'))
    return r.id || r.project
  }
  catch (e) { toast(e.message); return null }
}
function checkInvite() { // ?invite=CODE opens registration view with code prefilled (never auto-submits, never leaves token in URL)
  const q = new URLSearchParams(location.search)
  if (!q.has('invite')) return
  const code = (q.get('invite') || '').trim()
  q.delete('invite')
  const rest = q.toString()
  history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '')) // clear token, keep ?join= for checkJoin
  if (!code) return
  if (!regMode) $('mode').click()
  $('inv').value = code
}
$('shareBtn').onclick = async e => {
  e.stopPropagation()
  if (!showPop('sharePop')) return
  const pop = $('sharePop'), focus = document.activeElement
  pop.replaceChildren()
  await loadShares()
  if (pop.offsetWidth && document.activeElement === focus) pop.querySelector('input')?.focus()
}
const POP_EXTRA_TRIGGERS = { tplPop: ['tplBtn'], symPop: ['symBtn'], setPop: ['railAv'] }
function closePopsOnOutside(e) {
  if (e.target.closest('#modal,#toast,#menu,#submenu,[role^=menuitem]')) return
  for (const p of Object.keys(POP_BTN)) { // click outside closes (one loop not 5 blocks)
    const box = $(p)
    if (!box || box.style.display === 'none') continue
    const triggers = new Set(popTriggers(p))
    const primary = $(POP_BTN[p])
    if (primary) triggers.add(primary)
    for (const id of POP_EXTRA_TRIGGERS[p] || []) { const alt = $(id); if (alt) triggers.add(alt) }
    if (![...triggers].some(t => t.contains(e.target)) && !box.contains(e.target)) {
      box.style.display = 'none'
      triggers.forEach(t => t.setAttribute('aria-expanded', 'false'))
    }
  }
  const pop = $('pop') // click outside closes, never with text draft (highlight/tooltip opens, not closes)
  if (pop && popAnchor != null && pop.style.display !== 'none' && Date.now() - popT > 300 && !e.target.closest('#pop,.cm-gutters,#cNew,.cm-hl,[data-suggestion-change],[data-suggestion-id],.cm-tooltip')
      && !pvHasCommentDraft())
    closePop()
}
document.addEventListener('click', closePopsOnOutside)
document.addEventListener('pointerdown', e => { if (e.pointerType === 'touch') closePopsOnOutside(e) }, { passive: true })
