// --- PWA: offline bar (no service worker since 2026-10-03; plain HTTP caching) ---
const offBar = $('offline'); const updOff = () => { offBar.style.display = navigator.onLine === false ? 'block' : 'none' }
addEventListener('online', updOff); addEventListener('offline', updOff); updOff()
addEventListener('online', () => { try { updConn() } catch (e) {} }) // repaint calmly, no toast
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
function roleSel(cur, onPick, extra, align) { // Reviewer/Editor as an app menu, translated labels, backend values untouched
  return ddBtn([['reviewer', t('common.roleReviewer')], ['editor', t('common.roleEditor')]], cur, onPick, { extra, align })
}
function ddBtn(options, cur, onPick, { extra = [], align = 'left', label = null } = {}) { // app-style dropdown: a button opening #menu, a tick on the current choice
  const b = el('button', 'ddBtn')
  b.type = 'button'; b.value = cur
  b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false')
  const paint = () => { b.textContent = label ? label(b.value) : options.find(o => o[0] === b.value)?.[1] || '' }
  paint()
  b.onclick = e => {
    e.stopPropagation()
    if (b.getAttribute('aria-expanded') === 'true') return window.closeMenu(true)
    const items = options.map(o => Array.isArray(o) ? {
      label: o[1], checked: o[0] === b.value,
      run: async () => {
        const prev = b.value
        b.value = o[0]; paint(); b.focus()
        if (prev !== o[0] && onPick && await onPick(o[0], prev) === false) { b.value = prev; paint() }
      },
    } : o)
    window.showMenuAt(b, items.concat(extra), align, { name: 'shareChoice', focusChecked: true, keepPopovers: true, matchWidth: b.offsetWidth > 160 })
  }
  return b
}
let shareContacts = []
function renderShares() {
  const doc = docId, project = docProject
  document.querySelectorAll('.shareSuggest').forEach(n => n.remove())
  if (!doc || (project ? shareProjectRole !== 'owner' : docRole !== 'owner') || openedTrashed) { $('sharePop').style.display = 'none'; return } // not shareable here: no stale list behind an open pop
  const shareUrl = project ? `/api/projects/${project}/members` : `/api/docs/${doc}/share`
  const p = $('sharePop'); p.replaceChildren()
  const top = el('div', 'sTop'), body = el('div', 'popBody')
  top.append(el('b', null, t('share.title'))); p.append(top, body)
  const row = el('div', 'row')
  const inp = el('input'); inp.placeholder = t('share.userPh'); inp.setAttribute('aria-label', t('share.userPh')); inp.autocomplete = 'off'
  const sel = roleSel('reviewer'); sel.setAttribute('aria-label', t('common.roleAria'))
  const ok = el('button', 'shareGo', t('share.invite')); ok.type = 'button'; ok.title = t('share.add')
  const go = () => { if ((doc !== docId || project !== docProject) || ok.disabled || !inp.value.trim()) return; ok.disabled = true; api('POST', shareUrl,
    { username: inp.value.trim(), role: sel.value })
    .then(() => { if (doc === docId) { inp.value = ''; loadShares() } }).catch(e => toast(e.status === 400 ? t('share.addFailed') : e.message)).finally(() => ok.disabled = false) }
  ok.onclick = go
  const box = el('div', 'mbox shareSuggest')
  let picks = [], at = 0
  const closeSuggest = () => { box.remove(); picks = [] }
  const choose = n => { inp.value = n; closeSuggest(); inp.focus() }
  const suggest = () => { // people you already work with, best prefix match first
    const q = inp.value.trim().toLowerCase(), taken = new Set([user, ...shares.map(s => s.username)])
    picks = q ? shareContacts.filter(n => !taken.has(n) && n.toLowerCase().includes(q) && n.toLowerCase() !== q)
      .sort((a, b) => Number(b.toLowerCase().startsWith(q)) - Number(a.toLowerCase().startsWith(q))).slice(0, 6) : []
    if (!picks.length) return closeSuggest()
    at = Math.min(at, picks.length - 1)
    box.replaceChildren(...picks.map((n, i) => {
      const b = el('button', i === at ? 'on' : null), av = el('span', 'mboxIco shAv')
      b.type = 'button'; paintAuthorAvatar(av, n)
      b.append(av, el('span', 'mboxName', n))
      b.onpointerdown = e => { e.preventDefault(); choose(n) }
      return b
    }))
    if (!box.isConnected) document.body.appendChild(box)
    const r = inp.getBoundingClientRect()
    box.style.minWidth = r.width + 'px'; box.style.left = r.left + 'px'; box.style.top = r.bottom + 4 + 'px'
  }
  inp.oninput = () => { at = 0; suggest() }
  inp.onblur = () => setTimeout(() => { if (document.activeElement !== inp) closeSuggest() }, 150)
  inp.onkeydown = e => {
    if (picks.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { at = (at + (e.key === 'ArrowDown' ? 1 : picks.length - 1)) % picks.length; suggest() }
    else if (picks.length && (e.key === 'Enter' || e.key === 'Tab')) choose(picks[at])
    else if (picks.length && e.key === 'Escape') closeSuggest()
    else { if (e.key === 'Enter') go(); return }
    e.preventDefault(); e.stopPropagation()
  }
  row.append(inp, sel, ok); body.appendChild(row)
  body.appendChild(el('b', 'shareSec', t('share.accessTitle')))
  const list = el('div'); list.id = 'shares'
  const person = (name, agent) => { // avatar, name and a slot for the role
    const div = el('div', 'shareRow'), av = el('span', 'shAv'), tx = el('span', 'shTx')
    paintAuthorAvatar(av, agent ? '' : name, agent)
    tx.appendChild(el('span', 'who', agent ? agentLabel(agent, name) : name))
    div.append(av, tx); list.appendChild(div)
    return { div, tx }
  }
  const me = person(user)
  me.tx.firstChild.appendChild(el('span', 'shMe', ' ' + t('share.you')))
  me.div.appendChild(el('span', 'shRoleTxt', t('common.roleOwner')))
  shares.filter(s => s.role !== 'owner').forEach(s => {
    const { div, tx } = person(s.username)
    const memberUrl = s.doc_id ? `/api/docs/${s.doc_id}/share` : shareUrl
    if (s.doc_id) tx.appendChild(el('span', 'shSub', t('projects.documentOnly')))
    const remove = async () => {
      const warning = project && !s.doc_id ? t('projects.removeMemberWarning') : ''
      if (!await ask([t('share.removeConfirm', { user: s.username }), warning].filter(Boolean).join('\n'), { noInput: true, danger: true, ok: t('share.remove') })) return
      if (doc !== docId || project !== docProject) return
      api('DELETE', memberUrl + '/' + encodeURIComponent(s.username)).then(() => { if (doc === docId) loadShares() }).catch(e => toast(e.message))
    }
    const rs = roleSel(s.role, async (role, prev) => { // role editable inline (same endpoint as invite); removing lives in the same menu
      if (prev === 'editor' && role === 'reviewer' && !await ask(t('share.downgradeConfirm'), { noInput: true, danger: true, ok: t('share.downgrade') })) return false
      if (doc !== docId || project !== docProject) return false
      return api('POST', memberUrl, { username: s.username, role })
        .then(() => { if (doc === docId) loadShares() }).catch(e => { toast(e.message); return false })
    }, [{ sep: true }, { label: t('share.removeShare'), danger: true, run: remove }], 'right')
    rs.classList.add('quiet'); rs.setAttribute('aria-label', t('share.roleFor', { user: s.username }))
    div.appendChild(rs)
  })
  for (const { name, owner } of shareAgents) person(owner, name).div.classList.add('shareAgent')
  body.appendChild(list)
  renderLinks(body, doc, project ? `/api/projects/${project}` : `/api/docs/${doc}`, !!project)
  loadMembers()
}
const ICO_LINK = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.8 9.2a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-.7.7"/><path d="M9.2 6.8a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l.7-.7"/></svg>'
const linkUrls = new Map() // list url + link kind -> { key, url } of the link made in this session: the server keeps only a hash, so only that one can be copied again
async function copyText(text) { // the Clipboard API needs a secure context; plain HTTP on a LAN address falls back to execCommand
  try { await navigator.clipboard.writeText(text); return true } catch (e) {}
  const back = document.activeElement, ta = el('textarea')
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0'
  document.body.appendChild(ta); ta.select()
  let ok = false
  try { ok = document.execCommand('copy') } catch (e) {}
  ta.remove(); back?.focus?.()
  return ok
}
const shortDate = iso => { try { return new Date(iso).toLocaleDateString(document.documentElement.lang || undefined, { day: '2-digit', month: '2-digit' }) } catch (e) { return (iso || '').slice(5, 10) } }
const INVITE_DAYS = 7 // backend INVITE_SECONDS
function renderLinks(body, doc, base, project) { // pick what the link allows, copy it; the active links stay folded behind a count
  body.appendChild(el('b', 'shareSec', t('share.linksTitle')))
  const invUrl = base + '/invites', readUrl = `/api/docs/${doc}/read-tokens`
  const roleName = r => ({ editor: t('common.roleEditor'), reviewer: t('common.roleReviewer') })[r] || r
  const expName = d => d ? t('share.readDays', { n: d }) : t('share.readNever')
  const kindLabel = v => { const [type, arg] = v.split(':'); return type === 'invite' ? t('share.linkInviteAs', { role: roleName(arg) }) : t('share.linkRead') + ' · ' + expName(arg) }
  const hint = el('div', 'linkHint')
  const paintHint = v => { hint.textContent = v.startsWith('invite') ? t(project ? 'share.inviteProjectHint' : 'share.inviteHint') : t('share.readHint') }
  const kind = ddBtn([
    { head: t('share.inviteTitle') }, ['invite:reviewer', kindLabel('invite:reviewer')], ['invite:editor', kindLabel('invite:editor')],
    { sep: true }, { head: t('share.readTitle') }, ...['', '7', '30', '90'].map(d => ['read:' + d, expName(d)]),
  ], 'invite:reviewer', v => paintHint(v), { label: kindLabel })
  kind.classList.add('linkKind'); kind.setAttribute('aria-label', t('share.linkKind'))
  const copy = el('button', 'linkCopy', t('share.copyLink')); copy.type = 'button'
  const create = el('div', 'linkCreate'); create.append(kind, copy)
  paintHint(kind.value)
  const fold = el('div', 'linkActive'), toggle = el('button', 'linkToggle'), list = el('div', 'linkList')
  toggle.type = 'button'; toggle.title = t('share.noCopyTip'); toggle.setAttribute('aria-expanded', 'false'); list.hidden = true; fold.hidden = true
  toggle.onclick = () => { list.hidden = !list.hidden; toggle.setAttribute('aria-expanded', String(!list.hidden)) }
  fold.append(toggle, list)
  body.append(create, hint, fold)
  let active = [], seq = 0
  copy.onclick = () => doc === docId && linkBusy(copy, async () => {
    const [type, arg] = kind.value.split(':'), listUrl = type === 'invite' ? invUrl : readUrl
    const known = linkUrls.get(listUrl + '|' + kind.value)
    let url = known && active.some(item => item.key === known.key) ? known.url : ''
    if (!url) {
      const r = type === 'invite' ? await api('POST', base + '/invite', { role: arg }) : await api('POST', `/api/docs/${doc}/read-token`, arg ? { expires_in_days: +arg } : {})
      url = location.origin + (type === 'invite' ? '/?join=' : '/?read=') + r.token
      linkUrls.set(listUrl + '|' + kind.value, { key: listUrl + '|' + r.hint, url })
      load()
    }
    const ok = await copyText(url)
    create.nextElementSibling?.classList.contains('linkUrlBox') && create.nextElementSibling.remove()
    if (!ok) { // no clipboard at all: the link is selected for Ctrl+C
      const box = el('input', 'linkUrlBox'); box.readOnly = true; box.value = url; box.setAttribute('aria-label', t('share.copyLink'))
      create.after(box); box.focus(); box.select()
    }
    copy.textContent = t(ok ? 'common.copied' : 'share.copyLink')
    setTimeout(() => { copy.textContent = t('share.copyLink') }, 1500)
  })
  async function load() {
    const n = ++seq
    let inv, read
    try { [inv, read] = await Promise.all([api('GET', invUrl), api('GET', readUrl)]) } catch (e) { console.warn('links', e); return }
    if (n !== seq || doc !== docId || !list.isConnected) return
    active = [...inv.invites.map(i => ({ ...i, kind: 'invite', url: invUrl })), ...read.tokens.map(r => ({ ...r, kind: 'read', url: readUrl }))]
      .map(item => ({ ...item, key: item.url + '|' + item.hint }))
      .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
    fold.hidden = !active.length
    toggle.textContent = t(active.length === 1 ? 'share.activeLink' : 'share.activeLinks', { n: active.length })
    list.replaceChildren()
    for (const item of active) {
      const div = el('div', 'linkItem'), ico = el('span', 'linkIco')
      const until = item.kind === 'invite' ? new Date(Date.parse(item.created_at) + INVITE_DAYS * 864e5).toISOString() : item.expires_at
      div.dataset.kind = item.kind; ico.innerHTML = item.kind === 'invite' ? ICO_LINK : ICO_EYE
      div.append(ico, el('span', 'who', item.kind === 'invite' ? t('share.linkInviteAs', { role: roleName(item.role) }) : t('share.linkRead')),
        el('span', 'shSub', until ? t('share.readRowExp', { exp: shortDate(until) }) : t('share.readRow', { date: shortDate(item.created_at) })))
      const x = icoBtn('shX', ICO_X); x.title = t('share.revoke'); x.setAttribute('aria-label', x.title)
      x.onclick = () => linkBusy(x, async () => { await api('DELETE', `${item.url}/${item.hint}`); div.remove(); await load() })
      div.appendChild(x)
      list.appendChild(div)
    }
  }
  load()
}
async function linkBusy(btn, fn) { // one request at a time; the button only greys out
  if (btn.disabled) return
  btn.disabled = true
  try { await fn() } catch (e) { toast(e.message) } finally { btn.disabled = false }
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
  api('GET', '/api/contacts').then(r => { shareContacts = r.users || [] }).catch(() => {})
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
      && ![...pop.querySelectorAll('input,textarea,[data-comment-input]')].some(i => i.value.trim()))
    closePop()
}
document.addEventListener('click', closePopsOnOutside)
document.addEventListener('pointerdown', e => { if (e.pointerType === 'touch') closePopsOnOutside(e) }, { passive: true })
