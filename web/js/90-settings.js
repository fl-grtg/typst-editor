// --- Settings: click on user box (font/zoom, profile, password, account) ---
document.body.appendChild($('setPop'))
$('userMain').onclick = e => {
  e.stopPropagation()
  if (showPop('setPop')) {
    apiKeys = null; sessList = null; gitTokenForget = false; window.zoteroResetSettings?.()
    $('setPop').classList.remove('setDetail')
    renderSettings()
  }
}
kb($('userMain'), () => $('userMain').click())
let apiKeys = null, apiKeysLoading = false, lastKeySecret = ''
let gitSaving = false, gitHasToken = false, gitTokenForget = false, gitTokenRevision = 0
const gitEmail = { saved: '', draft: null, timer: 0, saving: false, pending: null, error: '', revision: 0 }
let settingsCategory = 'account'
const SETTINGS_CATS = [
  ['account', 'settings.navAccount'], ['sessions', 'settings.navSessions'], ['notifications', 'inbox.watchMenu'],
  ['appearance', 'menu.appearance'], ['editor', 'settings.navEditor'], ['shortcuts', 'settings.navShortcuts'],
  ['integrations', 'settings.navIntegrations'], ['api', 'settings.navApi'], ['storage', 'settings.navStorage']
]
const SETTINGS_IN = { // settings the command search finds by their own name
  account: ['settings.changeAvatar', 'settings.changeName', 'settings.changePassword'],
  appearance: ['settings.language', 'settings.theme', 'settings.palette', 'settings.uiSize'],
  editor: ['settings.lineWrap', 'editor.spell', 'settings.editorFontSize', 'settings.tabWidth', 'settings.previewZoom'],
  integrations: ['settings.gitGroup', 'zotero.title'], api: ['settings.keys'], storage: ['settings.backup'],
}
const settingsIcons = {
  account: '<circle cx="8" cy="5.2" r="2.9"/><path d="M2.5 14c.5-3 2.6-4.6 5.5-4.6s5 1.6 5.5 4.6"/>',
  appearance: '<circle cx="8" cy="8" r="6"/><path d="M8 2a6 6 0 0 0 0 12z" fill="currentColor"/>',
  editor: '<path d="m2 13 1-3 8-8 3 3-8 8-4 1zM9 4l3 3M9 14h5"/>',
  shortcuts: '<rect x="1" y="3" width="14" height="10" rx="2"/><path d="M4 6h.1M8 6h.1M12 6h.1M5 10h6"/>',
  notifications: '<path d="M2 11c2-1 1.5-3 2-6a4 4 0 0 1 8 0c.5 3 0 5 2 6zM6.5 14a2 2 0 0 0 3 0"/>',
  sessions: '<rect x="1" y="2" width="10" height="9" rx="1.5"/><path d="M6 11v3m-3 0h5"/><rect x="10" y="6" width="5" height="8" rx="1" fill="var(--card)"/>',
  integrations: '<path d="m6 9 4-4M4 7l-1.5 1.5a3.5 3.5 0 0 0 5 5L9 12M7 4l1.5-1.5a3.5 3.5 0 0 1 5 5L12 9"/>',
  api: '<path d="M4.5 4.5 1 8l3.5 3.5m7-7L15 8l-3.5 3.5M9.5 2l-3 12"/>',
  storage: '<path d="M1 9 3 3h10l2 6"/><rect x="1" y="9" width="14" height="5" rx="1.5"/><path d="M4 11.5h.1M7 11.5h.1"/>',
}
function settingsOverview(rail, buttons, views, query) {
  const mobile = mobileLayout.matches, nav = rail.querySelector('nav')
  const field = el('div', 'setSearch'), search = el('input'), clear = icoBtn('qClear', ICO_X)
  field.innerHTML = svgI('<circle cx="7" cy="7" r="4.8"/><path d="m10.5 10.5 3.5 3.5"/>')
  search.type = 'search'; search.id = 'setSearch'; search.placeholder = t('settings.search')
  search.spellcheck = false
  search.setAttribute('aria-label', search.placeholder)
  clear.type = 'button'; clear.title = t('docs.clearSearch'); clear.setAttribute('aria-label', clear.title)
  clear.onclick = () => { search.value = ''; filter(); search.focus() }
  field.append(search, clear)
  const empty = el('div', 'setEmpty', t('docs.noHits')); empty.setAttribute('role', 'status')
  const entries = SETTINGS_CATS.map(([id, key]) => {
    const b = buttons[id], label = t(key), name = el('span', 'setName')
    if (mobile) {
      const icon = el('span', 'setIcon')
      icon.setAttribute('aria-hidden', 'true')
      if (id === 'account') paintAvatar(icon, user, colOf(user))
      else icon.innerHTML = svgI(settingsIcons[id])
      b.innerHTML = ICO_NEXT; b.prepend(icon, name)
    } else b.append(name)
    // Only index label text, never form values, help popovers or session data.
    const terms = []
    for (const node of views[id].querySelectorAll('h4, label, .paletteRow > span:first-child, .accountField > span:first-child, .shortcutLabel')) {
      if (node.firstChild?.nodeType === Node.TEXT_NODE) terms.push({ node, text: node.firstChild.data })
    }
    return { b, label, terms, name, id }
  })
  const first = () => nav.querySelector('button:not([hidden])')
  const filter = (navigate = false) => {
    const q = search.value.trim().toLowerCase()
    const focused = nav.contains(document.activeElement) ? document.activeElement : null
    clear.hidden = !search.value
    const titles = [], details = []
    for (const { b, label, terms, name, id } of entries) {
      let match = label.toLowerCase().includes(q) ? label : ''
      if (match) titles.push(b)
      else details.push(b)
      for (const { node, text } of terms) {
        if (q && text.toLowerCase().includes(q) && (id === 'shortcuts' || !node.closest('[hidden]'))) {
          match ||= text
          // Keep siblings such as help buttons intact, even in flex headings.
          const span = el('span')
          span.append(searchFrag(text, q)); node.firstChild.replaceWith(span)
        } else if (node.firstChild.nodeType !== Node.TEXT_NODE) node.firstChild.replaceWith(text)
      }
      b.hidden = !match
      name.replaceChildren(searchFrag(label, q))
      if (match && match !== label) {
        const detail = el('small')
        detail.append(searchFrag(match, q)); name.append(detail)
      } else if (mobile && id === 'account') name.append(el('small', null, user))
    }
    nav.replaceChildren(...titles, ...details, empty) // direct category matches come before settings inside other categories
    empty.hidden = !!first()
    rail.querySelector('.setOut').hidden = !!q
    rail.scrollTop = 0
    if (focused && !focused.hidden) focused.focus()
    if (navigate && !mobile && q && !window.scHasPendingState?.()) first()?.click()
  }
  search.value = query; search.oninput = () => filter(true); filter()
  search.onkeydown = e => {
    if (e.key !== 'Enter' || e.isComposing) return
    e.preventDefault()
    first()?.click()
  }
  return field
}
const settingsError = message => toast(message || t('common.requestFailed'), null, null, 5000, 'error')
function paintGitEmail() {
  const input = $('gitEmail'), status = $('gitEmailStatus')
  if (!input) return
  const value = gitEmail.draft ?? gitEmail.saved
  if (input.value !== value) input.value = value
  input.setAttribute('aria-invalid', String(!!gitEmail.error))
  status.textContent = gitEmail.error ? t(gitEmail.error) : ''
}
async function saveGitEmail() {
  clearTimeout(gitEmail.timer); gitEmail.timer = 0
  if (gitEmail.draft === null) return
  const value = gitEmail.draft.trim()
  if (value && !/^[^@\s<>,]+@[^@\s<>,]+$/.test(value)) {
    gitEmail.error = 'settings.gitEmailInvalid'; paintGitEmail()
    return
  }
  gitEmail.error = ''
  // Keep the latest validated write separate from the draft, which ends on close.
  gitEmail.pending = value
  if (gitEmail.saving) return
  gitEmail.saving = true
  while (gitEmail.pending !== null) {
    const email = gitEmail.pending
    gitEmail.pending = null
    try {
      const d = await api('POST', '/api/me/git-email', { git_email: email })
      gitEmail.revision++
      gitEmail.saved = d.git_email
      if (gitEmail.draft?.trim() === email && gitEmail.pending === null) {
        clearTimeout(gitEmail.timer); gitEmail.timer = 0; gitEmail.draft = null
      }
    } catch (e) {
      if (gitEmail.pending === null) {
        if (gitEmail.draft?.trim() === email) gitEmail.error = 'settings.gitEmailFailed'
        settingsError(e.message)
      }
    }
    paintGitEmail()
  }
  gitEmail.saving = false
}
const AGENT_PROMPT = `This setup prompt was copied from Typst Editor, a web app for Typst documents. The user may not have read it. Explain in their language what access the API key grants, then set up MCP for them.
1. Read this skill first and install it if supported: https://raw.githubusercontent.com/fl-grtg/typst-editor/main/skills/typst-editor/SKILL.md
2. Use ${location.origin} as the server address. If unreachable, ask for one you can reach instead.
3. Guide the user to create a key under Settings > API and agent > API keys. Use secure input or guide them to enter it locally. Never put it in chat or commits.
4. Configure your client: Streamable HTTP at <server address>/mcp, header "Authorization: Bearer <key>".
5. Explain any required restart. Confirm success only after the MCP tool ls("/") succeeds.`
const themeIcons = {
  system: svgI('<rect x="1.5" y="2" width="13" height="9" rx="1.5"/><path d="M8 11v3M5 14h6"/>'),
  light: '<svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="2.8"/><path d="M8 1.6v1.4M8 13v1.4M1.6 8H3M13 8h1.4M3.5 3.5l1 1M11.5 11.5l1 1M3.5 12.5l1-1M11.5 4.5l1-1"/></svg>',
  dark: '<svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.4 9.6A5.6 5.6 0 0 1 6.4 2.6a5.6 5.6 0 1 0 7 7z"/></svg>'
}
function paintThemeBtn() {
  let dark = false
  try {
    const m = document.documentElement.getAttribute('data-theme')
    const mode = m === 'light' || m === 'dark' ? m : 'system'
    dark = mode !== 'system' ? mode === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
  } catch (e) {}
  const lbl = dark ? t('menu.toLight') : t('menu.toDark')
  document.querySelectorAll('[data-rail="theme"]').forEach(b => { b.innerHTML = dark ? themeIcons.light : themeIcons.dark; b.title = lbl; b.setAttribute('aria-label', lbl) })
  try { const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(); if (bg) document.querySelectorAll('meta[name="theme-color"]').forEach(m => m.setAttribute('content', bg)) } catch (e) {}
  try { window.scPaintTooltips?.() } catch (e) {}
}
function refreshLang() {
  applyI18n()
  try { paintThemeBtn() } catch (e) {}
  try { if (typeof paintSecs === 'function') paintSecs() } catch (e) {}
  try { if (typeof paintMe === 'function' && user) paintMe() } catch (e) {}
  try { if (typeof updPos === 'function') updPos() } catch (e) {}
  if (docId || tplName) {
    updConn()
    const role = tplName ? 'owner' : docRole
    $('role').textContent = t(({ owner: 'common.roleOwner', editor: 'common.roleEditor', reviewer: 'common.roleReviewer' })[role])
    if (tplName) paintCrumb()
    tabSig = ''
    paintTabs(false)
  } else if (trashEntryId) {
    $('role').textContent = t('docs.trashBadge')
    $('crumb').textContent = t('docs.trashSec')
  }
  paintFindOptions()
  try { if (typeof paintOutline === 'function') paintOutline() } catch (e) {}
  try { if (typeof paintBadge === 'function') paintBadge() } catch (e) {}
  if (welcomeOn()) paintWelcome() // the start page is localized too
  window.Present?.relabel()
  try { if (user && typeof sidebar === 'function') sidebar().catch(() => {}) } catch (e) {}
  try { window.scPaintTooltips?.() } catch (e) {}
}
function setLang(lang) {
  if (!uiLanguages.includes(lang)) return
  // Save indicators and the unsaved-changes guard compare the localized status.
  const save = $('save')
  const status = ['docs.saved', 'docs.saving', 'docs.offlineRetry', 'projects.localDraft'].find(key => save.textContent === t(key))
  const error = t('docs.saveError', { msg: '' })
  if (status) save.textContent = t(status, null, lang)
  else if (save.textContent.startsWith(error)) save.textContent = t('docs.saveError', { msg: save.textContent.slice(error.length) }, lang)
  for (const key of ['shell.readOnly', 'projects.readonlyDraft']) {
    if (save.title === t(key)) save.title = t(key, null, lang)
  }
  langCur = lang
  try { window.I18N_LANG = langCur } catch (e) {}
  lsSet(LANG_KEY, langCur)
  refreshLang()
  try { scQuery = ''; scQueryIsCombo = false } catch (e) {} // localized labels change: a stale filter would match nothing
  if ($('setSearch')) $('setSearch').value = ''
  try { renderSettings() } catch (e) {}
  try { const s = $('langSel'); if (s) s.focus() } catch (e) {}
}
// theme from settings (same storage as ui-layer classic script)
function themeMode() { const m = document.documentElement.getAttribute('data-theme'); return m === 'light' || m === 'dark' ? m : 'system' }
function setThemeMode(m) {
  try {
    if (m === 'light' || m === 'dark') { document.documentElement.setAttribute('data-theme', m); lsSet('typst_theme', m) }
    else { document.documentElement.removeAttribute('data-theme'); try { localStorage.removeItem('typst_theme') } catch (e) {} }
  } catch (e) {}
  try { paintThemeBtn() } catch (e) {}
}
const PALETTES = ['paper', 'sage', 'slate', 'teal', 'ink']
function paletteMode() { const p = document.documentElement.getAttribute('data-palette'); return PALETTES.includes(p) ? p : 'default' }
function setPaletteMode(p) {
  try {
    if (PALETTES.includes(p)) { document.documentElement.setAttribute('data-palette', p); lsSet('typst_palette', p) }
    else { document.documentElement.removeAttribute('data-palette'); try { localStorage.removeItem('typst_palette') } catch (e) {} }
  } catch (e) {}
  try { paintThemeBtn() } catch (e) {}
}
let sessList = null, sessLoading = null
async function loadSess() {
  const request = sessLoading = api('GET', '/api/sessions')
  try {
    const d = await request
    if (sessLoading === request) sessList = d.sessions || []
  } catch (e) {
    if (sessLoading === request) { settingsError(e.message); sessList = [] }
  } finally {
    if (sessLoading === request) { sessLoading = null; renderLoadedSettings() }
  }
}
window.setLang = setLang
window.curLang = () => langCur
window.setThemeMode = setThemeMode
window.setPaletteMode = setPaletteMode
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', paintThemeBtn)
else paintThemeBtn()
function loadKeys() {
  if (apiKeysLoading) return; apiKeysLoading = true
  api('GET', '/api/keys').then(d => { apiKeys = d.keys || [] })
    .catch(e => { settingsError(e.message); apiKeys = [] }).finally(() => { apiKeysLoading = false; renderLoadedSettings() })
}
const shortD = s => {
  if (!s) return t('settings.never')
  try { return new Intl.DateTimeFormat(langCur, { dateStyle: 'medium' }).format(new Date(s)) }
  catch (e) { return String(s).slice(0, 10) }
}
const keyHint = k => {
  const pc = el('code', null, k.prefix ? `tpe_${k.prefix.slice(0, 8)}...` : 'tpe_...')
  return pc
}
function copyTxt(txt, inp) {
  const fb = () => {
    const f = inp || document.createElement('textarea')
    if (!inp) { f.value = txt; f.style.position = 'fixed'; f.style.opacity = '0'; document.body.appendChild(f) }
    f.select(); try { document.execCommand('copy'); toast(t('common.copied')) } catch (e) {}
    if (!inp) f.remove()
  }
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(() => toast(t('common.copied'))).catch(fb)
  else fb()
}
function showKeySecret() {
  if (!lastKeySecret) return
  const prev = document.activeElement
  const overlay = el('div', 'keySecretOverlay'); overlay.id = 'keySecret'; overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-labelledby', 'keySecretTitle')
  overlay.onclick = e => e.stopPropagation()
  const card = el('div', 'keySecretCard')
  const top = el('div', 'keySecretTop')
  const title = el('b', null, t('settings.keyCreated')); title.id = 'keySecretTitle'
  const close = icoBtn('keySecretClose', ICO_X); close.type = 'button'; close.title = t('common.close'); close.setAttribute('aria-label', t('common.close'))
  const value = el('input', 'keySecretValue'); value.readOnly = true; value.value = lastKeySecret; value.setAttribute('aria-label', t('settings.keyOnceAria'))
  const copy = el('button', 'keySecretCopy', t('common.copy')); copy.type = 'button'; copy.onclick = () => copyTxt(lastKeySecret, value)
  top.append(title, close)
  card.append(top, el('p', 'keySecretHint', t('settings.keyOnceHint')), value, copy)
  overlay.appendChild(card); document.body.appendChild(overlay); modalInert(true)
  const done = () => { lastKeySecret = ''; modalInert(false); overlay.remove(); if (prev && document.contains(prev)) prev.focus() }
  close.onclick = done
  overlay.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return }
    if (e.key !== 'Tab') return
    const focusable = [close, value, copy], i = focusable.indexOf(document.activeElement)
    if (e.shiftKey && i <= 0) { e.preventDefault(); focusable[focusable.length - 1].focus() }
    else if (!e.shiftKey && (i < 0 || i === focusable.length - 1)) { e.preventDefault(); focusable[0].focus() }
  })
  setTimeout(() => { value.focus(); value.select() }, 30)
}
function showKeyWebhook(k, anchor) {
  const existing = $('keyHookPop')
  const same = existing && existing.dataset.kid === k.id
  existing?._close?.()
  if (same) return
  const pop = el('div'); pop.id = 'keyHookPop'; pop.dataset.kid = k.id
  pop.onclick = e => e.stopPropagation()
  const inp = el('input'); inp.type = 'url'; inp.autocomplete = 'off'; inp.spellcheck = false
  inp.setAttribute('data-1p-ignore', ''); inp.setAttribute('data-lpignore', 'true')
  inp.placeholder = t(k.has_webhook ? 'settings.agentHookReplace' : 'settings.agentHook')
  inp.setAttribute('aria-label', inp.placeholder)
  const scroller = anchor.closest('.setContent')
  const startW = window.innerWidth
  const close = restore => {
    pop.remove()
    anchor.setAttribute('aria-expanded', 'false')
    document.removeEventListener('pointerdown', onOut, true)
    window.removeEventListener('resize', onResize)
    scroller?.removeEventListener('scroll', onClose)
    if (restore) anchor.focus()
  }
  const onClose = () => close()
  const onResize = () => { if (Math.abs(window.innerWidth - startW) >= 4) close() }
  pop._close = close
  const onOut = e => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close() }
  const save = el('button', 'keyHookSave', t('settings.hookSave')); save.type = 'button'; save.disabled = true
  inp.oninput = () => { save.disabled = !inp.value.trim() }
  save.onclick = () => {
    if (save.disabled || !inp.value.trim()) return
    save.disabled = true
    api('PATCH', '/api/keys/' + encodeURIComponent(k.id), { webhook: inp.value.trim() })
      .then(d => { k.has_webhook = !!d.has_webhook; k.webhook_host = d.webhook_host || ''; toast(t('settings.hookSaved')); close(); renderSettings() })
      .catch(err => { settingsError(err.message); save.disabled = !inp.value.trim() })
  }
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); save.click() } }
  if (k.has_webhook) {
    const head = el('div', 'keyHookHead')
    const tb = el('button', null, t('settings.hookTest')); tb.type = 'button'
    tb.onclick = () => {
      if (tb.disabled) return; tb.disabled = true
      api('POST', '/api/keys/' + encodeURIComponent(k.id) + '/webhook/test')
        .then(d => toast(t('settings.hookTested', { status: d.status })))
        .catch(err => settingsError(err.message))
        .finally(() => { tb.disabled = false })
    }
    const rm = el('button', 'keyHookRm', t('settings.hookRemove')); rm.type = 'button'
    rm.onclick = async () => {
      if (rm.disabled) return
      close()
      if (!await ask(t('settings.hookRemoveConfirm', { name: k.agent_name || k.name }), { noInput: true, danger: true, ok: t('settings.hookRemove') })) return
      api('PATCH', '/api/keys/' + encodeURIComponent(k.id), { webhook: '' })
        .then(() => { k.has_webhook = false; k.webhook_host = ''; toast(t('settings.hookRemoved')); renderSettings() })
        .catch(err => settingsError(err.message))
    }
    const st = el('span', 'keyHookStat', k.webhook_host || t('settings.hookActive')); st.title = st.textContent
    head.append(st, tb, rm)
    pop.append(head)
  }
  const form = el('div', 'keyHookForm'); form.append(inp, save)
  pop.append(form)
  anchor.setAttribute('aria-expanded', 'true')
  if (mobileLayout.matches) {
    const label = el('label', null, inp.placeholder)
    label.htmlFor = inp.id = 'keyHookUrl'
    inp.placeholder = 'https://'
    inp.enterKeyHint = 'done'
    form.prepend(label)
    anchor.closest('.keyRow').append(pop)
    inp.focus()
    pop.scrollIntoView({ block: 'nearest' })
    return
  }
  document.body.appendChild(pop)
  const r = anchor.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight
  const vv = window.visualViewport
  const vh = vv ? Math.min(window.innerHeight, vv.height) : window.innerHeight
  pop.style.left = Math.max(12, Math.min(r.left + r.width / 2 - pw / 2, window.innerWidth - pw - 12)) + 'px'
  pop.style.top = (r.bottom + 6 + ph <= vh - 12 ? r.bottom + 6 : Math.max(12, r.top - ph - 6)) + 'px'
  document.addEventListener('pointerdown', onOut, true)
  window.addEventListener('resize', onResize)
  scroller?.addEventListener('scroll', onClose, { passive: true })
  inp.focus()
}
function appearanceChoices(label, value, options, change) {
  const row = el('div', 'paletteRow'), current = el('span', 'paletteName'), group = el('div', 'paletteGrid')
  group.setAttribute('role', 'group'); group.setAttribute('aria-label', label)
  for (const [mode, title, icon] of options) {
    const button = el('button', 'paletteChoice')
    if (icon) {
      button.dataset.mode = mode
      const tile = el('span', 'themePreview')
      tile.innerHTML = icon
      button.append(tile)
    } else {
      button.dataset.palette = mode
      button.classList.add('palettePreview')
    }
    if (mode === value) current.textContent = title
    button.type = 'button'
    button.title = title; button.setAttribute('aria-label', title)
    button.setAttribute('aria-pressed', String(mode === value))
    button.onclick = () => {
      change(mode)
      current.textContent = title
      for (const item of group.children) item.setAttribute('aria-pressed', String(item === button))
    }
    group.append(button)
  }
  row.append(el('span', null, label), current, group)
  return row
}
function settingPicker(label, value, options, change, opts = {}) { // opts.checked: mark the current value in the menu (only where the caller wants it)
  const b = el('button', 'settingPick ghost'), labels = new Map(options)
  b.type = 'button'
  b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false')
  b.setValue = v => {
    b.value = v
    b.textContent = labels.get(v)
    b.title = b.textContent
    b.setAttribute('aria-label', `${label}: ${b.textContent}`)
  }
  b.setValue(value)
  const choose = v => {
    b.focus({ preventScroll: true })
    if (String(v) === String(b.value)) return // b.value is always a string; option values can be numbers (version intervals)
    b.setValue(v)
    change(v)
  }
  b.onclick = e => {
    e.stopPropagation()
    if (b.getAttribute('aria-expanded') === 'true') return window.closeMenu(true)
    const items = options.map(([v, text, lang, disabled]) => ({ label: text, lang, disabled: !!disabled, checked: opts.checked ? String(v) === String(b.value) : undefined, run: () => choose(v) }))
    window.showMenuAt(b, items, 'left', { name: 'settings', matchWidth: true, focusChecked: !!opts.checked })
  }
  b.onkeydown = e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); b.click() }
  }
  return b
}
const settingsMenuOpen = () => !$('menu').hidden && ($('menu').dataset.name === 'settings' || !!$('setPop').querySelector('.keyPick[aria-expanded="true"]'))
function closeSettingsMenu() {
  if (settingsMenuOpen()) window.closeMenu(false)
}
let settingsMenuWait = null
function renderLoadedSettings() { // data arrived in the background: never close the menu the user just opened
  if ($('setPop').querySelector('input[type="range"]:active')) { // nor replace the slider under the pointer: the drag would be lost
    for (const end of ['pointerup', 'pointercancel']) addEventListener(end, () => setTimeout(renderLoadedSettings), { once: true })
    return
  }
  if (!settingsMenuOpen()) return renderSettings()
  if (settingsMenuWait) return
  settingsMenuWait = new MutationObserver(() => {
    if (settingsMenuOpen()) return
    settingsMenuWait.disconnect(); settingsMenuWait = null
    renderSettings()
  })
  settingsMenuWait.observe($('menu'), { attributes: true, attributeFilter: ['hidden', 'data-name'] })
}
function settingRange(labelKey, id, min, max, def, step, get, unit, set, stops, onRelease) { // slider row: label, filled track, live value, reset
  const row = el('div', 'row settingRow settingRangeRow')
  const label = el('label', null, t(labelKey)); label.htmlFor = id
  const box = el('div', 'settingRange')
  const input = el('input', 'settingRangeInput'); input.type = 'range'; input.id = id
  input.min = min; input.max = max; input.step = step
  const val = el('span', 'val')
  const reset = icoBtn('settingReset', ICO_UNDO); reset.type = 'button'
  reset.title = t('settings.resetDefault'); reset.setAttribute('aria-label', reset.title + ': ' + label.textContent)
  const paint = (v = Math.round(+get())) => { // no re-render while dragging: the row updates itself
    const text = (stops ? stops[v] : v) + unit
    if (id === 'edSizeSet') row.style.setProperty('--ed', text)
    input.value = v; val.textContent = text
    input.setAttribute('aria-valuetext', stops ? t('settings.tabSpaces', { n: stops[v] }) : text)
    input.style.setProperty('--fill', ((v - min) / (max - min) * 100) + '%')
    reset.disabled = v === def
  }
  if (onRelease) { // the size slider scales itself: applied while dragging, it would run away from the pointer
    input.oninput = () => paint(+input.value)
    input.onchange = () => { set(+input.value); paint() }
  } else input.oninput = () => { set(+input.value); paint() }
  reset.onclick = e => { e.stopPropagation(); set(def); paint(); input.focus() }
  paint(); box.append(input, val, reset); row.append(label, box)
  return row
}
const ICO_HELP = svgI('<circle cx="8" cy="8" r="6.2"/><path d="M6.3 6.3a1.75 1.75 0 1 1 2.5 1.6c-.5.3-.8.6-.8 1.2v.3"/><path d="M8 11.3v.1"/>')
function settingHelp(id, label, href, linkText, ...texts) {
  const box = el('span', 'setHelp'), btn = icoBtn('setHelpBtn', ICO_HELP), card = el('span', 'setHelpCard'), link = el('a', null, linkText)
  btn.type = 'button'; btn.classList.add('ibtn'); btn.setAttribute('aria-label', label)
  card.id = id
  if (mobileLayout.matches) {
    btn.id = id + 'Toggle'
    btn.setAttribute('aria-controls', id)
    btn.setAttribute('aria-expanded', 'false')
    card.hidden = true
    btn.onclick = () => {
      card.hidden = !card.hidden
      btn.setAttribute('aria-expanded', String(!card.hidden))
    }
  } else {
    card.setAttribute('role', 'tooltip'); btn.setAttribute('aria-describedby', card.id)
  }
  if (href) { link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer' }
  texts.forEach(x => card.appendChild(el('span', null, x))); if (href) card.appendChild(link)
  box.append(btn, card)
  return box
}
function integrationGroup(title, help, description, body) {
  const group = el('div', 'grp'), intro = el('div', 'integrationIntro')
  const head = el('h4', 'setHead', title)
  head.append(help)
  intro.append(head, el('div', 'val', description))
  group.append(intro, body)
  return group
}
function tokenVisibility(input, eye, showLabel, hideLabel) {
  // Password managers pair type=password with nearby text fields even with autocomplete off.
  input.type = 'text'
  input.spellcheck = false
  input.autocapitalize = 'off'
  input.setAttribute('autocorrect', 'off')
  const show = on => {
    if (CSS.supports('-webkit-text-security', 'disc')) input.style.webkitTextSecurity = on ? 'none' : 'disc'
    else { input.type = on ? 'text' : 'password'; input.autocomplete = 'new-password' }
    eye.innerHTML = on ? ICO_EYE_OFF : ICO_EYE
    eye.title = t(on ? hideLabel : showLabel)
    eye.setAttribute('aria-label', eye.title)
    eye.setAttribute('aria-pressed', String(on))
  }
  eye.onclick = e => { e.stopPropagation(); show(eye.getAttribute('aria-pressed') !== 'true'); input.focus() }
  show(false)
  return show
}
function storageSize(bytes) { // whole MB below 1 GB, one decimal at most from there (binary units, like the configured limit)
  const mb = Math.round(bytes / 1048576), num = (value, digits) => new Intl.NumberFormat(langCur, { maximumFractionDigits: digits }).format(value)
  return mb < 1024 ? t('docs.sizeMb', { mb: num(mb, 0) }) : t('settings.sizeGb', { gb: num(bytes / 1073741824, 1) })
}
function renderSettings() {
  const p = $('setPop')
  if (!p || p.style.display === 'none') return // never keep hidden password inputs in the DOM
  const mkForm = cls => { const f = el('form', cls); f.autocomplete = 'off'; f.onsubmit = e => e.preventDefault(); return f }
  const allowPwFill = inp => { inp.removeAttribute('data-lpignore'); inp.removeAttribute('data-1p-ignore'); inp.removeAttribute('data-bwignore'); return inp }
  const accountForm = () => {
    const form = mkForm('accountForm')
    if (hasPassword) {
      const login = allowPwFill(el('input'))
      login.type = 'hidden'; login.name = login.autocomplete = 'username'; login.value = user
      form.appendChild(login)
    }
    return form
  }
  const fieldValues = new Map([...p.querySelectorAll('[data-setting-field]')].map(input => [input.dataset.settingField, input.value]))
  const prevContent = p.querySelector('.setContent')
  const prevRail = p.querySelector('.setRail'), prevSearch = $('setSearch')
  let railScroll = prevRail?.offsetHeight ? prevRail.scrollTop : Number(prevRail?.dataset.scroll || 0)
  const expandedHelp = [...p.querySelectorAll('.setHelpBtn[aria-expanded="true"]')].map(btn => btn.id)
  const focused = p.contains(document.activeElement) ? document.activeElement : null
  const mobile = mobileLayout.matches
  p.setAttribute('aria-modal', String(mobile))
  const prevCat = p.querySelector('.setView.active')?.dataset.category
  const keepScroll = prevContent && prevCat === settingsCategory ? prevContent.scrollTop : 0 // changes re-render: stay at the same spot
  closeSettingsMenu()
  $('keyHookPop')?._close?.()
  p.replaceChildren()
  const sec = (...kids) => { const d = el('div', 'sec'); kids.forEach(k => d.appendChild(k)); return d }
  const grp = (title, ...secs) => {
    const w = el('div', 'grp'), h = el('h4', null, title)
    if (secs[0]?.classList?.contains('setHelp')) { h.className = 'setHead'; h.appendChild(secs.shift()) }
    w.appendChild(h); secs.forEach(s => w.appendChild(s)); return w
  }
  const keepField = (input, key) => {
    input.dataset.settingField = key
    if (fieldValues.has(key)) input.value = fieldValues.get(key)
    return input
  }
  const categories = SETTINGS_CATS
  const views = Object.fromEntries(categories.map(([id]) => {
    const view = el('section', 'setView'); view.dataset.category = id
    return [id, view]
  }))
  const put = (id, node) => views[id].appendChild(node)
  const top = el('div', 'sTop')
  const close = icoBtn(null, ICO_X); close.title = t('common.close'); close.setAttribute('aria-label', close.title)
  close.onclick = e => { e.stopPropagation(); hidePops() }
  const title = el('b', 'setTitle', t('settings.title'))
  if (mobile) { title.tabIndex = -1; title.setAttribute('role', 'heading'); title.setAttribute('aria-level', '2') }
  top.append(title, close); p.appendChild(top)
  const layout = el('div', 'setLayout'), rail = el('aside', 'setRail')
  const nav = el('nav', 'setNav'); nav.setAttribute('aria-label', t('settings.sections'))
  const content = el('div', 'setContent')
  const buttons = {}
  const back = icoBtn('setBack', ICO_PREV)
  back.setAttribute('aria-label', t('common.back'))
  if (mobile) top.prepend(back)
  const showDetail = (on, focus = true) => {
    if (on && focus) railScroll = rail.scrollTop
    rail.dataset.scroll = railScroll
    p.classList.toggle('setDetail', on)
    title.textContent = on ? t(categories.find(([id]) => id === settingsCategory)[1]) : t('settings.title')
    p.setAttribute('aria-label', title.textContent)
    if (!on) rail.scrollTop = railScroll
    if (focus) (on || buttons[settingsCategory].hidden ? title : buttons[settingsCategory]).focus({ preventScroll: true })
  }
  back.onclick = e => {
    e.stopPropagation()
    closeSettingsMenu()
    const pending = window.scHasPendingState?.()
    if (pending) scResetRecordingState()
    $('keyHookPop')?._close?.()
    showDetail(false)
    if (pending) renderSettings()
  }
  categories.forEach(([id]) => {
    const b = el('button', 'setNavItem'); b.type = 'button'; b.dataset.category = id
    if (id === 'appearance' || id === 'integrations') b.classList.add('setGroupStart')
    b.onclick = e => {
      e.stopPropagation()
      closeSettingsMenu()
      activateSettingsCategory(id)
      if (mobile) { showDetail(true); content.scrollTop = 0 }
      const match = views[id].querySelector('mark.qhit')
      if (id === 'shortcuts' && match?.closest('[hidden]')) {
        const local = views[id].querySelector('[data-shortcut-search]')
        local.value = ''
        local.dispatchEvent(new Event('input'))
      }
      match?.scrollIntoView({ block: 'nearest' })
    }
    buttons[id] = b; content.appendChild(views[id])
  })
  const outBtn = el('button', 'setNavItem setOut'); outBtn.type = 'button'
  if (mobile) outBtn.classList.add('setGroupStart')
  const signOutIcon = svgI('<path d="M6.5 2.5H4A1.5 1.5 0 0 0 2.5 4v8A1.5 1.5 0 0 0 4 13.5h2.5"/><path d="M10 5.2L12.8 8 10 10.8M12.8 8H6"/>')
  outBtn.innerHTML = signOutIcon
  outBtn.appendChild(el('span', null, t('shell.signOut')))
  outBtn.onclick = e => { e.stopPropagation(); p.style.display = 'none'; document.body.classList.remove('settings-open'); $('out').click() }
  rail.append(nav, outBtn); layout.append(rail, content); p.appendChild(layout)
  put('shortcuts', typeof shortcutSettingsView === 'function' ? shortcutSettingsView() : el('div')) // feature file: never break settings if it is not loaded
  const gr = mkForm('gitForm')
  const ge = el('input'); ge.type = 'text'; ge.inputMode = 'email'; ge.name = 'git-email'; ge.maxLength = 254; ge.placeholder = t('settings.gitEmailPh')
  ge.autocapitalize = 'off'; ge.enterKeyHint = 'done'
  const geLb = el('label', null, t('settings.gitEmail'))
  const geStatus = el('span', 'gitEmailStatus')
  geStatus.id = 'gitEmailStatus'; geStatus.setAttribute('role', 'status')
  ge.setAttribute('aria-describedby', geStatus.id)
  ge.id = geLb.htmlFor = 'gitEmail'
  ge.oninput = () => {
    gitEmail.draft = ge.value; gitEmail.error = ''
    clearTimeout(gitEmail.timer)
    gitEmail.timer = setTimeout(saveGitEmail, 700)
    paintGitEmail()
  }
  ge.onblur = () => { if (gitEmail.timer) saveGitEmail() }
  ge.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); saveGitEmail() } }
  const gitTokLb = el('label', null, t('settings.gitToken'))
  const gitTokWrap = el('div', 'vsSecret'), gitTokTools = el('span', 'vsTools')
  const gt = keepField(el('input'), 'gitToken'); gt.maxLength = 500; gt.id = gitTokLb.htmlFor = 'gitToken'
  const gEye = icoBtn('vsEye', ICO_EYE), gClear = icoBtn('vsClear', ICO_X); gEye.type = gClear.type = 'button'
  gClear.title = t('history.tokenClear'); gClear.setAttribute('aria-label', gClear.title)
  const gok = el('button', 'save primary', t('common.save')); gok.type = 'button'
  gok.title = t('settings.saveToken'); gok.setAttribute('aria-label', gok.title)
  const showGitTok = tokenVisibility(gt, gEye, 'history.tokenShow', 'history.tokenHide')
  const paintGit = () => {
    const saved = gitHasToken && !gitTokenForget
    gClear.hidden = !gt.value && !saved
    gt.placeholder = saved ? t('history.setTokenKept') : t('settings.gitTokenPh')
    gt.readOnly = gClear.disabled = gitSaving
    gok.disabled = gitSaving || (!gt.value.trim() && !gitTokenForget)
  }
  gt._paint = paintGit
  gClear.onclick = e => { e.stopPropagation(); if (gitHasToken) gitTokenForget = true; gt.value = ''; showGitTok(false); paintGit(); gt.focus() }
  gt.oninput = paintGit
  gok.onclick = async () => {
    if (gok.disabled) return
    gitSaving = true; paintGit()
    try {
      const d = await api('POST', '/api/me/git-token', { git_token: gt.value.trim() })
      gitTokenRevision++
      gitHasToken = !!d.has_git_token; gitTokenForget = false
      if ($('gitToken')) $('gitToken').value = ''
      showGitTok(false); toast(t('settings.gitSaved'))
    } catch (e) { settingsError(e.message) } finally {
      gitSaving = false; $('gitToken')?._paint()
    }
  }
  gt.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); gok.click() } }
  paintGit()
  gitTokTools.append(gEye, gClear); gitTokWrap.append(gt, gitTokTools)
  gr.append(geLb, ge, geStatus, gitTokLb, gitTokWrap, gok)
  const gitHelp = settingHelp('gitHelpCard', t('settings.gitAbout'), null, null, t('settings.gitAboutText'), t('settings.gitAboutEmail'), t('settings.gitAboutToken'))
  put('integrations', integrationGroup(t('settings.gitGroup'), gitHelp, t('settings.gitDescription'), gr))
  paintGitEmail()
  put('integrations', typeof zoteroSettingsView === 'function' ? zoteroSettingsView(fieldValues.get('zoteroApiKey')) : el('div'))
  const activateSettingsCategory = id => {
    if (settingsCategory !== id) {
      content.scrollTop = 0 // a new category starts at its own top, not the previous scroll position
      const hadShortcutState = typeof window.scHasPendingState === 'function' && window.scHasPendingState() // feature file: a recording/conflict belongs to the shortcuts view
      try { scResetRecordingState() } catch (e) {} // feature file: never break the category switch
      settingsCategory = id
      if (hadShortcutState) {
        renderSettings()
        $('setPop').querySelector('.setNavItem[data-category="' + id + '"]')?.focus() // re-render replaced every nav button
        return
      }
    }
    settingsCategory = id
    categories.forEach(([key]) => {
      buttons[key].classList.toggle('active', key === id)
      if (!mobile && key === id) buttons[key].setAttribute('aria-current', 'page')
      else buttons[key].removeAttribute('aria-current')
      views[key].classList.toggle('active', key === id)
    })
  }
  activateSettingsCategory(settingsCategory)
  const fr = settingRange('settings.editorFontSize', 'edSizeSet', ED_MIN, ED_MAX, ED_DEF, ED_STEP, () => edSize, 'px', setEd)
  if (mobile) {
    const sample = el('code', 'setSample')
    sample.setAttribute('aria-hidden', 'true')
    sample.innerHTML = '<span>#set</span> <span>text</span>(size: <span>12pt</span>)'
    fr.append(sample)
  }
  const zr = settingRange('settings.previewZoom', 'pvZoomSet', PV_MIN, PV_MAX, PV_DEF, PV_SLIDER_STEP, () => pvZoom, ' %', setPv)
  const lr = el('div', 'row settingRow preferenceRow'), language = el('label', null, t('settings.language'))
  const languages = uiLanguages.map(code => [code, t('settings.langName', null, code), code])
  languages.sort((a, b) => a[1].localeCompare(b[1], 'en'))
  const ls = settingPicker(language.textContent, langCur, languages, setLang)
  language.htmlFor = ls.id = 'langSel'
  lr.append(language, ls)
  const hr = appearanceChoices(t('settings.theme'), themeMode(), [
    ['system', t('settings.themeSystem'), themeIcons.system],
    ['light', t('settings.themeLight'), themeIcons.light],
    ['dark', t('settings.themeDark'), themeIcons.dark]
  ], setThemeMode)
  const names = [t('settings.paletteDefault'), t('settings.palettePaper'), t('settings.paletteSage'), t('settings.paletteSlate'), t('settings.paletteTeal'), t('settings.paletteInk')]
  const paletteRow = appearanceChoices(t('settings.palette'), paletteMode(), ['default', ...PALETTES].map((name, i) => [name, names[i]]), setPaletteMode)
  put('appearance', grp(t('settings.preferences'), sec(lr)))
  const ur = settingRange('settings.uiSize', 'uiSizeSet', UI_MIN, UI_MAX, UI_DEF, UI_STEP, () => uiScale, ' %', setUi, null, true)
  put('appearance', grp(t('menu.appearance'), sec(hr, paletteRow, ur)))
  const tr = settingRange('settings.tabWidth', 'tabWidthSet', 0, TAB_WIDTHS.length - 1, 0, 1, () => TAB_WIDTHS.indexOf(tabW), '', index => {
    tabW = TAB_WIDTHS[index]; lsSet('typst_tab', tabW)
    cm.dispatch({ effects: tabComp.reconfigure([EditorState.tabSize.of(tabW), indentUnit.of(' '.repeat(tabW))]) })
  }, TAB_WIDTHS)
  tr.title = t('settings.tabWidthHint')
  const wr = el('div', 'row settingRow')
  const wl = el('label', null, t('settings.lineWrap')); wl.setAttribute('for', 'wrapSet'); wl.title = t('settings.lineWrapHint')
  const wc = el('input', 'settingSwitch'); wc.type = 'checkbox'; wc.id = 'wrapSet'; wc.setAttribute('role', 'switch'); wc.checked = wrapOn
  wc.setAttribute('aria-label', t('settings.lineWrap')); wc.title = t('settings.lineWrapHint')
  wc.onchange = () => setWrap(wc.checked)
  wr.append(wl, wc)
  const edSec = sec(wr, ...formatSettingsSec().children, ...spellSettingsSec().children, fr, tr)
  put('editor', grp(t('settings.editorGroup'), edSec))
  put('editor', grp(t('shortcuts.catPreview'), sec(zr)))
  const pushHelp = settingHelp('pushHelpCard', t('push.about'), null, null, t('push.unsupported'))
  put('notifications', grp(t('inbox.watchMenu'), pushHelp, pushSettings()))
  const avatarActions = el('div', 'row avatarRow')
  const avatar = el('span', 'accountAvatar')
  avatar.setAttribute('role', 'img'); avatar.setAttribute('aria-label', t('settings.avatarAlt'))
  paintAvatar(avatar, user, colOf(user))
  const pick = el('button', null, t('settings.changeAvatar')); pick.onclick = e => {
    e.stopPropagation()
    const pop = $('setPop')
    $('avPick').click()
    window.addEventListener('focus', () => setTimeout(() => {
      if (pop.style.display === 'none') pop.style.display = ''
    }, 120), { once: true })
  }
  const rm = icoBtn('settingReset', ICO_UNDO); rm.type = 'button'
  rm.title = t('settings.resetAvatar'); rm.setAttribute('aria-label', rm.title)
  rm.disabled = !avatarV
  rm.onclick = () => api('DELETE', '/api/me/avatar')
    .then(() => { avatarV = 0; paintMe(); renderPeers(); renderSettings() })
    .catch(e => settingsError(e.message))
  avatarActions.append(avatar, pick, rm); put('account', grp(t('settings.changeAvatar'), sec(avatarActions)))
  const storage = el('div', 'storageUsage')
  put('storage', grp(t('settings.storageTitle'), sec(storage)))
  const emailRevision = gitEmail.revision, tokenRevision = gitTokenRevision
  api('GET', '/api/me').then(d => {
    if (!storage.isConnected) return
    if (emailRevision === gitEmail.revision) gitEmail.saved = d.git_email || ''
    if (tokenRevision === gitTokenRevision) gitHasToken = !!d.has_git_token
    paintGitEmail(); paintGit()
    if (!d.storage) return
    const used = Math.max(0, Number(d.storage.used) || 0), limit = Math.max(0, Number(d.storage.limit) || 0)
    const ratio = limit ? Math.min(100, used / limit * 100) : 0
    const summary = el('div', 'storageSummary')
    summary.append(el('span', 'storageLabel', t('settings.storageUsage', { used: storageSize(used), limit: storageSize(limit) })))
    const meter = el('div', 'storageMeter')
    meter.setAttribute('role', 'progressbar'); meter.setAttribute('aria-label', t('settings.storageTitle'))
    meter.setAttribute('aria-valuemin', '0'); meter.setAttribute('aria-valuemax', '100'); meter.setAttribute('aria-valuenow', String(Math.round(ratio)))
    const fill = el('span', 'storageMeterFill'); fill.style.width = ratio + '%'
    if (used > limit) fill.classList.add('over')
    meter.appendChild(fill); storage.replaceChildren(summary, meter)
    if (d.storage.migration_allowance) storage.appendChild(el('div', 'storageMeta', t('settings.storageAllowance', { amount: storageSize(d.storage.migration_allowance) })))
  }).catch(e => { if (storage.isConnected) settingsError(e.message) })
  const nr = accountForm()
  const nn = keepField(el('input'), 'newName'); nn.name = 'profile-label'; nn.autocomplete = 'off'; nn.readOnly = true; nn.onfocus = () => { nn.readOnly = false }; nn.placeholder = t('settings.namePlaceholder'); nn.setAttribute('aria-label', t('settings.newName'))
  nn.onpointerdown = nn.onfocus
  const npw = allowPwFill(keepField(el('input'), 'nameCurrentPassword')); npw.type = 'password'; npw.name = 'current-password-name-change'; npw.autocomplete = 'current-password'; npw.placeholder = t('settings.currentPasswordPlaceholder'); npw.setAttribute('aria-label', t('settings.confirmWithPassword'))
  const nameField = el('label', 'accountField'); nameField.append(el('span', null, t('settings.newName')), nn)
  const namePasswordField = el('label', 'accountField'); namePasswordField.append(el('span', null, t('settings.confirmWithPassword')), npw)
  const nok = el('button', null, t('settings.changeName')); nok.type = 'button'
  nok.onclick = () => { if (nok.disabled) return; if (!nn.value.trim() || (hasPassword && !npw.value)) { settingsError(t(hasPassword ? 'settings.needNamePw' : 'settings.needName')); return } nok.disabled = true; api('POST', '/api/me/name',
    { name: nn.value.trim(), password: hasPassword ? npw.value : '' })
    .then(d => { const spelling = spellStored(); nn.value = ''; npw.value = ''; user = d.user; loadSpell(spelling); paintMe(); sidebar(); renderSettings() })
    .catch(e => settingsError(e.message)).finally(() => nok.disabled = false) }
  if (hasPassword) nr.append(nameField, namePasswordField, nok); else nr.append(nameField, nok)
  put('account', grp(t('settings.nameGroup'), sec(nr)))
  if (hasPassword) {
    const pr = accountForm()
    const po = allowPwFill(keepField(el('input'), 'passwordCurrentPassword')); po.type = 'password'; po.name = 'current-password-change'; po.autocomplete = 'current-password'; po.placeholder = t('settings.currentPasswordPlaceholder'); po.setAttribute('aria-label', t('settings.confirmCurrentPassword'))
    const pn = keepField(el('input'), 'newPassword'); pn.type = 'password'; pn.name = 'account-next-secret'; pn.autocomplete = 'new-password'; pn.readOnly = true; pn.onfocus = () => { pn.readOnly = false }; pn.placeholder = t('settings.newPw'); pn.setAttribute('aria-label', t('settings.newPw'))
    pn.onpointerdown = pn.onfocus
    const oldPasswordField = el('label', 'accountField'); oldPasswordField.append(el('span', null, t('settings.confirmCurrentPassword')), po)
    const newPasswordField = el('label', 'accountField'); newPasswordField.append(el('span', null, t('settings.newPw')), pn)
    const pok = el('button', null, t('settings.changePassword')); pok.type = 'button'
    pok.onclick = () => { if (pok.disabled) return; if (!po.value || !pn.value) { settingsError(t('settings.needOldNew')); return } pok.disabled = true; api('POST', '/api/me/password', { old: po.value, new: pn.value })
      .then(() => {
        for (const field of [pn, po]) {
          const current = p.querySelector(`[data-setting-field="${field.dataset.settingField}"]`)
          if (current?.value === field.value) current.value = ''
        }
        toast(t('settings.pwChanged'))
        sessList = null; loadSess() // password changes rotate the current session and revoke the others
      })
      .catch(e => settingsError(e.message)).finally(() => pok.disabled = false) }
    pr.append(newPasswordField, oldPasswordField, pok); put('account', grp(t('settings.pwGroup'), sec(pr)))
  }
  const bk = el('div', 'row')
  const bb = el('button', 'btnSecondary', t('settings.backupBtn'))
  bb.title = t('settings.backupTitle')
  bb.onclick = () => { const a = document.createElement('a'); a.href = '/api/export.zip'; a.click() }
  bk.appendChild(bb); put('storage', grp(t('settings.backup'), sec(bk)))
  const agCp = el('button', 'agentCopyBtn'); agCp.type = 'button'; agCp.append(el('span', null, t('common.copy')))
  agCp.title = t('settings.agentCopy'); agCp.setAttribute('aria-label', t('settings.agentCopy'))
  agCp.onclick = () => copyTxt(AGENT_PROMPT)
  const agHelp = settingHelp('agentHelpCard', t('settings.agentAbout'), null, null, t('settings.agentAboutText'))
  const agHint = el('span', 'agentHint', t('settings.agentHint'))
  if (!mobile) agHint.append(agHelp)
  const agRow = el('div', 'row agentRow'); agRow.append(agHint, agCp)
  const agentSection = sec(agRow)
  put('api', mobile ? grp(t('settings.agent'), agHelp, agentSection) : grp(t('settings.agent'), agentSection))
  const keySecs = []
  const ksec = (...kids) => sec(...kids)
  const kn = keepField(el('input'), 'keyName'); kn.placeholder = t('settings.keyName'); kn.maxLength = 40; kn.setAttribute('aria-label', t('settings.keyName'))
  kn.autocapitalize = 'off'; kn.enterKeyHint = 'done'
  const roleOpts = [['reader', t('settings.keyRead')], ['reviewer', t('settings.keyCanReview')], ['editor', t('settings.keyCanEdit')], ['manager', t('settings.keyManage')]]
  const rights = role => ({ role, mode: ['reader', 'reviewer'].includes(role) ? 'propose' : 'direct' })
  const pickPill = (key, val, label, labels, items) => {
    const b = el('button', 'keyPick'); b.type = 'button'; b.value = val; keepField(b, key)
    b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); b.dataset.sideMenu = ''
    const set = v => {
      b.value = v; b.textContent = labels[v]; b.setAttribute('aria-label', `${label}: ${labels[v]}`)
    }
    b.sideMenuItems = () => items(b.value, set)
    set(b.value in labels ? b.value : val)
    return b
  }
  const flat = (key, val, label, opts) => pickPill(key, val, label, Object.fromEntries(opts), (cur, set) => opts.map(([v, l]) => ({ label: l, checked: v === cur, run: () => set(v) })))
  const rs = flat('keyRole', 'reviewer', t('common.roleAria'), roleOpts)
  const es = flat('keyExpiry', '', t('settings.expiry'), [['', t('settings.keyExpNever')], ...[30, 90, 365].map(n => [String(n), t('settings.keyExpIn', { n })])])
  const scopes = projects.map(p => { // value is the MCP path, Title@owner for shared projects
    const path = '/' + (p.owner === user ? p.title : `${p.title}@${p.owner}`), label = p.owner === user ? p.title : `${p.title} (${p.owner})`
    return { path, label, folders: projectTree(p, { documents: p.documents || [], files: p.files || [] }).all }
  })
  const scopeLabels = { '': t('settings.keyScopeAny') }
  for (const s of scopes) {
    scopeLabels[s.path] = t('settings.keyScopeOnly', { path: s.label })
    for (const f of s.folders) scopeLabels[`${s.path}/${f}/`] = t('settings.keyScopeOnly', { path: [s.label, ...f.split('/')].join(' / ') })
  }
  const sc = pickPill('keyScope', '', t('settings.keyScope'), scopeLabels, (cur, set) => [ // projects on top, their folders in a submenu: stays short with many projects
    { label: t('settings.keyScopeAny'), checked: !cur, run: () => set('') },
    ...(scopes.length ? [{ sep: true }] : []),
    ...scopes.map(s => !s.folders.length ? { label: s.label, checked: cur === s.path, run: () => set(s.path) } : {
      label: s.label, checked: cur === s.path || cur.startsWith(s.path + '/'),
      submenu: () => [{ label: t('settings.keyScopeWhole'), checked: cur === s.path, run: () => set(s.path) }, { sep: true },
        ...s.folders.map(f => ({ label: f.split('/').join(' / '), checked: cur === `${s.path}/${f}/`, run: () => set(`${s.path}/${f}/`) }))], // trailing /: the folder, not a same-named document
    }),
  ])
  sc.onpointerenter = () => { sc.title = sc.scrollWidth > sc.clientWidth ? sc.textContent : '' }
  kn.classList.add('keyGrow'); sc.classList.add('keyShrink')
  const cb = el('button', 'keyCreateBtn', t('settings.keyCreate')); cb.type = 'button'; cb.title = t('settings.keyCreateFull'); cb.setAttribute('aria-label', cb.title)
  cb.onclick = e => {
    e.stopPropagation() // sync renderSettings below detaches e.target: without this the document outside-click closer hides setPop
    if (cb.disabled) return
    if (!kn.value.trim()) { settingsError(t('settings.needKeyName')); return }
    cb.disabled = true
    api('POST', '/api/keys', { name: kn.value.trim(), agent_name: kn.value.trim(), ...rights(rs.value), expires_in_days: es.value ? +es.value : null, scope: sc.value })
      .then(d => { // no refetch: one POST per create, list updates locally (was POST+GET, 2 keys-bucket hits)
        lastKeySecret = d.key
        kn.value = ''; rs.value = 'reviewer'; es.value = ''; sc.value = ''
        apiKeys = [...(apiKeys || []), { id: d.id, name: d.name, agent_name: d.agent_name, has_webhook: !!d.has_webhook, prefix: d.prefix, role: d.role, mode: d.mode, expires_at: d.expires_at || '', last_used: '', created_at: '', scope: d.scope || '' }]
      })
      .catch(e => settingsError(e.message)).finally(() => { renderSettings(); showKeySecret() })
  }
  kn.onkeydown = e => {
    if (e.key !== 'Enter' || e.isComposing) return
    e.preventDefault()
    if (mobile) kn.blur()
    else cb.click()
  }
  const cr = el('div', 'keyCreateRow')
  const line = el('div', mobile ? 'keyFields' : 'keyLine')
  if (mobile) {
    kn.placeholder = ''
    for (const [field, text] of [[kn, t('settings.keyName')], [sc, t('settings.keyScope')], [rs, t('common.roleAria')], [es, t('settings.expiry')]]) {
      const label = el('label', null, text)
      label.htmlFor = field.id = 'set-' + field.dataset.settingField
      line.append(label, field)
    }
  } else {
    const fields = { name: kn, role: rs, scope: sc, expiry: es }
    t('settings.keyLine1').split(/\{(\w+)\}/).forEach((part, i) => { if (i % 2) line.append(fields[part]); else if (part.trim()) line.append(el('span', null, part.trim())) })
  }
  cr.append(line, cb)
  const createSec = ksec(cr); createSec.classList.add('keyCreateSec'); keySecs.push(createSec)
  if (apiKeys === null) {
    keySecs.push(ksec(el('div', null, apiKeysLoading ? t('settings.loading') : '')))
    if (!apiKeysLoading) loadKeys()
  } else if (!apiKeys.length) keySecs.push(ksec(el('div', null, t('settings.noKeys'))))
  else {
    const rows = apiKeys.map(k => {
      const r = el('div', 'keyRow')
      const left = el('div', 'keyMain')
      const nm = el('span', 'keyName', k.agent_name || k.name); nm.title = k.name
      const pc = keyHint(k); pc.title = k.prefix ? `tpe_${k.prefix}…` : ''
      const sp = el('span', null, '· ' + (k.scope ? k.scope.replace(/^\/|\/$/g, '').split('/').join(' / ') : t('settings.keyScopeAll'))); sp.title = t('settings.keyScopeHint')
      const meta = el('span', 'val keyMeta'); meta.append(pc, sp) // no expiry is the default: only a real date earns space
      if (k.expires_at) meta.append(el('span', null, '· ' + t('settings.expires', { date: shortD(k.expires_at) })))
      left.append(nm, meta)
      const legacy = k.role === 'editor' && k.mode !== 'direct'
      const opts = legacy ? [...roleOpts, ['legacy', t(k.mode === 'auto' ? 'settings.keyApplyAuto' : 'settings.keyApplyPropose')]] : roleOpts
      const rsel = settingPicker(t('settings.roleForKey', { name: k.name }), legacy ? 'legacy' : k.role, opts, role => {
        rsel.disabled = true
        api('PATCH', '/api/keys/' + encodeURIComponent(k.id), rights(role))
          .then(d => { Object.assign(k, d); toast(t('settings.roleChanged')); renderSettings() })
          .catch(e => { rsel.setValue(legacy ? 'legacy' : k.role); settingsError(e.message) })
          .finally(() => { rsel.disabled = false })
      })
      rsel.classList.add('keyRoleSel')
      const ht = icoBtn('keyHookBtn', ICO_LINK); ht.classList.add('keyIconBtn'); if (k.has_webhook) ht.classList.add('active')
      ht.type = 'button'; ht.disabled = !k.agent_name
      ht.setAttribute('aria-expanded', 'false')
      ht.title = k.webhook_host ? `${t('settings.hookBtn')}: ${k.webhook_host}` : t('settings.hookBtn')
      ht.setAttribute('aria-label', t(k.has_webhook ? 'settings.hookActive' : 'settings.hookBtn'))
      ht.onclick = e => { e.stopPropagation(); if (!ht.disabled) showKeyWebhook(k, ht) }
      const rb = icoBtn('keyRevokeBtn', ICO_TRASH); rb.classList.add('keyIconBtn')
      rb.type = 'button'; rb.title = t('settings.revokeKey'); rb.setAttribute('aria-label', t('settings.revokeKey'))
      rb.onclick = async e => {
        e.stopPropagation()
        if (rb.disabled) return
        if (!await ask(t('settings.revokeKeyConfirm', { name: k.agent_name || k.name }), { noInput: true, danger: true, ok: t('settings.revokeKey') })) return
        rb.disabled = true
        api('DELETE', '/api/keys/' + encodeURIComponent(k.id))
          .then(() => { apiKeys = (apiKeys || []).filter(x => x.id !== k.id)
            if (lastKeySecret) lastKeySecret = '' }) // revoked secret is dead: forget it
          .catch(err => settingsError(err.message)).finally(() => renderSettings())
      }
      r.append(left, rsel, ht, rb)
      return r
    })
    keySecs.push(ksec(...rows))
  }
  const keyHelp = settingHelp('keyHelpCard', t('settings.keysAbout'), 'https://github.com/fl-grtg/typst-editor/blob/main/docs/usage/agents-and-mcp.md', t('settings.keysDocsLink'), t('settings.keysAboutText'), t('settings.keysAboutRole'), t('settings.keysAboutMode'))
  put('api', grp(t('settings.keys'), keyHelp, ...keySecs)) // keep key creation and the key list together
  const sSecs = []
  if (sessList === null) {
    sSecs.push(sec(el('div', null, sessLoading ? t('settings.loading') : '')))
    if (!sessLoading) loadSess()
  } else if (!sessList.length) sSecs.push(sec(el('div', null, t('settings.noSessions'))))
  else {
    const srows = sessList.map(s => {
      const r = el('div', 'sessRow'), left = el('div', 'sessLeft'), heading = el('div', 'sessHeading')
      const hash = s.id.slice(0, 8)
      const nm = el('span', 'sessName')
      const edit = icoBtn('sessRename', ICO_EDIT)
      edit.prepend(nm)
      edit.type = 'button'; edit.title = t('settings.renameDevice')
      const rb = icoBtn('sessOut', signOutIcon)
      rb.classList.add('btnSecondary')
      rb.append(t('settings.endSession'))
      rb.type = 'button'
      const paintName = () => {
        nm.textContent = nm.title = s.name || hash
        edit.setAttribute('aria-label', `${edit.title}: ${nm.textContent}`)
        rb.setAttribute('aria-label', `${rb.textContent}: ${nm.textContent}`)
      }
      paintName()
      heading.append(edit)
      const field = 'deviceName-' + s.id
      const startRename = e => {
        e?.stopPropagation() // replacing the clicked button would look like an outside click
        const form = mkForm('sessEdit'), input = keepField(el('input'), field)
        input.setAttribute('aria-label', edit.title)
        input.placeholder = hash; input.maxLength = 64; input.enterKeyHint = 'done'
        if (!fieldValues.has(field)) input.value = s.retryName ?? s.name
        delete s.retryName
        const save = icoBtn('ghost', ICO_CHECK), cancel = icoBtn('ghost', ICO_X)
        save.type = 'submit'; save.title = t('common.save'); save.setAttribute('aria-label', save.title)
        cancel.type = 'button'; cancel.title = t('common.cancel'); cancel.setAttribute('aria-label', cancel.title)
        const ownsFocus = () => document.activeElement === document.body || form.contains(document.activeElement)
        const finish = () => {
          const focus = ownsFocus()
          form.replaceWith(edit)
          fieldValues.delete(field)
          if (focus) edit.focus({ preventScroll: true })
        }
        cancel.onclick = e => { e.stopPropagation(); finish() }
        form.onkeydown = e => {
          if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); cancel.click() }
        }
        form.onsubmit = async e => {
          e.preventDefault()
          if (save.disabled) return
          const name = input.value.trim()
          if (name === s.name) return finish()
          s.saving = save.disabled = cancel.disabled = input.disabled = true
          try {
            const saved = await api('PATCH', '/api/sessions/' + encodeURIComponent(s.id), { name })
            s.name = saved.name; s.saving = false
            if (r.isConnected) { paintName(); finish() }
            else if (sessList?.includes(s)) renderSettings()
          } catch (err) {
            settingsError(err.message)
            s.saving = save.disabled = cancel.disabled = input.disabled = false
            if (r.isConnected) {
              if (ownsFocus()) input.focus({ preventScroll: true })
            } else if (sessList?.includes(s)) {
              s.retryName = input.value
              renderSettings()
            }
          }
        }
        form.append(input, save, cancel)
        edit.replaceWith(form)
        if (e) { input.focus(); input.select() }
      }
      edit.onclick = startRename
      if (s.saving) edit.disabled = rb.disabled = true
      else if (fieldValues.has(field) || s.retryName != null) startRename()
      const os = s.os || t('settings.osUnknown')
      const ex = el('span', 'val')
      if (s.current) ex.append(el('span', 'sessCurrent', t('settings.thisDevice')), ' · ')
      const id = el('code', null, hash); id.title = s.id
      ex.append(os, ' · ', id, ' · ', t('settings.expires', { date: shortD(s.expires) }))
      ex.title = s.expires || t('settings.never')
      left.append(heading, ex)
      rb.onclick = () => {
        if (s.current) { $('out').click(); return }
        if (rb.disabled) return; rb.disabled = true
        api('DELETE', '/api/sessions/' + encodeURIComponent(s.id))
          .then(() => { sessList = (sessList || []).filter(x => x.id !== s.id) })
          .catch(e => settingsError(e.message)).finally(() => renderSettings())
      }
      r.append(left, rb)
      return r
    })
    sSecs.push(sec(...srows))
  }
  put('sessions', grp(t('settings.sessions'), ...sSecs))
  const dr = accountForm(); dr.classList.add('accountDeleteForm')
  const dpw = allowPwFill(keepField(el('input'), 'deleteCurrentPassword')); dpw.type = 'password'; dpw.name = 'current-password-delete-account'; dpw.autocomplete = 'current-password'; dpw.placeholder = t('settings.currentPasswordPlaceholder'); dpw.setAttribute('aria-label', t('settings.confirmWithPassword'))
  const deletePasswordField = el('label', 'accountField'); deletePasswordField.append(el('span', null, t('settings.confirmWithPassword')), dpw)
  const db = el('button', 'btnDanger', t('settings.deleteAccount')); db.type = 'button'
  db.onclick = async () => {
    if (db.disabled) return
    if (hasPassword && !dpw.value) { settingsError(t('settings.needPwDel')); return }
    if (!await ask(t('settings.delAccount'), { noInput: true, ok: t('common.delete'), danger: true })) return
    if (!await ask(t('settings.delSure'), { ph: 'DELETE' }).then(v => v === 'DELETE')) return
    db.disabled = true
    api('POST', '/api/me/delete', { password: hasPassword ? dpw.value : '', confirm: 'DELETE' })
      .then(() => { location.reload() })
      .catch(e => settingsError(e.message)).finally(() => db.disabled = false)
  }
  if (hasPassword) dr.append(deletePasswordField, db); else dr.append(db)
  put('account', grp(t('settings.deleteAccount'), sec(dr)))
  const searchField = settingsOverview(rail, buttons, views, prevSearch?.value || '')
  if (mobile) rail.prepend(searchField)
  else close.before(searchField)
  if (mobile) {
    // Keep expanded explanations in the flow, outside the heading and its hover target.
    for (const card of p.querySelectorAll('.setHead .setHelpCard')) card.closest('.setHead').after(card)
    for (const id of expandedHelp) $(id)?.click()
    const detail = p.classList.contains('setDetail')
    showDetail(detail, false)
  } else p.setAttribute('aria-label', t('settings.title'))
  // Background loads can rebuild the form mid-keystroke, including during a rename.
  if (focused || (mobile && !prevContent)) {
    const field = focused?.dataset.settingField
    const restore = field ? p.querySelector(`[data-setting-field="${field}"]`) : focused?.id && $(focused.id)
    const category = !p.classList.contains('setDetail') && buttons[focused?.dataset.category]
    const target = restore?.offsetWidth ? restore : category || (mobile && title)
    if (target) {
      target.focus({ preventScroll: true })
      if (target === restore && focused.selectionStart != null && target.value === focused.value) {
        target.setSelectionRange(focused.selectionStart, focused.selectionEnd, focused.selectionDirection)
      }
    }
  }
  content.scrollTop = keepScroll
}
mobileLayout.addEventListener('change', () => {
  if ($('setPop').style.display === 'none') return
  $('app').inert = mobileLayout.matches
  $('setPop').classList.toggle('setDetail', mobileLayout.matches)
  renderSettings()
})
window.openSettingsCategory = id => {
  if (!SETTINGS_CATS.some(([cat]) => cat === id)) return
  settingsCategory = id
  // Deferred: the opening click may still bubble to the outside-click closer, which would hide the fresh popover.
  setTimeout(() => {
    if ($('setPop').style.display === 'none') showPop('setPop')
    if ($('setSearch')) $('setSearch').value = ''
    $('setPop').classList.toggle('setDetail', mobileLayout.matches)
    renderSettings()
    $('setPop').querySelector(mobileLayout.matches ? '.setTitle' : '.setNavItem.active')?.focus()
  }, 0)
}
new MutationObserver(() => {
  const open = $('setPop').style.display !== 'none'
  document.body.classList.toggle('settings-open', open)
  $('app').inert = open && mobileLayout.matches
  if (!open) {
    $('keyHookPop')?._close?.()
    $('userMain').setAttribute('aria-expanded', 'false')
    window.closeMenu?.(false)
    try { scResetRecordingState() } catch (e) {}
    try { scQuery = ''; scQueryIsCombo = false } catch (e) {} // next open starts with the full shortcut list
    $('setPop').replaceChildren() // drop closed password/secret fields from the DOM so browsers never pair them with later inputs
    if (mobileLayout.matches && document.activeElement === document.body) {
      const trigger = $('userMain').offsetWidth ? $('userMain') : $('menuMore')
      trigger.focus({ preventScroll: true })
    }
    gitTokenForget = false
    if (gitEmail.timer) saveGitEmail()
    gitEmail.draft = null; gitEmail.error = ''
  }
}).observe($('setPop'), { attributes: true, attributeFilter: ['style'] })
$('avPick').onclick = e => e.stopPropagation()
$('avPick').onchange = () => { // square, AV_SIZE, center
  const f = $('avPick').files[0]; $('avPick').value = ''
  if (!f) return
  const im = new Image()
  im.onload = () => {
    const c = document.createElement('canvas'); c.width = c.height = AV_SIZE
    const s = Math.min(im.width, im.height)
    c.getContext('2d').drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, 0, 0, AV_SIZE, AV_SIZE)
    api('POST', '/api/me/avatar', { img: c.toDataURL('image/png') })
      .then(() => { avatarV = Date.now(); paintMe(); renderPeers(); renderSettings() })
      .catch(e => settingsError(e.message))
    URL.revokeObjectURL(im.src)
  }
  im.onerror = () => URL.revokeObjectURL(im.src)
  im.src = URL.createObjectURL(f)
}
// drag pane border (browser remembers pos)
function updSplitAria() {
  try {
    const { min, max } = splitLimits()
    $('split').setAttribute('aria-valuemin', Math.round(min))
    $('split').setAttribute('aria-valuemax', Math.round(max))
    $('split').setAttribute('aria-valuenow', Math.round(parseFloat($('leftCol').style.width) || 50))
  } catch (e) {}
}
function verticalLimits() {
  const space = $('mid').clientHeight - $('vsplit').offsetHeight
  const min = Math.min(Math.floor(space / 2), uiPx(100) + $('tabs').offsetHeight + $('toolBarWrap').offsetHeight)
  return { min, max: Math.max(min, space - uiPx(120)) }
}
function updVsplitAria() {
  const split = $('vsplit')
  if (!split.offsetHeight) return
  const { min, max } = verticalLimits()
  split.setAttribute('aria-valuemin', min)
  split.setAttribute('aria-valuemax', max)
  split.setAttribute('aria-valuenow', $('leftCol').offsetHeight)
}
function resizeVertical(height) {
  const { min, max } = verticalLimits()
  $('leftCol').style.flex = 'none'
  $('leftCol').style.height = Math.max(min, Math.min(max, height)) + 'px'
  updVsplitAria()
}
try { const w = +localStorage.getItem('typst_split'); if (w >= SPLIT_MIN && w <= SPLIT_MAX) $('leftCol').style.width = clampSplit(w) + '%' } catch (e) {}
function closeSplitOverlays() { // close menus/error tooltips while dragging; #pop stays hidden via CSS so drafts survive
  hidePops()
  if (typeof errTipHide === 'function') errTipHide()
  if (typeof closeCompletion === 'function' && typeof cm !== 'undefined') closeCompletion(cm)
}
function bindDrag(el, onMove, onEnd) {
  el.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return
    e.preventDefault()
    closeSplitOverlays()
    try { el.setPointerCapture(e.pointerId) } catch (err) {}
    const state = onMove(e, true)
    if (state === false) return
    let ended = false
    const mv = ev => { if (ev.pointerId === e.pointerId) onMove(ev, false, state) }
    const up = ev => {
      if (ended || (ev && ev.pointerId != null && ev.pointerId !== e.pointerId)) return
      ended = true
      removeEventListener('pointermove', mv)
      removeEventListener('pointerup', up)
      removeEventListener('pointercancel', up)
      el.removeEventListener('lostpointercapture', up)
      onEnd(state)
    }
    addEventListener('pointermove', mv)
    addEventListener('pointerup', up)
    addEventListener('pointercancel', up)
    el.addEventListener('lostpointercapture', up)
  })
}
bindDrag($('split'), (ev, start, st) => {
  if (start) {
    const { min, max } = splitLimits() // measured once per drag
    $('leftCol').dataset.snap = t('shell.vRead'); $('rightCol').dataset.snap = t('shell.vEdit') // labels of the dimmed pane
    $('split').classList.add('drag')
    return {
      r0: $('mid').getBoundingClientRect(), x0: ev.clientX, w0: $('leftCol').getBoundingClientRect().width,
      min, max, lo: min * (1 - SPLIT_SNAP), hi: max + (100 - max) * SPLIT_SNAP, snap: ''
    }
  }
  const w = (st.w0 + ev.clientX - st.x0) / st.r0.width * 100, cw = Math.max(st.min, Math.min(st.max, w))
  const over = w > st.max ? (w - st.max) / (st.hi - st.max) : w < st.min ? (w - st.min) / (st.min - st.lo) : 0 // pull past a limit, ±1 = snap
  st.snap = over >= 1 ? 'code' : over <= -1 ? 'preview' : '' // release switches to that single view
  const m = $('mid')
  m.classList.toggle('snap-code', over > 0); m.classList.toggle('snap-preview', over < 0); m.classList.toggle('snap-armed', !!st.snap)
  m.style.setProperty('--snap', Math.min(1, Math.abs(over)))
  $('leftCol').style.width = cw + '%'
  updSplitAria()
}, st => {
  $('split').classList.remove('drag')
  const m = $('mid')
  if (st.snap) {
    m.classList.remove('snap-code', 'snap-preview', 'snap-armed')
    m.style.removeProperty('--snap')
    return setView(st.snap === 'code' ? 'editor' : 'read')
  }
  m.style.setProperty('--snap', 0) // hint fades out, then goes
  setTimeout(() => { if (!$('split').classList.contains('drag')) m.classList.remove('snap-code', 'snap-preview') }, 150)
  lsSet('typst_split', parseFloat($('leftCol').style.width))
  movePop()
})
function setSide(main, ws = true, sub = '') { // main: all projects; sub: rail panel; otherwise open project (ws) or rail only
  if (typeof closePickPop === 'function') closePickPop()
  const mobile = mobileLayout.matches
  if (mobile && (sub || (!main && ws))) { $('side').dataset.mtab = sub || 'ws'; main = true; sub = '' }
  const b = document.body.classList
  b.toggle('noside', !main); b.toggle('wsoff', !ws || !!sub)
  b.toggle('reviewon', !main && sub === 'review'); b.toggle('srcon', !main && sub === 'sources')
  b.toggle('modon', !main && sub === 'modules'); b.toggle('trashon', !main && sub === 'trash')
  if (!main && ws && !sub && docProject) wsAt = docProject + '/' + docId + '/' + activeFile // explicit project panel open overrides keep-closed heuristic
  updScrim(); paintOwn(); paintShared(lastShared); announceSearch() // syncWs sets aria-pressed/expanded on navToggle
  if (main && mobile) {
    const f = $('side').querySelector('.sbRail [aria-pressed="true"]') // the tab, not a search field: no keyboard popping up
    f?.focus({ preventScroll: true })
  }
}
window.setSide = setSide
$('navToggle').onclick = () => {
  const b = document.body.classList, shown = !b.contains('noside') || b.contains('wson') || b.contains('reviewon') || b.contains('srcon') || b.contains('modon') || b.contains('trashon')
  if (shown) setSide(false, false) // hide whatever panel is there (rail only)
  else if (mobileLayout.matches) setSide(true)
  else if (lastSideView === 'modules' || lastSideView === 'trash' || ((lastSideView === 'review' || lastSideView === 'sources') && b.contains('ws') && !$('reviewSide').hidden)) setSide(false, false, lastSideView)
  else setSide(!(b.contains('ws') && lastSideView !== 'all')) // reopen the last panel (project panel if in a project)
}
function updScrim() {
  const open = mobileLayout.matches && !document.body.classList.contains('noside')
  $('scrim').style.display = open ? '' : 'none'
  document.querySelector('main').inert = open
}
$('drawerClose').onclick = $('scrim').onclick = () => { autoCloseDrawer(); $('navToggle').focus() }
function autoCloseDrawer() {
  if (!mobileLayout.matches) return
  document.body.classList.add('noside')
  document.body.classList.remove('wson')
  updScrim()
  $('navToggle').setAttribute('aria-pressed', 'false')
  $('navToggle').setAttribute('aria-expanded', 'false')
}
function revealDrawerFile() {
  if (!mobileLayout.matches) return
  autoCloseDrawer()
  if (document.body.classList.contains('read')) setView('editor')
}
const sideW = () => parseFloat(getComputedStyle($('app')).getPropertyValue('--sideW')) * 16 || 300 // the variable is in rem: this width scales too
function setSideW(w) { // rail + slot: all projects and the project panel share the width
  w = Math.max(SIDE_MIN, Math.min(SIDE_MAX, w))
  $('app').style.setProperty('--sideW', w / 16 + 'rem')
  $('sideSplit').setAttribute('aria-valuenow', Math.round(w))
}
try { const sw = +localStorage.getItem('typst_side'); if (sw >= SIDE_MIN && sw <= SIDE_MAX) setSideW(sw) } catch (e) {}
bindDrag($('sideSplit'), (ev, start, st) => {
  if (start) {
    document.body.classList.add('sideDrag')
    $('sideSplit').classList.add('drag')
    return { x0: ev.clientX, w0: sideW() }
  }
  setSideW(st.w0 + (ev.clientX - st.x0) / uiPx(1))
}, () => {
  $('sideSplit').classList.remove('drag')
  document.body.classList.remove('sideDrag')
  lsSet('typst_side', sideW())
  movePop()
})
const wsSplitSet = pct => { // project panel: files take pct of the height, the outline the rest
  pct = Math.round(Math.max(10, Math.min(75, pct)))
  $('wsSide').style.setProperty('--wsf', pct + '%'); $('wsSplit').setAttribute('aria-valuenow', pct)
  return pct
}
try {
  const savedSplit = +localStorage.getItem('typst_ws_split')
  if (savedSplit) wsSplitSet(savedSplit)
} catch (e) {}
const wsOlFold = shut => { // the outline folds to its header and the files take the panel
  $('wsSide').classList.toggle('olShut', shut); $('wsOlH').setAttribute('aria-expanded', String(!shut))
}
try { wsOlFold(localStorage.getItem('typst_ws_ol') === 'shut') } catch (e) {}
const wsOlToggle = () => { const shut = !$('wsSide').classList.contains('olShut'); wsOlFold(shut); lsSet('typst_ws_ol', shut ? 'shut' : '') }
$('wsOlH').onclick = wsOlToggle; kb($('wsOlH'), wsOlToggle)
bindDrag($('wsSplit'), (ev, start, st) => {
  if (start) {
    const side = $('wsSide'), cs = getComputedStyle(side), top = $('wsFiles').getBoundingClientRect().top
    const h = side.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) // the basis is a share of the panel's content box
    const dy = ev.clientY - $('wsFiles').getBoundingClientRect().bottom // grab offset: the border follows the pointer without a jump
    $('wsSplit').classList.add('drag')
    return { top, h, dy, pct: 0 }
  }
  st.pct = wsSplitSet((ev.clientY - st.dy - st.top) / st.h * 100)
}, st => {
  $('wsSplit').classList.remove('drag')
  if (st.pct) lsSet('typst_ws_split', st.pct)
})
$('wsSplit').addEventListener('keydown', e => {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
  e.preventDefault()
  lsSet('typst_ws_split', wsSplitSet(+$('wsSplit').getAttribute('aria-valuenow') + (e.key === 'ArrowDown' ? 5 : -5)))
})
bindDrag($('vsplit'), (ev, start, st) => { // mobile and portrait tablet: drag editor height (pointer: mouse + touch)
  if (start) {
    $('vsplit').classList.add('drag')
    return { y0: ev.clientY, h0: $('leftCol').getBoundingClientRect().height }
  }
  resizeVertical(st.h0 + ev.clientY - st.y0)
}, () => {
  $('vsplit').classList.remove('drag')
  movePop()
})
kb($('sideSplit'), () => $('navToggle').click()) // keyboard: like menu
$('sideSplit').addEventListener('keydown', e => { // arrows: resize sidebar width
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault()
    setSideW(sideW() + (e.key === 'ArrowRight' ? 10 : -10))
    lsSet('typst_side', sideW())
  }
})
kb($('split'), () => { $('leftCol').style.width = '50%'; updSplitAria(); lsSet('typst_split', 50) }) // keyboard: reset width
$('split').addEventListener('keydown', e => {
  const cur = parseFloat($('leftCol').style.width) || 50
  if (e.key === 'ArrowLeft') { $('leftCol').style.width = clampSplit(cur - 2) + '%'; updSplitAria(); lsSet('typst_split', parseFloat($('leftCol').style.width)); e.preventDefault() }
  if (e.key === 'ArrowRight') { $('leftCol').style.width = clampSplit(cur + 2) + '%'; updSplitAria(); lsSet('typst_split', parseFloat($('leftCol').style.width)); e.preventDefault() }
})
addEventListener('resize', () => { // the px floors follow the window: no wrapped toolbar, no clipped zoom pill
  if (document.body.classList.contains('read') || document.body.classList.contains('editonly')) return
  $('leftCol').style.width = clampSplit(parseFloat($('leftCol').style.width) || 50) + '%'
  updSplitAria()
  if ($('vsplit').offsetHeight && $('leftCol').style.height) resizeVertical($('leftCol').offsetHeight)
  else updVsplitAria()
})
kb($('vsplit'), () => { $('leftCol').style.height = ''; $('leftCol').style.flex = ''; updVsplitAria() }) // keyboard: reset height
$('vsplit').addEventListener('keydown', e => { // arrows: resize editor height
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
  e.preventDefault()
  resizeVertical($('leftCol').offsetHeight + (e.key === 'ArrowDown' ? 20 : -20))
})
const portraitTablet = uiMatch('(min-width:721px) and (max-width:1100px) and (orientation:portrait)')
portraitTablet.addEventListener('change', () => { $('leftCol').style.height = ''; $('leftCol').style.flex = '' })
if (window.visualViewport) {
  let lastHeight = 0
  const fitKeyboard = () => {
    const vv = window.visualViewport
    if (Math.abs(vv.scale - 1) < 0.01) {
      const height = Math.round(vv.height)
      document.documentElement.style.setProperty('--visible-height', height + 'px')
      const keyboard = mobileLayout.matches && innerHeight - vv.height > 100
      document.body.classList.toggle('keyboard', keyboard)
      if (keyboard && height !== lastHeight && cm.hasFocus) cm.dispatch({ effects: EditorView.scrollIntoView(cm.state.selection.main.head, { yMargin: 24 }) })
      if (keyboard && height !== lastHeight && document.activeElement?.closest('#setPop .setContent')) {
        document.activeElement.scrollIntoView({ block: 'nearest' })
      }
      lastHeight = height
      if ($('app')?.classList.contains('on') && (window.scrollX || window.scrollY)) window.scrollTo(0, 0)
    }
  }
  const fitAfterRotate = () => { fitKeyboard(); requestAnimationFrame(fitKeyboard); setTimeout(fitKeyboard, 120) }
  window.visualViewport.addEventListener('resize', fitKeyboard)
  window.visualViewport.addEventListener('scroll', fitKeyboard)
  addEventListener('resize', fitKeyboard)
  addEventListener('orientationchange', fitAfterRotate)
  fitKeyboard()
}
function markView(m) {
  for (const [id, on] of [['vEdit', m === 'editor'], ['vSplit', m === 'split'], ['vRead', m === 'read']]) {
    $(id).classList.toggle('on', on)
    $(id).setAttribute('aria-pressed', on)
  }
}
function setView(m) { // 3-way segment: editor | split | read (not 1 read-mode button)
  if (window.pvWinDoc) m = pvWinHold(m)
  document.body.classList.toggle('read', m === 'read')
  document.body.classList.toggle('editonly', m === 'editor')
  markView(m)
  $('leftCol').style.height = ''; $('leftCol').style.flex = '' // mobile drag height must not survive view switch
  if (m === 'split') updSplitAria()
  updVsplitAria()
  if (m !== 'editor') scrollApplyPreview() // preview was hidden on open: apply the saved spot now
  if (m !== 'read') scrollApplyEditor() // editor was hidden on open: same for its saved line
  if (popAnchor != null) movePop()
}
$('vEdit').onclick = () => setView('editor')
for (const [id, m] of [['vSplit', 'split'], ['vRead', 'read']]) $(id).onclick = () => { if (window.pvWinDoc) pvWinClose(m); else setView(m) } // asking for the preview here brings it back
// editor font + preview zoom (edSize/pvZoom declared above)
function setEd(v) { edSize = Math.max(ED_MIN, Math.min(ED_MAX, Math.round(v))); applyEd(); saveSet() }
window.editorFont = { min: ED_MIN, max: ED_MAX, step: ED_STEP, get: () => edSize, set: setEd } // the slider rows mirror the Settings value
function applyUi(v) {
  uiScale = uiClamp(v)
  document.documentElement.style.fontSize = uiPx(16) + 'px'
  window.uiFit(document)
  if (window.pvWinDoc) window.uiFit(window.pvWinDoc)
  uiQueries.forEach(follow => follow())
  dispatchEvent(new Event('resize')) // to every layout the window is now smaller or larger
}
function setUi(v) { applyUi(v); lsSet('typst_ui', uiScale) }
addEventListener('storage', e => { if (e.key === 'typst_ui') applyUi(+e.newValue || UI_DEF) }) // changed in another tab
function setPv(v) { // explicit % leaves fit modes, slots follow at once (not via the zoomV observer only)
  if (pvZoomMode !== 'pct') pvModeSet('pct')
  pvZoom = Math.max(PV_MIN, Math.min(PV_MAX, Math.round(v)))
  applyPv(); saveSet(); pvRelayout()
}
function stepPv(d) { setPv(pvZoom + d) }
window.previewZoom = { min: PV_MIN, max: PV_MAX, step: PV_SLIDER_STEP, get: () => pvZoom, set: setPv } // View > Preview options slider mirrors the Settings row
function applyEd() {
  const lh = Math.round(edSize * 1.5)
  $('cmWrap').style.setProperty('--ed', edSize + 'px')
  $('cmWrap').style.setProperty('--lh', lh + 'px')
  $('editWrap').style.setProperty('--lh', lh + 'px')
  paintSteps()
  if (popAnchor != null) movePop()
}
function applyPv() {
  const label = pvZoom + '%'
  for (const z of [$('zoomV'), $('mobileZoomValue')]) {
    if (z && z.textContent !== label) z.textContent = label
  }
  $('preview').querySelectorAll('canvas').forEach(sizeCanvas)
  paintSteps()
}
function paintSteps() { // dead clicks give no feedback: disable the zoom buttons at the bounds (font slider shows its value)
  try {
    const zM = $('zMinus'), zP = $('zPlus')
    if (zM) zM.disabled = pvZoom <= PV_MIN
    if (zP) zP.disabled = pvZoom >= PV_MAX
  } catch (e) {}
}
let syncOn = true, syncT = 0, syncMiss = false, syncView = -1 // click sync preview->editor, scroll-follow pos (-1: use cursor)
let syncAfterRender = '' // 'edit' keeps visible text still, 'cursor' centers a subsequent caret move
let syncCursorDoc = null // document of the latest move sharing the throttle timer
let syncEdOff = 0 // distance from the preview reading point to the clicked content
let syncEdX = -1 // clicked column as a share of the page width: two-column previews follow that column, not the gutter
let syncEdMiss = false // follow hit a page whose text index was still being built: retry once it is done
let followAll = true // true: cursor/scroll/jumps move the preview; false: only a click syncs
try { const s = localStorage.getItem('typst_sync'); if (s === '0' || s === '1') syncOn = s === '1' } catch (e) {} // F25: follow persisted (string compare: +null === 0 would flip the default)
followAll = syncOn // before the split one flag switched both: a sync-off user stays off
try { const s = localStorage.getItem('typst_follow_all'); if (s === '0' || s === '1') followAll = s === '1' } catch (e) {}
function applySyncBtn() { const b = $('syncBtn'); if (!b) return; b.classList.toggle('on', syncOn); b.setAttribute('aria-pressed', syncOn) } // F25: button mirrors persisted state
function applyFollowBtn() { const b = $('followBtn'); if (!b) return; b.classList.toggle('on', followAll); b.setAttribute('aria-pressed', followAll) }
let syncSkip = false // our own jump selects a line: that selection is not a cursor move
let cmSelT = 0 // last cursor move: an editor scroll right after it is cursor-follow, not a reader scroll
let syncEdge = 0 // reader scrolled the editor to its very top (-1) or bottom (1): the preview goes to its own end too
const SYNC_EDGE_PX = 2 // scroll distance to an end that still counts as that end
const SCROLL_OMEGA = 42 // live scroll-link spring: ~47ms tracking lag, glides smoothly across pagebreaks and wheel steps
function scrollEdge(el) { return el.scrollHeight - el.clientHeight <= 2 * SYNC_EDGE_PX ? 0 : el.scrollTop <= SYNC_EDGE_PX ? -1 : el.scrollTop + el.clientHeight >= el.scrollHeight - SYNC_EDGE_PX ? 1 : 0 }
function cancelSyncPv() {
  if (syncT) { clearTimeout(syncT); syncT = 0 }
  syncCursorDoc = null
  if (linkPvRaf) { cancelAnimationFrame(linkPvRaf); linkPvRaf = 0 }
  syncAfterRender = ''; syncMiss = false; syncEdge = 0
}
function cancelSyncEd() {
  if (syncEdT) { clearTimeout(syncEdT); syncEdT = 0 }
  if (linkEdRaf) { cancelAnimationFrame(linkEdRaf); linkEdRaf = 0 }
  syncEdMiss = false
}
function queueSyncPv(at, edge) { // throttle: continuous cursor/scroll movement still updates the preview (no wait-for-idle)
  if (syncSkip || !followAll) return
  if (syncAfterRender === 'indexing') syncAfterRender = '' // the new PDF is visible; only typing needs the full index
  if (syncAfterRender) { syncAfterRender = 'cursor'; return }
  syncMiss = false
  syncView = Number.isFinite(at) ? at : -1
  syncEdge = edge || 0
  syncCursorDoc = cm.state.doc
  if (syncT) return // a run is already scheduled and reads the latest position
  syncT = setTimeout(() => {
    const doc = syncCursorDoc
    syncT = 0; syncCursorDoc = null
    if (cm.state.doc === doc) syncToPv()
  }, SYNC_MS)
}
function queueSyncPvEdit() { // never look up a new cursor offset in the previous PDF
  if (syncSkip || !followAll) return
  cancelSyncPv()
  cancelSyncEd()
  const pv = $('preview')
  if (scrollAnims.get(pv)?.follow) smoothStop(pv)
  syncAfterRender = 'edit'
}
async function syncRenderedEdit(id, indexing) {
  if (!syncAfterRender || id !== renderN || window.__pvQueued) return
  if (syncAfterRender === 'cursor') {
    syncAfterRender = ''
    syncView = -1
    syncToPv()
    return
  }
  syncAfterRender = 'indexing'
  await indexing // repeated words can match another page while only the visible pages are indexed
  if (syncAfterRender !== 'indexing' || id !== renderN || window.__pvQueued) return
  syncAfterRender = ''
  syncView = -1
  if (!pvTextDone.includes(false)) syncToPv(false, true)
}
const SCROLL_LEAD_MS = 400 // the pane the reader touched last leads; the other one only follows it
let scrollLead = '', scrollLeadT = 0, linkPvRaf = 0, linkEdRaf = 0
function leadBy(pane) { scrollLead = pane; scrollLeadT = Date.now() }
function leads(pane) { return scrollLead === pane && Date.now() - scrollLeadT < SCROLL_LEAD_MS }
function queueLinkPv() { if (!linkPvRaf) linkPvRaf = requestAnimationFrame(() => { linkPvRaf = 0; linkPv() }) } // one step per frame: the preview moves with the editor, not after it
function linkPv() { // reader scroll in the editor: preview glides along the monotonic anchor curve
  const fileTab = syncEdTab(), sc = cm.scrollDOM, pv = $('preview')
  if (!followAll || !docId || tplName || (activeFile && !fileTab) || (scrollRestore && !scrollRestore.pv)) return
  if (!pv.scrollHeight) return // hidden (its own window counts as visible)
  cancelSyncPv()
  cancelSyncEd()
  const edge = scrollEdge(sc)
  let y = null
  if (edge && !fileTab) y = edge < 0 ? 0 : pv.scrollHeight - pv.clientHeight // the first or last line on screen: so is the first or last page
  else try { y = smScrollPv() } catch (e) { y = null }
  if (y == null) { try { queueSyncPv(cm.elementAtHeight(sc.scrollTop + sc.clientHeight / 2).from, edge) } catch (e) {} return } // no word on paper nearby: the line follow
  syncMiss = false
  syncEdOff = 0
  syncEdX = -1
  smoothFollow(pv, y, SCROLL_OMEGA)
}
function queueLinkEd() { if (!linkEdRaf) linkEdRaf = requestAnimationFrame(() => { linkEdRaf = 0; linkEd() }) }
function linkEd() { // reader scroll in the preview: editor glides along the inverse anchor curve (live target tracks CM height measurement)
  const fileTab = syncEdTab(), pv = $('preview'), sc = cm.scrollDOM
  if (!followAll || !docId || tplName || (activeFile && !fileTab)) return
  if (!pv.clientHeight) return
  if (syncEdT) { clearTimeout(syncEdT); syncEdT = 0 }
  cancelSyncPv()
  const edge = !fileTab && scrollEdge(pv)
  if (edge) {
    syncEdOff = 0; syncEdX = -1; syncEdMiss = false
    smoothFollow(sc, edge < 0 ? 0 : () => sc.scrollHeight - sc.clientHeight, SCROLL_OMEGA)
    return
  }
  const pvS = pv.scrollTop, off = syncEdOff, share = syncEdX >= 0 ? syncEdX : null
  let y = null
  try { y = smScrollEd(off, share, pvS) } catch (e) { y = null }
  if (y == null) { queueSyncEd(); return } // no word of this file near the reading point: the page follow
  syncEdMiss = false
  smoothFollow(sc, () => { const v = smScrollEd(off, share, pvS); return v != null ? v : y }, SCROLL_OMEGA)
}
try { // the editor view: a reader scroll moves the preview in step, not only the cursor
  const sc = cm.scrollDOM
  for (const ev of ['wheel', 'touchstart', 'pointerdown']) sc.addEventListener(ev, () => { smoothStop(sc); cancelSyncEd(); cmSelT = 0; leadBy('ed') }, { passive: true })
  sc.addEventListener('keydown', () => { smoothStop(sc); cancelSyncEd(); leadBy('ed') }, { passive: true })
  sc.addEventListener('scroll', () => {
    if (!followAll || syncSkip) return
    if (smoothWrote(sc)) return // our own glide/follow or CM height-map settle wrote it
    pvSelfWrite(sc) // measure later height corrections from the reader's new position
    if (Date.now() - cmSelT < 150) return // a cursor move already synced the cursor
    if (leads('pv')) return // the preview leads: CodeMirror settling under our follow is no reader scroll
    smoothStop(sc) // scrollbar drag/touch/page key: the reader owns the editor view
    cancelSyncEd() // a pending follow from the preview must not pull the editor back
    leadBy('ed')
    queueLinkPv()
  }, { passive: true })
} catch (e) {}
let syncEdT = 0
function syncEdTab() { return !!activeFile && !window.changeSession && /\.typ$/i.test(activeFile) } // an included chapter is on the page too: its own text can follow the reading point
function syncReadingPoint(pv, y, top, share) {
  syncEdOff = y - smReadingY(pv, top, syncEdTab())
  syncEdX = share
  pvLastTop = pv.scrollTop
}
function queueSyncEd() { // preview scroll -> editor view: throttled, never moves the cursor
  if (!followAll || !docId || tplName || (activeFile && !syncEdTab())) return
  if (syncEdT) return
  syncEdT = setTimeout(() => { syncEdT = 0; syncToEd() }, SYNC_MS)
}
function syncToEd() {
  const fileTab = syncEdTab()
  if (!followAll || !docId || tplName || (activeFile && !fileTab)) return
  const pv = $('preview')
  if (!pv.clientHeight) return
  const edge = !fileTab && scrollEdge(pv)
  if (edge) { // the first or last page is on screen: so is the first or last line
    syncEdMiss = false
    if (edge < 0) smoothFollow(cm.scrollDOM, 0)
    else smoothFollow(cm.scrollDOM, () => cm.scrollDOM.scrollHeight - cm.scrollDOM.clientHeight)
    return
  }
  const viewY = smReadingY(pv, pv.scrollTop, fileTab) + syncEdOff - pv.scrollTop
  const pi = pvViewPage(pv, viewY - pv.clientHeight / 2), slot = pi >= 0 ? pv.querySelectorAll('.pvPage')[pi] : null
  if (!slot) return
  const pr = pv.getBoundingClientRect(), sr = slot.getBoundingClientRect()
  const frac = Math.max(0, Math.min(1, (pr.top + viewY - sr.top) / (sr.height || 1)))
  const items = pvTexts[pi] || []
  if (!items.length) { // page without text (full-page image, scan) or index still building: section + page ratio still points at a line
    syncEdMiss = !pvTextDone[pi]
    if (fileTab) return // a file tab has no page ratio of its own
    const vh = (pvPageSize && pvPageSize.height) || 1
    const line = pvPageHint(pi, cm.state.doc.lines || 1, pvTexts.length, pvSecAtY(pi, frac * vh), frac)
    smoothFollow(cm.scrollDOM, cmTop(posOfLine(getT(), line)))
    return
  }
  syncEdMiss = false
  const vh = items[0].vh || 1, vw = items[0].vw || 1
  const at = pvSecAtY(pi, frac * vh), line = pvPageHint(pi, cm.state.doc.lines || 1, pvTexts.length, at, frac)
  const rx = (syncEdX >= 0 ? syncEdX : 0.5) * vw, ry = frac * vh
  const row = it => Math.round(Math.max(0, Math.abs(it.y - ry) - (it.h || 10) / 2) / 4) // the line at the reading point first: a short left-aligned line must not lose to the line above that spans the middle
  const near = items.filter(it => /\p{L}/u.test(it.s || '')).map(it => ({ it, d: pvItemDist(it, rx, ry, 1, 1) })).sort((a, b) => row(a.it) - row(b.it) || a.d - b.d) // no running header/footer, no needle-less lone letters
    .filter(({ it }) => it.y >= vh * 0.05 && it.y <= vh * 0.95
      && (syncText(it.s || '').length >= 4 || pvBlockLines(items, it).length > 1)).slice(0, 3)
  const M = smMap()
  for (const { it } of near) { // real text under the reading point: exact, even inside large figures
    const tk = smTokenAt(M, pi, items.indexOf(it), 0), res = tk && M.own[tk.ti] ? smWordAt(M, tk.ti, 0) : null // reading follow: owned words only, generated text has no line of its own
    if (!res || res.key !== (activeFile || '')) continue
    const pos = res.at, ln = cm.state.doc.lineAt(Math.min(pos, cm.state.doc.length)).number, sec = pvSecAtLine(ln)
    if (!sec ? (fileTab || pi === 0 || !pvSections().length) : sec.page <= pi && pi <= sec.endPage) { smoothFollow(cm.scrollDOM, cmTop(pos)); return } // no heading with a page at all: any page's text may name its line // another page's text (header, repeated title): not this spot
  }
  if (fileTab && !at.sec) return // main-document text at the reading point: the chapter tab stays where it is
  smoothFollow(cm.scrollDOM, cmTop(posOfLine(getT(), line)))
}
try { for (const ev of ['pointerdown', 'touchstart', 'keydown']) $('preview').addEventListener(ev, () => { smoothStop($('preview')); cancelSyncPv(); leadBy('pv') }, { passive: true }) } catch (e) {}
try { $('preview').addEventListener('wheel', () => { // a reader wheel wins over a pending sync retry
  smoothStop($('preview'))
  cancelSyncPv()
  leadBy('pv')
}, { passive: true }) } catch (e) {}
try { $('preview').addEventListener('scroll', () => { // reader scroll: the editor view moves along
  const pv = $('preview')
  if (smoothWrote(pv)) return // this app wrote it: follow, jump, relayout, or render swap, not the reader
  if (leads('ed')) return // the editor leads: a page settling under our follow is no reader scroll
  smoothStop(pv) // scrollbar drag/touch/keyboard: the reader wins over a running animation
  cancelSyncPv() // the reader took over: no pending cursor sync may yank the preview back
  leadBy('pv')
  const delta = pv.scrollTop - pvLastTop
  if (syncEdOff && delta * syncEdOff < 0) { // only ease click offset toward center when scrolling away from that edge (never against the reader)
    const d = Math.abs(delta)
    syncEdOff = Math.abs(syncEdOff) <= d * 0.5 ? 0 : syncEdOff - Math.sign(syncEdOff) * d * 0.5
  }
  pvLastTop = pv.scrollTop
  queueLinkEd()
}, { passive: true }) } catch (e) {}
const pvClickReady = cv => { const pi = pvCanvasList().indexOf(cv); return pi >= 0 && !!((pvTexts[pi] || []).length || pvTextDone[pi]) } // a click before the page's text index is ignored
window.__pvClickReady = pvClickReady // test hook: click once the page can map it, then wait for __pvClicks instead of sleeping
let pvClickT = 0, pvTouchDown = null, pvTouchSyncedAt = 0
$('preview').addEventListener('pointerdown', e => {
  if (e.pointerType !== 'touch') return
  if (!e.isPrimary) { pvTouchDown = null; return }
  pvTouchDown = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now() }
}, { passive: true })
$('preview').addEventListener('pointerup', e => {
  if (!pvTouchDown || e.pointerType !== 'touch' || e.pointerId !== pvTouchDown.id) return
  const d = pvTouchDown; pvTouchDown = null
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8 || Date.now() - d.t > 500) return
  if (e.target.closest && e.target.closest('.pvLinks a')) return
  pvTouchSyncedAt = Date.now()
  if (paperTap(e)) return
  pvClickSync(e).finally(pvClicked)
}, { passive: true })
$('preview').addEventListener('pointercancel', () => { pvTouchDown = null }, { passive: true })
$('preview').addEventListener('click', e => {
  if (Date.now() - pvTouchSyncedAt < 400) return
  if (e.target.closest && e.target.closest('.pvLinks a') || paperTap(e)) return
  clearTimeout(pvClickT)
  const go = () => pvClickSync(e).finally(() => { if (paperSel) $('preview').focus({ preventScroll: true }); pvClicked() }) // a second click may have selected the word by now
  if (window.pvWinDoc && paperJob) pvClickT = setTimeout(go, 160) // the jump raises the editor's window, a second click would miss the preview
  else go()
}) // PDF link: native open or internal jump, never source sync
async function pvClickSync(e) { // preview -> editor: the word, formula or picture under the click, free space takes the nearest line
  if (window.Present?.isOn()) return // slides: a preview click must not move the hidden editor
  if (!syncOn || !docId || tplName) return
  const pv = $('preview')
  smoothStop(pv) // an explicit click wins over a jump or follow still in flight
  const cv = e.target.closest ? e.target.closest('canvas') : null
  if (!cv || !pvTexts.length || !pvClickReady(cv)) return // canvas only, ignore .empty divs; render between reset and swap: the old canvas has no anchors yet
  const pi = pvCanvasList().indexOf(cv), items = pvTexts[pi] || []
  const r = cv.getBoundingClientRect()
  const x = e.clientX - r.left, y = e.clientY - r.top
  const vw = (items[0] && items[0].vw) || cv.width || 1
  const vh = (items[0] && items[0].vh) || cv.height || 1
  const top = pv.scrollTop, clickY = top + e.clientY - pv.getBoundingClientRect().top, epoch = openN
  const moved = await smClick(pi, items, x, y, r.width / vw, r.height / vh, r.width, r.height, cv)
  if (epoch !== openN) return
  if (!moved) {
    if (activeFile || pvTexts[pi] !== items) return
    const at = pvSecAtY(pi, y / (r.height || 1) * vh)
    if (!at || !at.sec) return
    jumpPos(posOfLine(getT(), at.sec.line))
  }
  // smClick can switch tabs, which clears the old tab's offset and changes the reading curve.
  syncReadingPoint(pv, clickY, top, x / (r.width || 1))
}
$('syncBtn').onclick = () => { syncOn = !syncOn; lsSet('typst_follow_all', followAll ? 1 : 0); lsSet('typst_sync', syncOn ? 1 : 0); applySyncBtn(); try { updPos() } catch (e) {} } // eye first: a dropped second write must not re-arm the legacy fallback
$('followBtn').onclick = () => {
  followAll = !followAll
  if (!followAll) {
    cancelSyncPv(); cancelSyncEd()
    for (const el of [cm.scrollDOM, $('preview')]) if (scrollAnims.get(el)?.follow) smoothStop(el)
  }
  lsSet('typst_follow_all', followAll ? 1 : 0)
  applyFollowBtn()
}
applySyncBtn() // F25: persisted follow state on boot
applyFollowBtn()
try { updPos() } catch (e) {} // F24: status filled before first keystroke
function fitPv() { // fit paper exactly to preview width, centered via margin
  const c = $('preview').querySelector('canvas')
  const avail = $('preview').clientWidth - 32
  if (c && avail > 0) {
    pvZoom = Math.max(PV_MIN, Math.min(PV_MAX, Math.round(avail / (c.width / (+c.dataset.s || 2)) * 100)))
    applyPv(); saveSet()
  }
}
function sizeCanvas(c) { // CSS width from zoom only, never touch backing (canvas.width)
  if (c.closest('.pvPage')) { if (c.closest('.pvPage').dataset.done) pvFitCanvas(c); return }
  c.style.width = (c.width / (+c.dataset.s || 2) * pvZoom / 100) + 'px'
  c.style.maxWidth = document.body.classList.contains('read') ? (8.2 * pvZoom) + 'px' : 'none' // none: zoom may exceed container, preview scrolls
  c.style.height = 'auto'
}
$('zMinus').onclick = () => stepPv(-PV_STEP)
$('zPlus').onclick = () => stepPv(PV_STEP)
$('fitBtn').onclick = fitPv
applyEd() // apply saved font at once
applyPv()
updExports()
closeView() // boot with no doc: onboarding card, no blobs, no comment button, read-only
if (mobileLayout.matches) document.body.classList.add('noside')
updScrim()
