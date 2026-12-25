import * as Y from '/vendor/yjs-13.6.27-232b4982bc3f.js'
import { WebsocketProvider } from '/vendor/y-websocket-1.5.0-8a98fc0aad78.js'
import * as CMV from './vendor-cm.js?v=13' // bundled locally: single instance, no CDN risk
const { EditorView, Compartment, EditorState, StateField, StateEffect, RangeSet, Prec, hoverTooltip, keymap, Decoration, WidgetType, lineNumbers, gutterLineClass, GutterMarker, autocompletion, startCompletion, acceptCompletion, currentCompletions, closeCompletion, moveCompletionSelection, closeBrackets, snippetCompletion, nextSnippetField, prevSnippetField, indentMore, indentLess, undo, redo, undoDepth, redoDepth, defaultKeymap, historyKeymap, history: cmHistory, toggleComment, moveLineUp, moveLineDown, copyLineUp, copyLineDown, deleteLine, foldGutter, bracketMatching, indentUnit, defaultHighlightStyle, toggleFold, foldAll, unfoldAll, typst_lezer, typstBuiltinSignatures, typstGlobalCompletions, typstMathCompletions, typstParser, typstTags, syntaxHighlighting, HighlightStyle, tags, linter, setDiagnostics, forEachDiagnostic, drawSelection, highlightSpecialChars } = CMV // must match vendor build
// self-hosted vendor bundle (see vendor/manifest.json): versions pinned, no SRI overhead
// TODO(modules/): split this inline script into modules/ (api.js, sidebar.js, comments.js, preview.js, dialogs.js)
//   once the backend refactor lands — kept inline + unminified for reviewability in this run.

if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf-worker-3.11.174-feabdf309770.min.js' // pinned as above
setTimeout(() => { try { if (window.pdfjsLib && !pdfjsLib.GlobalWorkerOptions.workerSrc) pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf-worker-3.11.174-feabdf309770.min.js' } catch (e) {} }, 2000) // defer race: set worker late if needed
const $ = id => document.getElementById(id) || window.pvWinDoc?.getElementById(id) || null // the preview column may live in its own window
// Keep the phone workspace when a touch device rotates into landscape.
const mobileLayout = window.mobileLayout = matchMedia('(max-width:720px), (pointer:coarse) and (max-width:1000px) and (max-height:540px)')
const TOAST_DUP_MS = 2000, TOAST_MAX = 4, TOAST_LEAVE_MS = 180, TOAST_ANNOUNCE_GAP_MS = 120, TOAST_ANNOUNCE_MAX = 4 // same text within the window: show once (F24); cap the stack; pace and cap live-region updates
const TOAST_ICONS = {
  error: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.3"/><path d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8"/></svg>',
  success: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.3"/><path d="M4.9 8.2l2.1 2.1 4.2-4.5"/></svg>',
  warning: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.1l6.1 11H1.9z"/><path d="M8 6.2v3.2M8 11.4v.1"/></svg>',
  info: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.3"/><path d="M8 7.2v3.3M8 5.1v.1"/></svg>',
}
const TOAST_CLOSE_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>'
const TOAST_SEGMENTER = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null
function toastContext(text) {
  const raw = String(text).replace(/\s+/g, ' ').trim()
  const parts = TOAST_SEGMENTER ? Array.from(TOAST_SEGMENTER.segment(raw), s => s.segment) : Array.from(raw)
  return parts.length > 80 ? parts.slice(0, 77).join('').trimEnd() + '...' : raw
}
function toastAnnouncement(title, desc, action) {
  const parts = []
  if (title && String(title).trim()) parts.push(String(title).trim())
  if (desc && String(desc).trim()) parts.push(String(desc).trim())
  if (action) parts.push(t('common.toastAction') + ': ' + action.label)
  if (!parts.length) return ''
  let out = parts[0]
  for (let i = 1; i < parts.length; i++) out += (/[.!?:;]$/.test(out) ? ' ' : '. ') + parts[i]
  return out
}
function syncToastOverflow(box) {
  const overflowing = !!(box && box.children && box.children.length && box.scrollHeight > box.clientHeight + 1)
  if (box && box.classList) box.classList.toggle('overflowing', overflowing)
}
let toastOverflowObserver = null, toastOverflowHost = null
function watchToastOverflow(box, item) {
  syncToastOverflow(box)
  if (typeof ResizeObserver !== 'function' || !box || box !== $('toast')) return
  if (!toastOverflowObserver) toastOverflowObserver = new ResizeObserver(() => syncToastOverflow($('toast')))
  if (toastOverflowHost !== box) {
    if (toastOverflowHost) { try { toastOverflowObserver.unobserve(toastOverflowHost) } catch (e) {} }
    toastOverflowHost = box
    toastOverflowObserver.observe(box)
  }
  if (item && box.contains(item)) toastOverflowObserver.observe(item)
}
function unwatchToastOverflow(item) {
  if (!toastOverflowObserver || !item) return
  try { toastOverflowObserver.unobserve(item) } catch (e) {}
}
let lastToastKey = '', lastToastAt = 0, toastSeq = 0, toastReturnFocus = null
const activeToasts = []
const toastAnnounce = {
  toastLivePolite: { queue: [], timer: 0, live: null },
  toastLiveAssertive: { queue: [], timer: 0, live: null },
}
function announceToast(text, assertive) {
  if (!text || typeof document === 'undefined') return
  const id = assertive ? 'toastLiveAssertive' : 'toastLivePolite'
  let live = $(id)
  if (!live) {
    live = document.createElement('div')
    live.id = id
    live.className = 'sr-only'
    live.setAttribute('role', assertive ? 'alert' : 'status')
    live.setAttribute('aria-live', assertive ? 'assertive' : 'polite')
    live.setAttribute('aria-atomic', 'true')
    document.body.appendChild(live)
  }
  const state = toastAnnounce[id]
  state.live = live
  state.queue.push(text)
  if (state.queue.length > TOAST_ANNOUNCE_MAX) state.queue.splice(0, state.queue.length - TOAST_ANNOUNCE_MAX)
  if (state.timer) return
  const next = () => {
    if (!state.queue.length) { state.timer = 0; return }
    const message = state.queue.shift()
    state.live.textContent = ''
    state.timer = setTimeout(() => {
      state.live.textContent = message
      state.timer = setTimeout(next, TOAST_ANNOUNCE_GAP_MS)
    }, 0)
  }
  next()
}
function toast(input, retry, label, ms, kind) {
  const legacy = typeof input !== 'object' || input === null
  const o = legacy ? { message: input, kind } : input
  const rawType = String(o.type || o.kind || '').toLowerCase()
  const type = Object.prototype.hasOwnProperty.call(TOAST_ICONS, rawType) ? rawType : ''
  const rawTitle = o.title != null ? String(o.title) : o.message != null ? String(o.message) : ''
  const rawDesc = o.description != null ? String(o.description) : ''
  let title = rawTitle.trim() ? rawTitle : ''
  const desc = rawDesc.trim() ? rawDesc : ''
  if (!title && !desc) {
    if (!legacy) return
    title = t('common.unexpectedError')
  }
  let action = null
  if (legacy) {
    if (typeof retry === 'function') action = { label: label || t('common.retry'), run: retry }
  } else if (o.action && typeof o.action === 'object' && typeof o.action.onClick === 'function') {
    action = { label: o.action.label || t('common.retry'), run: o.action.onClick }
  }
  // Duplicate key includes the normalized type on purpose: a same-text error must not be suppressed by an earlier plain or success notice (diverges from the old message-only key).
  const key = type + '\n' + title + '\n' + desc
  const now = Date.now()
  if (!action && key === lastToastKey && now - lastToastAt < TOAST_DUP_MS) return
  lastToastKey = key
  lastToastAt = now
  const defaultMs = legacy ? (action ? 5000 : 3500) : (action || type === 'error' ? 5000 : 3500) // legacy ms || (retry ? 5000 : 3500)
  let duration = legacy ? (ms ? Number(ms) : defaultMs) : (o.duration == null ? defaultMs : Number(o.duration))
  if (!Number.isFinite(duration)) duration = defaultMs
  let immediate = false
  if (legacy && duration < 0) { immediate = true; duration = 0 } // legacy negative timeout expired at once
  else if (!legacy && duration < 0) duration = defaultMs
  // Uniform card design: every toast gets a close button by default; structured callers may opt out with close: false.
  const close = o.close != null ? !!o.close : true
  // Explicit replacement group (structured calls only, used by shortcut undo): a new toast in the same group
  // replaces earlier ones, whose undo snapshot would be stale. All other toasts stack, including legacy actions
  // such as save retries and trash restores, whose callbacks stay independent.
  const replaceGroup = !legacy && typeof o.replaceGroup === 'string' && o.replaceGroup ? o.replaceGroup : ''
  if (replaceGroup) {
    const priors = activeToasts.filter(entry => entry.replaceGroup() === replaceGroup)
    const focused = priors.find(entry => entry.hasFocus())
    for (const prior of priors) if (prior !== focused) prior.dismiss(true, false)
    if (focused) focused.dismiss(true, true)
  }
  while (activeToasts.length >= TOAST_MAX) {
    const victim = activeToasts.find(entry => !entry.protected())
    if (!victim) break
    victim.dismiss(true)
  }
  let box = $('toast')
  if (!box) { box = document.createElement('div'); box.id = 'toast'; document.body.appendChild(box) }
  const item = document.createElement('div')
  item.className = 'toast' + (type ? ' ' + type : '')
  const alert = !!action || type === 'error'
  const tid = ++toastSeq
  const titleId = title ? 'toastTitle-' + tid : ''
  const descId = desc ? 'toastDesc-' + tid : ''
  const labelId = titleId || descId
  item.setAttribute('role', 'group')
  if (labelId) item.setAttribute('aria-labelledby', labelId)
  if (type) { const ico = document.createElement('span'); ico.className = 'toastIco'; ico.setAttribute('aria-hidden', 'true'); ico.innerHTML = TOAST_ICONS[type]; item.appendChild(ico) }
  const body = document.createElement('div')
  body.className = 'toastBody'
  if (title) { const n = document.createElement('div'); n.className = 'toastTitle'; n.id = titleId; n.textContent = title; body.appendChild(n) }
  if (desc) { const n = document.createElement('div'); n.className = 'toastDesc'; n.id = descId; n.textContent = desc; body.appendChild(n) }
  item.appendChild(body)
  let timer = 0, hideTimer = 0, startedAt = 0, remaining = duration, paused = false, hovered = false, focused = false, removed = false, leaving = false
  const current = document.activeElement
  if (current === document.body) toastReturnFocus = null
  else if (current && current.isConnected !== false && !box.contains(current)) toastReturnFocus = current
  let returnFocus = toastReturnFocus
  let actionBtn = null, closeBtn = null
  const entry = {
    dismiss: (immediate, restoreFocus) => dismiss(immediate, restoreFocus),
    replaceGroup: () => replaceGroup,
    protected: () => !removed && !leaving && (hovered || focused),
    hasFocus: () => !removed && !!(document.activeElement && item.contains(document.activeElement)),
    canFocus: () => !removed && !leaving && !!(actionBtn || closeBtn),
    focus: () => {
      const target = actionBtn || closeBtn
      if (!target || typeof target.focus !== 'function') return false
      try { target.focus() } catch (e) { return false }
      return document.activeElement === target
    },
  }
  function clearTimers() { clearTimeout(timer); timer = 0; clearTimeout(hideTimer); hideTimer = 0 }
  function focusAfterRemoval(index) {
    if (activeToasts.length) {
      for (let n = 0; n < activeToasts.length; n++) {
        const candidate = activeToasts[(index + n) % activeToasts.length]
        if (candidate.canFocus() && candidate.focus()) return
      }
    }
    const previous = returnFocus
    if (previous && previous.isConnected !== false && typeof previous.focus === 'function') {
      try { previous.focus(); if (document.activeElement === previous) return } catch (e) {}
    }
    // Fall back to the newest external target captured by any toast (a later toast may have superseded this one's snapshot).
    const newest = toastReturnFocus
    if (newest && newest !== previous && newest.isConnected !== false && typeof newest.focus === 'function') {
      try { newest.focus(); if (document.activeElement === newest) return } catch (e) {}
    }
    const fallback = (document.querySelector && (document.querySelector('#cm .cm-content') || document.querySelector('#cm'))) || $('cm')
    if (fallback && typeof fallback.focus === 'function') { try { fallback.focus() } catch (e) {} }
  }
  function removeNow(restoreFocus) {
    if (removed) return
    const hadFocus = !!(document.activeElement && item.contains(document.activeElement))
    const i = activeToasts.indexOf(entry)
    removed = true
    clearTimers()
    if (i >= 0) activeToasts.splice(i, 1)
    if (item.parentNode) item.parentNode.removeChild(item)
    unwatchToastOverflow(item)
    if (box.children && !box.children.length) box.hidden = true
    watchToastOverflow(box)
    if (restoreFocus !== false && hadFocus) focusAfterRemoval(i >= 0 ? i : 0)
  }
  function dismiss(immediate, restoreFocus) {
    if (removed) return
    if (immediate) { removeNow(restoreFocus); return }
    if (leaving) return
    leaving = true
    clearTimers()
    item.classList.add('leaving')
    item.setAttribute('aria-hidden', 'true')
    item.setAttribute('inert', '')
    hideTimer = setTimeout(() => removeNow(restoreFocus), TOAST_LEAVE_MS)
  }
  function schedule() {
    if (paused || removed || leaving || !(duration > 0) || duration === Infinity) return
    startedAt = Date.now()
    timer = setTimeout(() => dismiss(false), remaining)
  }
  function syncPaused() {
    if (removed || leaving) return
    const next = hovered || focused
    if (next === paused) return
    if (next) {
      if (timer) { clearTimeout(timer); timer = 0; remaining = Math.max(0, remaining - (Date.now() - startedAt)) }
      paused = true
    } else {
      paused = false
      schedule()
    }
  }
  item.addEventListener('pointerenter', e => { if (e.pointerType === 'touch') return; hovered = true; syncPaused() })
  item.addEventListener('pointerleave', e => { if (e.pointerType === 'touch') return; hovered = false; syncPaused() })
  item.addEventListener('focusin', e => {
    focused = true
    const related = e.relatedTarget
    if (related && related !== document.body && related.isConnected !== false && !box.contains(related)) {
      toastReturnFocus = related
      returnFocus = related
    }
    syncPaused()
  })
  item.addEventListener('focusout', e => {
    if (e.relatedTarget && item.contains(e.relatedTarget)) return
    focused = false
    syncPaused()
  })
  if (action) {
    const b = document.createElement('button')
    actionBtn = b
    b.type = 'button'; b.className = 'toastAction'; b.textContent = action.label
    const context = [titleId, descId].filter(Boolean).join(' ')
    if (context) b.setAttribute('aria-describedby', context)
    b.onclick = e => {
      const keyboard = !e || !(e.detail > 0) // pointer clicks must not pull focus back or reopen the mobile keyboard
      e?.stopPropagation?.(); dismiss(true, keyboard); action.run()
    }
    item.appendChild(b)
  }
  if (close) {
    const b = document.createElement('button')
    const closeText = t('common.close')
    const closeContext = toastContext([title, desc].filter(Boolean).join(' '))
    closeBtn = b
    b.type = 'button'; b.className = 'toastClose'
    b.setAttribute('aria-label', closeContext ? closeText + ': ' + closeContext : closeText)
    b.title = closeText
    b.innerHTML = TOAST_CLOSE_ICON
    b.onclick = e => {
      const keyboard = !e || !(e.detail > 0)
      e?.stopPropagation?.(); dismiss(true, keyboard)
    }
    item.appendChild(b)
  }
  box.hidden = false
  box.appendChild(item)
  activeToasts.push(entry)
  box.scrollTop = box.scrollHeight || 0 // keep the newest toast in view when the stack overflows
  watchToastOverflow(box, item)
  announceToast(toastAnnouncement(title, desc, action), alert)
  if (immediate) dismiss(false)
  else schedule()
}
window.toast = toast // classic scripts (ui-layer) surface rejected menu actions through the same row
window.toastUnexpectedError = msg => {
  const detail = msg ? String(msg).slice(0, 120) : t('common.retryLast')
  toast({ title: t('common.unexpectedError') + ': ' + detail, kind: 'error', duration: 5000 })
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function api(m, url, body, tries = 3) { // Error carries .status/.detail; GET auto-retries 503 with backoff (idempotent only, never 429: a limit hit must surface, not re-hit the bucket)
  let lastErr = null
  const n = m === 'GET' ? tries : 1
  if (m !== 'GET' && /\/files(\/|$)/.test(url)) filesDirty = true // any file write: next render refetches the list
  for (let a = 0; a < n; a++) {
    const r = await fetch(url, { method: m, headers: { 'Content-Type': 'application/json', 'Accept-Language': window.I18N_LANG || 'en' }, body: body && JSON.stringify(body) })
    if (r.ok && m !== 'GET' && /^\/api\/docs\/[^/]+\/(comments|suggestions)\b/.test(url)) queueProjectComments()
    if (r.status === 204) return null
    if (r.status === 503 && a < n - 1) { lastErr = new Error(t('common.busyRetry')); lastErr.status = r.status; await sleep(500 * (a + 1)); continue }
    const txt = await r.text()
    let j = null; try { j = txt ? JSON.parse(txt) : null } catch (e) { j = null } // HTML error page: no crash
    if (!r.ok) { const detail = j && j.detail; const e = new Error((detail && typeof detail === 'object' ? detail.message || JSON.stringify(detail) : detail) || r.statusText || ('HTTP ' + r.status)); e.status = r.status; e.detail = detail || ''; throw e }
    return j
  }
  throw lastErr || new Error(t('common.requestFailed'))
}
function lsSet(k, v) { // full storage: say so, never make room by dropping another document's draft
  try { localStorage.setItem(k, v); return true }
  catch (e) {
    try { toast(t('common.storageFull')) } catch (_) {}
    return false
  }
}

let lastC = '' // last comment state, poll renders only on change
let user = '', hasPassword = true, docId = '', docRole = '', docTitle = '', ydoc = null, prov = null, ytext = null, shadow = '', saveT = 0, tplT = 0 // separate timers: doc vs template save (no race)
let filesDirty = true, filesAt = 0, shadowSig = '' // file list cache (no GET per keystroke) + mapped shadow signature (no remap per keystroke)
const FILES_TTL = 15000 // collaborators' uploads show up within this window
const SAVE_MS = 2500, RENDER_MS = 50, POLL_MS = 5000, SYNC_MS = 40, SYNC_PX = 8 // debounce/intervals + scroll quiet (px)
const SEARCH_MS = 350, DIFF_MAX = 400, DIFF_OUT = 120 // search debounce, diff line caps
function splitToolsMin() { // one toolbar row, the flexible spacer may collapse
  const t = $('tools')
  if (!t || !t.getClientRects().length) return SPLIT_TOOLS_PX
  const cs = getComputedStyle(t), gap = parseFloat(cs.columnGap) || 0
  let w = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0), n = 0
  for (const c of t.children) {
    if (!c.getClientRects().length) continue
    if (!c.classList.contains('tsp')) { // the spacer may collapse to zero, its gap stays
      const s = getComputedStyle(c)
      w += layRect(c).width + (parseFloat(s.marginLeft) || 0) + (parseFloat(s.marginRight) || 0)
    }
    w += n++ ? gap : 0
  }
  return n ? Math.ceil(w) + 2 : SPLIT_TOOLS_PX
}
function splitLimits() { // % range, bounded by both toolbars in px (editor history/format, preview zoom pill)
  const total = layRect($('mid')).width
  if (!total) return { min: SPLIT_MIN, max: SPLIT_MAX }
  if (mobileLayout.matches || getComputedStyle($('pvTools')).overflowX === 'auto') return { min: 35, max: 65 } // touch toolbars adapt to their pane
  // Reserve the preview pill first: the editor can collapse its secondary tools.
  const max = Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, (total - SPLIT_PV_PX) / total * 100))
  const min = Math.max(SPLIT_MIN, Math.min(max, splitToolsMin() / total * 100))
  return { min, max }
}
function clampSplit(w) { const { min, max } = splitLimits(); return Math.max(min, Math.min(max, w)) } // fn not const: top init runs first (TDZ fix)
const AV_SIZE = 64 // avatar px
const SPLIT_MIN = 25, SPLIT_MAX = 85 // editor width in %
const SPLIT_TOOLS_PX = 540, SPLIT_PV_PX = 350 // toolbar widths that may not be undercut (preview pill incl. pop-out button)
const SPLIT_SNAP = .3 // dragging past a limit by this share of the shrinking pane, then releasing, switches to editor-only / preview-only
const ED_MIN = 10, ED_MAX = 24, ED_STEP = 1, ED_DEF = 14 // editor font
const PV_MIN = 30, PV_MAX = 400, PV_STEP = 10, PV_DEF = 100 // preview zoom (400: zoom may exceed container, preview scrolls)
const PV_SLIDER_STEP = 5 // settings slider granularity (toolbar buttons keep PV_STEP)
const UI_MIN = 50, UI_MAX = 200, UI_STEP = 5, UI_DEF = 100 // interface size in % (100 = as designed)
const SIDE_MIN = 240, SIDE_MAX = 480 // rail + slot width in px
let edSize = mobileLayout.matches ? 16 : ED_DEF, pvZoom = PV_DEF, uiScale = UI_DEF
const TAB_WIDTHS = [2, 4, 8]
let tabW = TAB_WIDTHS[0]
let wrapOn = true // F26: line wrapping; off: long lines scroll horizontally (persisted below)
try { const e = +localStorage.getItem('typst_ed'); if (e >= ED_MIN && e <= ED_MAX) edSize = e } catch (err) {}
try { const z = +localStorage.getItem('typst_pv'); if (z >= PV_MIN && z <= PV_MAX) pvZoom = z } catch (err) {}
try { const u = +localStorage.getItem('typst_ui'); if (u >= UI_MIN && u <= UI_MAX) uiScale = Math.round(u / UI_STEP) * UI_STEP } catch (err) {}
try { const t = +localStorage.getItem('typst_tab'); if (TAB_WIDTHS.includes(t)) tabW = t } catch (err) {}
try { const w = localStorage.getItem('typst_wrap'); if (w === '0' || w === '1') wrapOn = w === '1' } catch (err) {}
const saveSet = () => { lsSet('typst_ed', edSize); if (pvZoomMode === 'pct') lsSet('typst_pv', pvZoom) } // fit modes derive the zoom, they must not fake an explicit %
function layRect(el) { // rect in layout px: under CSS zoom getBoundingClientRect stays in screen px while styles and offsets live in layout px
  const r = el.getBoundingClientRect(), z = uiScale / 100
  return z === 1 ? r : { x: r.x / z, y: r.y / z, left: r.left / z, top: r.top / z, right: r.right / z, bottom: r.bottom / z, width: r.width / z, height: r.height / z }
}
function layCoords(c) { // CM coordsAtPos boxes are client (screen) coords too
  const z = uiScale / 100
  return !c || z === 1 ? c : { left: c.left / z, right: c.right / z, top: c.top / z, bottom: c.bottom / z }
}
const layW = () => innerWidth * 100 / uiScale, layH = () => innerHeight * 100 / uiScale // layout viewport size (innerWidth/Height stay screen px under CSS zoom)
function layVV() { // visual viewport in layout px, same shape the popover sites clamp against
  const vv = window.visualViewport, z = uiScale / 100
  return { w: (vv ? Math.min(innerWidth, vv.width) : innerWidth) / z, h: (vv ? Math.min(innerHeight, vv.height) : innerHeight) / z, x: (vv ? vv.offsetLeft : 0) / z, y: (vv ? vv.offsetTop : 0) / z }
}
