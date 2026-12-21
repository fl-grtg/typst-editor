// Var-driven token colors: one HighlightStyle for both modes (light/dark differ only
// via --tok-*). Prec.high beats the two highlighters baked into typstSupport
// (vendor Typst style + CM default), which were designed for light backgrounds.
// heading/strong/emphasis still fall back to the CM default; link/invalid are
// intentionally overridden here (CM default: underline-only link, #f00 invalid).
const typstTheme = HighlightStyle.define([
  { tag: tags.comment, color: 'var(--tok-comment)', fontStyle: 'italic' },
  { tag: tags.monospace, color: 'var(--tok-raw)' },
  { tag: [tags.keyword, tags.atom, tags.bool, tags.null], color: 'var(--tok-keyword)' },
  { tag: tags.number, color: 'var(--tok-number)' },
  { tag: tags.string, color: 'var(--tok-string)' },
  { tag: tags.function(tags.variableName), color: 'var(--tok-func)' },
  { tag: tags.propertyName, color: 'var(--tok-prop)' },
  { tag: tags.escape, color: 'var(--tok-math)' }, // covers Label/Ref nodes too (upstream maps them to escape)
  { tag: typstTags.mathDelimiter, color: 'var(--tok-math)' },
  { tag: typstTags.listMarker, color: 'var(--tok-marker)' },
  { tag: typstTags.interpolated, color: 'var(--tok-interp)' },
  { tag: tags.link, color: 'var(--tok-link)', textDecoration: 'underline' },
  { tag: tags.invalid, color: 'var(--tok-invalid)' },
])
const spellCode = CMV.ViewPlugin.fromClass(class {
  constructor(view) { this.marks = spellCodeMarks(view) }
  update(u) {
    if (u.viewportChanged || u.docChanged || CMV.syntaxTree(u.startState) !== CMV.syntaxTree(u.state))
      this.marks = spellCodeMarks(u.view)
  }
}, { decorations: plugin => plugin.marks })
function claimedComments() { // painted comment ranges: spell tiles inside them would split the mark, so tokens there stay unclaimed
  try { // pre-boot first build may lack the comment machinery yet
    if (typeof threads === 'undefined') return []
    const out = []
    for (const th of threads) {
      if (th.a == null || th.b == null || th.suggestion_status && th.suggestion_status !== 'pending') continue
      const r = threadEditorRange(th)
      if (r.to > r.from) out.push(r)
    }
    return out
  } catch (e) { return [] }
}
const SPELL_SKIP_NODES = new Set(['Equation', 'Math', 'Raw', 'LineComment', 'BlockComment', 'Ident', 'Hash', 'Numeric', 'String', 'Str', 'Label', 'RefMarker', 'Link', 'Escape', 'Set', 'Show', 'Let', 'Import', 'Include', 'As', 'Context', 'If', 'Else', 'For', 'While', 'In', 'Return', 'Break', 'Continue', 'And', 'Or', 'Not', 'Bool', 'None', 'Auto'])
const SPELL_SKIP_MARK = Decoration.mark({ attributes: { spellcheck: 'false', autocorrect: 'off', writingsuggestions: 'false' } })
function spellCodeMarks({ state, visibleRanges }) {
  const marks = [], claimed = claimedComments(), hasClaimed = claimed.length > 0
  // Skip tokens, not whole calls: #text[prose] and #let f() = [prose] contain ordinary text.
  for (const range of visibleRanges) CMV.syntaxTree(state).iterate({ ...range, enter(node) {
    if (SPELL_SKIP_NODES.has(node.name)) {
      const from = Math.max(range.from, node.from), to = Math.min(range.to, node.to)
      if (to > from && (!hasClaimed || !claimed.some(k => from < k.to && to > k.from))) marks.push(SPELL_SKIP_MARK.range(from, to))
      return false
    }
  } })
  return Decoration.set(marks, true)
}
const languageComp = new Compartment()
const wrapComp = new Compartment() // F26: line wrapping (settings, persisted)
const spellComp = new Compartment() // spelling/grammar content attributes (account setting)
const intelComp = new Compartment() // language intelligence extensions (occurrence highlighting)
const CM_REGISTRY_KEYS = new Set(['Mod-/', 'Alt-ArrowUp', 'Alt-ArrowDown', 'Shift-Alt-ArrowUp', 'Shift-Alt-ArrowDown', 'Shift-Mod-k'])
const cmDefaultKeymap = defaultKeymap.filter(b => !CM_REGISTRY_KEYS.has(b.key) && !CM_REGISTRY_KEYS.has(b.mac)) // the registry owns these: rebinding or clearing must really win
const cmBaseSetup = [highlightSpecialChars(), cmHistory(), drawSelection(), syntaxHighlighting(defaultHighlightStyle, { fallback: true }), keymap.of([...cmDefaultKeymap, ...historyKeymap])]
const cmExtensions = [keymap.of([ // first: highest priority before the base defaults
      { key: 'ArrowDown', run: v => { if (currentCompletions(v.state).length) return moveCompletionSelection(true)(v); return false } }, // creator call: (forward)(view), else cursor moves along
      { key: 'ArrowUp', run: v => { if (currentCompletions(v.state).length) return moveCompletionSelection(false)(v); return false } },
      { key: 'PageDown', run: moveCompletionSelection(true, 'page') },
      { key: 'PageUp', run: moveCompletionSelection(false, 'page') },
      { key: 'Escape', run: v => {
        const hadComp = closeCompletion(v)
        if (typeof sigHelpHide === 'function' && sigHelpEl) { sigHelpHide(); if (!hadComp) return true }
        if (hadComp) return true
        if (errTipEl) { errTipHide(); return true }
        return false
      } },
      { key: 'ArrowLeft', run: v => { if (currentCompletions(v.state).length) closeCompletion(v); return false } }, // box closes, cursor moves on
      { key: 'ArrowRight', run: v => { if (currentCompletions(v.state).length) closeCompletion(v); return false } },
      { key: 'Home', run: v => { if (currentCompletions(v.state).length) closeCompletion(v); return false } },
      { key: 'End', run: v => { if (currentCompletions(v.state).length) closeCompletion(v); return false } },
      { key: 'Tab', run: () => scEditorTab('tab') },
      { key: 'Shift-Tab', run: () => scEditorTab('shift+tab') }]),
    cmBaseSetup, languageComp.of(projectTypst), Prec.high(syntaxHighlighting(typstTheme)), wrapComp.of(wrapOn ? EditorView.lineWrapping : []), tabComp.of([EditorState.tabSize.of(tabW), indentUnit.of(' '.repeat(tabW))]),
    autocompletion({ defaultKeymap: false, interactionDelay: 0, activateOnTypingDelay: 15, maxRenderedOptions: 150 }),
    closeBrackets(), bracketMatching(), hoverTooltip(hoverAll),
    EditorView.decorations.of(({ state }) => {
      const errors = state.field(errLineField)
      if (!errors.size) return Decoration.none
      const quiet = []
      for (const { from, to, empty } of state.selection.ranges) {
        if (empty && !CMV.completionStatus(state)) continue
        errors.between(state.doc.lineAt(from).from, empty ? from : to - 1, (a, b) => {
          if (a === b) quiet.push(Decoration.line({ class: 'cm-quietError' }).range(a))
        })
      }
      return Decoration.set(quiet, true)
    }),
    editableComp.of(EditorView.editable.of(true)), spellComp.of([]), intelComp.of([]), hlComp.of(hlField), peerField, findField, errLineField, syncLineField, dropField,
    EditorView.scrollMargins.of(view => $('find').hidden ? null : { top: view.documentPadding.top }),
    linter(null, { tooltipFilter: diagnostics => {
      const warnings = diagnostics.filter(d => d.severity === 'warning')
      return warnings.length ? warnings : null // [] opens an empty tooltip that hides the full-line error
    } }),
    markField, lineNumbers(), foldGutter({ markerDOM: open => { const s = document.createElement('span'); s.className = 'foldMk ' + (open ? 'fold-open' : 'fold-closed'); s.title = open ? t('editor.fold') : t('editor.unfold'); s.innerHTML = open ? '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6l4.5 4.5L12.5 6"/></svg>' : '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5L10.5 8 6 12.5"/></svg>'; return s } }), // F10 fold lane right of numbers: hover-revealed chevrons, folded stays visible
    EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { overflow: 'auto' }, '.cm-content': { padding: '12px 0' } }),
    EditorView.updateListener.of(u => {
      if (window.__booted) finishPendingTab(u)
      if (u.docChanged || u.selectionSet) completeArgument(u)
      if (u.docChanged) fmtSync() // undo/redo buttons follow the history stack
      if (u.docChanged && !applying) onEdit((p, end) => u.changes.mapPos(p, end ? -1 : 1), u.changes, u.startState.doc.length) // start sticks right, end sticks left: typing before/after stays out, edits inside grow
      if (u.docChanged && window.__booted) { paintCsv(); window.paintFileExtras?.() }
      if (u.docChanged) hideLinkTip() // typing under a pinned preview invalidates it
      if (u.docChanged && findOpen) markFind(false) // recount only: typing beside an open find must not yank the cursor back to a hit
      else if (window.__booted && findOpen && u.startState.facet(EditorView.editable) !== u.state.facet(EditorView.editable)) findActions()
      if (u.docChanged) errKey = '' // re-anchor mapped marks even if the next compile reports identical positions
      if (u.docChanged || u.selectionSet || u.focusChanged || CMV.completionStatus(u.startState) !== CMV.completionStatus(u.state)) scheduleErrTip()
      if (u.docChanged || u.selectionSet || u.focusChanged) { if (typeof sigHelpSchedule === 'function') sigHelpSchedule(u.view) }
      if (u.selectionSet || u.docChanged || u.focusChanged) pushPresence()
      if (u.selectionSet) try { updCNewTip() } catch (e) {}
      if (u.docChanged && !applying) { cmSelT = Date.now(); queueSyncPvEdit() } // typing: wait for the matching preview
      else if (u.selectionSet && !u.docChanged) { cmSelT = Date.now(); queueSyncPv() }
      if (u.selectionSet || u.docChanged) try { updPos() } catch (e) {} // F24 status: Ln/Col/words follow cursor
    })]
const cm = new EditorView({ parent: $('cm'), extensions: cmExtensions })
function paintWrap() { $('cmWrap').classList.toggle('wrapOff', !wrapOn) } // scrollbar class only: never dispatch before the rest of the module has initialized
function setWrap(on) { // F26: wrapping lives in a compartment so the setting switches without a reload
  wrapOn = !!on
  lsSet('typst_wrap', wrapOn ? '1' : '0')
  paintWrap()
  cm.dispatch({ effects: wrapComp.reconfigure(wrapOn ? EditorView.lineWrapping : []) })
}
paintWrap() // persisted wrapping mode on boot (the initial extension above already honors it)
const Transaction = cm.state.update({}).constructor // vendor bundle exports no Transaction: take the class from a throwaway transaction
const NO_HIST = [Transaction.addToHistory.of(false), Transaction.remote.of(true)] // remote/programmatic text: never in own undo stack
cm.scrollDOM.addEventListener('scroll', () => {
  if (popAnchor != null) movePop()
  errTipHide() // error tooltip is error-anchored: never stale after scroll
  if (typeof sigHelpHide === 'function') sigHelpHide()
})
$('cm').addEventListener('pointermove', e => { if (e.pointerType !== 'touch') errTipMove(e) }) // full-line error tooltip: any spot on a red line, no aim needed
$('cm').addEventListener('mouseleave', errTipLeave)
$('cm').addEventListener('pointerdown', e => { if (e.pointerType === 'touch') { errTipHide(); clearClaim(); hideLinkTip() } }, { passive: true })
$('cm').addEventListener('mousedown', e => {
  if (findOpen && findI >= 0) { findI = -1; paintFind(false) } // manual click drops the current hit: all blue, typing stays where clicked
  const g = e.target.closest('.cm-lineNumbers .cm-gutterElement')
  if (g && marks.has(+g.textContent)) openLinePop(+g.textContent)
})
$('cm').addEventListener('click', e => {
  if (!cm.state.selection.main.empty) return
  const packageHit = e.target.closest('[data-package-change]')
  if (packageHit && window.changeSession) { openSessionChange(+packageHit.dataset.packageChange); return }
  const suggestion = e.target.closest('[data-suggestion-change], [data-suggestion-id]')
  if (suggestion) { openSuggestionBox(suggestion); return }
  const session = window.changeSession && !window.changeSession.original
  const hl = e.target.closest('.cm-hl') // hover tooltip too fragile to click: use position directly
  if (hl) {
    const cid = hl.getAttribute('data-comment-id')
    const p = cm.posAtCoords({ x: e.clientX, y: e.clientY }) ?? cm.posAtDOM(hl)
    const th = (cid && threads.find(t => String(t.id) === cid)) || threads.find(th => {
      const r = threadEditorRange(th)
      return th.a != null && p >= r.from && p <= r.to
    })
    const line = th && cm.state.doc.lineAt(p != null ? p : threadEditorRange(th).from).number
    if (th && session) openSessionLine(line, 't:' + th.id, [hl])
    else if (th) openPop(line, false, null, th.id)
  }
})
// #3 hover-claim: hovering any fragment of a comment thread / suggestion / package patch also lights up all its other fragments
const CLAIM_KINDS = ['data-comment-id', 'data-suggestion-id', 'data-suggestion-change', 'data-package-change']
let claimKind = null, claimId = null
function claimSet(t) {
  for (const kind of CLAIM_KINDS) {
    const n = t.closest && t.closest('[' + kind + ']')
    if (!n) continue
    return claimHighlight(kind, n.getAttribute(kind))
  }
  clearClaim()
}
function claimHighlight(kind, id) {
  if (kind === claimKind && id === claimId) return
  clearClaim()
  claimKind = kind; claimId = id
  for (const el of cm.dom.querySelectorAll('[' + kind + ']')) if (el.getAttribute(kind) === id) el.classList.add('cm-hl-claim')
  if (kind === 'data-comment-id' && typeof pvClaimComment === 'function') pvClaimComment(id)
}
function clearClaim() {
  if (claimKind == null) return
  if (claimKind === 'data-comment-id' && typeof pvClaimComment === 'function') pvClaimComment(null)
  for (const el of cm.dom.querySelectorAll('.cm-hl-claim')) el.classList.remove('cm-hl-claim')
  claimKind = claimId = null
}
cm.dom.addEventListener('pointerover', e => { if (e.pointerType !== 'touch') claimSet(e.target) })
cm.dom.addEventListener('mouseleave', clearClaim)
const URL_RE = /https?:\/\/[^\s<>"')\]]+/g
function urlAt(doc, p) { // web link at doc pos: {url, from, to} or null
  const line = doc.lineAt(p)
  URL_RE.lastIndex = 0
  let m
  while ((m = URL_RE.exec(line.text))) {
    const url = m[0].replace(/[.,;:!?)\]]+$/, '')
    const from = line.from + m.index
    if (p >= from && p <= from + url.length) return { url, from, to: from + url.length }
  }
  return null
}
function pointLink(x, y) { // url under client coords, else null
  const p = cm.posAtCoords({ x, y })
  if (p == null) return null
  const hit = urlAt(cm.state.doc, p)
  return hit && hit.url
}
function followEditorLink(e) {
  if (!e.ctrlKey && !e.metaKey) return
  const url = pointLink(e.clientX, e.clientY)
  if (url) { e.preventDefault(); window.open(url, '_blank', 'noopener'); return }
  const p = cm.posAtCoords({ x: e.clientX, y: e.clientY })
  if (p != null && window.navAvailable?.('definition') && (!activeFile || /\.typ$/i.test(activeFile))) {
    const node = CMV.syntaxTree(cm.state).resolveInner(p, -1)
    if (['Ident', 'RefMarker', 'Label', 'Str'].includes(node.name)) {
      e.preventDefault()
      projectTools('definition', '', p)
    }
  }
}
$('cm').addEventListener('click', followEditorLink)
// Apple platforms dispatch Ctrl+click as a context menu instead of a click.
$('cm').addEventListener('contextmenu', e => {
  if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && /Mac|iPad|iPhone/.test(navigator.platform)) followEditorLink(e)
})
let linkMouse = null, linkTip = null, linkShown = null, linkTimer = 0 // cursor-anchored link preview
function hideLinkTip() { clearTimeout(linkTimer); linkTimer = 0; linkShown = null; if (linkTip) { linkTip.remove(); linkTip = null } }
function showLinkTip(url, x, y) {
  if (!linkTip) {
    linkTip = el('div', 'typ-hover')
    linkTip.style.position = 'fixed'; linkTip.style.zIndex = '500'; linkTip.style.pointerEvents = 'none'
    linkTip.style.background = 'var(--card)'; linkTip.style.border = '1px solid var(--line-2)'
    linkTip.style.borderRadius = 'var(--r-md)'; linkTip.style.boxShadow = 'var(--sh-pop)'
    linkTip.style.maxWidth = '240px'; linkTip.style.padding = '4px 9px'; linkTip.style.fontSize = '12px'
    linkTip.style.whiteSpace = 'nowrap'; linkTip.style.overflow = 'hidden'; linkTip.style.textOverflow = 'ellipsis'
    document.body.appendChild(linkTip)
  }
  linkTip.textContent = url.length > 60 ? url.slice(0, 60) + '…' : url
  const w = linkTip.offsetWidth || 240
  linkTip.style.left = Math.max(8, Math.min(x - w / 2, innerWidth - w - 8)) + 'px'
  linkTip.style.top = Math.max(8, y - (linkTip.offsetHeight || 32) - 10) + 'px'
}
function linkHoverMove(e) { // preview after short delay, pinned above cursor until the link range is left
  if (e.ctrlKey || e.metaKey || $('pop').style.display !== 'none') { hideLinkTip(); return } // an open card owns the view
  const p = cm.posAtCoords({ x: e.clientX, y: e.clientY })
  const hit = p == null ? null : urlAt(cm.state.doc, p)
  if (!hit) { hideLinkTip(); return }
  if (linkShown && p >= linkShown.from && p <= linkShown.to) return
  hideLinkTip()
  const x = e.clientX, y = e.clientY
  linkTimer = setTimeout(() => { linkTimer = 0; linkShown = { from: hit.from, to: hit.to }; showLinkTip(hit.url, x, y) }, 400)
}
function linkCursor(e) { // finger cursor only over links while ctrl/cmd is held
  cm.contentDOM.style.cursor = (pointLink(e.clientX, e.clientY) && (e.ctrlKey || e.metaKey)) ? 'pointer' : ''
}
$('cm').addEventListener('pointermove', e => { if (e.pointerType === 'touch') return; linkMouse = { x: e.clientX, y: e.clientY }; linkHoverMove(e); linkCursor(e) })
$('cm').addEventListener('mouseleave', () => { linkMouse = null; hideLinkTip(); cm.contentDOM.style.cursor = '' })
$('cm').addEventListener('mousedown', () => { hideLinkTip(); cm.contentDOM.style.cursor = '' })
cm.scrollDOM.addEventListener('scroll', () => { linkMouse = null; hideLinkTip(); cm.contentDOM.style.cursor = '' })
addEventListener('keydown', e => { // ctrl pressed: hide preview, finger without moving the mouse
  if ((e.key === 'Control' || e.key === 'Meta') && linkMouse) { hideLinkTip(); linkCursor({ clientX: linkMouse.x, clientY: linkMouse.y, ctrlKey: e.key === 'Control', metaKey: e.key === 'Meta' }) }
})
addEventListener('keyup', e => { if (e.key === 'Control' || e.key === 'Meta') cm.contentDOM.style.cursor = '' })
addEventListener('blur', () => { hideLinkTip(); cm.contentDOM.style.cursor = '' })
const getT = () => cm.state.doc.toString()
const editMode = on => [EditorView.editable.of(on), EditorState.readOnly.of(!on)]
const setT = (v, preserveView = false) => { // a new text buffer also needs a fresh undo stack
  if (typeof cancelSyncPv === 'function') cancelSyncPv() // the old tab could still receive input while the new one loaded
  const mode = cm.state.facet(EditorView.editable)
  let selection, scroll
  if (preserveView) {
    const old = getT(), span = diffSpan(old, v)
    const changes = cm.state.changes({ from: span.a, to: old.length - span.b, insert: v.slice(span.a, v.length - span.b) })
    selection = cm.state.selection.map(changes)
    scroll = cm.scrollSnapshot().map(changes)
  }
  applying = true
  try {
    errKey = ''
    cm.setState(EditorState.create({ doc: v, selection, extensions: cmExtensions }))
    marks = new Set(); markStyle = '' // a fresh state carries no gutter markers
    cm.dispatch({ effects: [editableComp.reconfigure(editMode(mode)), tabComp.reconfigure([EditorState.tabSize.of(tabW), indentUnit.of(' '.repeat(tabW))]), wrapComp.reconfigure(wrapOn ? EditorView.lineWrapping : []), ...(scroll ? [scroll] : [])] })
    if (window.__booted && findOpen) markFind(false)
  } finally { applying = false }
  if (window.__booted) { paintCsv(); applySpell(); window.paintFileExtras?.(); try { updPos() } catch (e) {} } // status follows the new buffer
}
function onEdit(mapPos, changes, oldLen) {
  queueContentRefresh()
  if (window.changeSession) { sessionRecord(changes, oldLen); return }
  if (window.suggestionDraft) { recordSuggestionEdit(changes, oldLen); return }
  if (window.suggestionPopup) closePop(true)
  gutter()
  if (tplName) { queueTplSave(); return } // template: save directly, no sync/render
  if (docRole === 'reviewer' || !ytext) return
  if (typeof queuePaintOutline === 'function') queuePaintOutline(); else paintOutline()
  if (activeFile && liveTab(activeFile)) { // live module file: its own room carries the text
    fileLocal(changes, oldLen); tabLive()
    if (mainThreads !== null && mapPos) { mapThreads(mapPos, true, oldLen, changes && (fn => changes.iterChangedRanges(fn))); reanchor(); if (threads.length) refreshHl() }
    return
  }
  if (activeFile) { queueFileSave(); tabLive(); return } // file/template tab: only that text + preview, no Yjs
  pushLocal(changes, oldLen); queueRender(); queueSave()
  if (mapPos) mapThreads(mapPos, true, oldLen, changes && (fn => changes.iterChangedRanges(fn)))
  reanchor()
  if (threads.length) refreshHl()
}
let anchorT = 0
const anchorDirty = new Map()
function dirtyAnchor(th, previousRange) {
  if (th.suggestion_status === 'pending' || (previousRange === undefined && th.username && th.username !== user)) return
  const key = JSON.stringify([user, docId, th.id])
  const s = anchorDirty.get(key) || { doc: docId, user, id: th.id }
  if (s.move?.previous_range !== undefined) previousRange = s.move.previous_range
  s.move = { anchor: th.anchor }
  if (previousRange !== undefined) {
    Object.assign(s.move, { anchor_range: th.anchor_range, previous_range: previousRange })
    th._rangeWrite = s
  }
  anchorDirty.set(key, s)
  clearTimeout(anchorT)
  anchorT = setTimeout(flushAnchors, previousRange !== undefined ? 0 : SAVE_MS)
}
function flushAnchors() {
  if (navigator.onLine === false || window.offlineCopy) return
  for (const [key, s] of anchorDirty) {
    if (s.busy || !s.doc || s.user !== user) continue
    s.busy = true
    const done = () => {
      if (s.move !== s.sent) return
      // GETs started before this reply may still carry the previous Yjs range.
      s.through = commentsSeq
      anchorDirty.delete(key)
    }
    // A lost response may mean A -> B committed. Replay it unchanged before B -> C.
    s.sent ??= s.move
    api('POST', `/api/docs/${s.doc}/comments/${s.id}/anchor`, s.sent).then(() => {
      done()
      if (s.move !== s.sent && s.sent.anchor_range) s.move.previous_range = s.sent.anchor_range
      s.sent = null
    }).catch(e => {
      if ([400, 403, 404, 422].includes(e.status)) {
        done()
        s.sent = null
      }
      console.warn('anchor save failed', e)
    }).finally(() => {
      s.busy = false
      if (!s.sent && anchorDirty.get(key) === s) flushAnchors()
    })
  }
}
function commentReplacement(changes, from, to) {
  let replacement
  changes?.((a, b, start, end) => {
    if (a < b && start < end && a < to && b > from) {
      replacement = replacement ? { from: replacement.from, to: end } : { from: start, to: end }
    }
  })
  return replacement
}
function mapThreads(mapPos, paint = true, fromLen, changes) {
  if (!threads.length) return
  const t = (activeFile && mainThreads === null) || window.suggestionDraft || window.changeSession ? shadow : getT()
  const len = fromLen ?? t.length
  for (const th of threads) {
    if (th.package_id || th.a == null || th.b == null) continue
    const collapsed = th.a === th.b
    let ra = Math.max(0, Math.min(t.length, mapPos(Math.min(th.a, len), false)))
    let rb = Math.max(0, Math.min(t.length, mapPos(Math.min(th.b, len), true)))
    const quoted = !th.suggestion_status && !!(th.anchor_quote ?? th.quote)
    let previousRange
    if (quoted && !collapsed) {
      const replacement = commentReplacement(changes, th.a, th.b)
      if (replacement) {
        ra = Math.min(ra, replacement.from); rb = Math.max(rb, replacement.to)
        const match = containedCommentQuote(t, th, ra, rb)
        if (match) { ra = match.from; rb = match.to }
        const resolved = th.anchor_range && resolveCommentRange(th.anchor_range)
        if (resolved?.from !== ra || resolved?.to !== rb) {
          const range = saveCommentRange(ra, rb)
          if (range) { previousRange = th.anchor_range ?? null; th.anchor_range = range }
        }
      }
    }
    if (collapsed) {
      if (quoted) { th.a = th.b = null; th._deleted = true; continue }
      th.a = th.b = ra // collapsed range never balloons onto newly typed text
    } else if (rb <= ra) {
      if (quoted) {
        th.a = th.b = null; th._deleted = true // commented text deleted: drop highlight so later typing at that spot never resurrects it
        const line = t.slice(0, ra).split('\n').length
        if (line !== th.anchor) { th.anchor = line; dirtyAnchor(th) }
        continue
      }
      th.a = th.b = ra
    } else {
      th.a = ra; th.b = rb; th._deleted = false
    }
    if ((th.b > th.a || !quoted) && th.suggestion_status !== 'pending') {
      const line = t.slice(0, th.a).split('\n').length
      if (line !== th.anchor || previousRange !== undefined) { th.anchor = line; dirtyAnchor(th, previousRange) }
    }
  }
  if (!paint) return
  gutter(); refreshHl()
  if (popAnchor != null) movePop()
}
function initRanges() { // ranges from quote (once; then mapping keeps them alive)
  let changed = false
  let liveText
  for (const th of threads) {
    if (th.a != null) continue
    const live = th.anchor_range && resolveCommentRange(th.anchor_range)
    if (live) {
      if (live.from < live.to) {
        liveText ??= commentY().ytext.toString()
        const range = containedCommentQuote(liveText, th, live.from, live.to) || live
        th.a = range.from; th.b = range.to; th._deleted = false; changed = true
        if (range !== live && !th.package_id && (th.username === user || docRole === 'owner' || docRole === 'editor')) {
          const previous = th.anchor_range
          th.anchor_range = saveCommentRange(th.a, th.b)
          th.anchor = liveText.slice(0, th.a).split('\n').length
          dirtyAnchor(th, previous)
        }
      } else th._deleted = true
      continue
    }
    if (th._deleted) continue
    const s = window.changeSession
    const src = th.package_id || !(window.suggestionDraft || s) ? getT() : shadow
    if (th.package_id && th.anchor_quote === '' && th.quote) {
      const file = s?.files.get(sessionKey(sessionCurrent()))
      const matches = file && sessionChangeRanges(file).filter(r => !r.next && r.old.startsWith(th.quote) && lineOf(r.a) === th.anchor)
      if (matches?.length === 1) { th.a = th.b = matches[0].a; changed = true }
      continue
    }
    if (!src) continue
    const pending = th.suggestion_status === 'pending'
    const quote = pending ? th.suggestion_old : th.anchor_quote ?? th.quote
    const i = pending ? pendingSuggestionPos(src, th) : quote ? exactQuotePos(src, quote, th.anchor) : -1
    if (i >= 0) { th.a = i; th.b = Math.min(src.length, i + quote.length); changed = true }
    else if (!quote || pending) { // empty pending old (legacy) or quoteless comment: anchor line, same fallback as reanchor
      th.a = posOfLine(src, th.anchor)
      th.b = th.a + src.slice(th.a).split('\n')[0].length
      if (pending) th.conflict = true
      changed = true
    }
  }
  return changed
}

// A block replacement can swallow several comments. Recover only an intact,
// unambiguous quote inside its own range, never a copy elsewhere in the document.
function containedCommentQuote(text, th, from, to) {
  const quote = th.anchor_quote ?? th.quote
  if (!quote || th.suggestion_status || quote.length >= 500 || to - from <= quote.length) return
  const block = text.slice(from, to), at = block.indexOf(quote)
  if (at < 0 || at !== block.lastIndexOf(quote)) return
  if (!block.slice(0, at).includes('\n') && !block.slice(at + quote.length).includes('\n')) return
  return { from: from + at, to: from + at + quote.length }
}

function pendingSuggestionPos(text, th) {
  const old = th.suggestion_old
  if (!old) return old === '' && !text && !th.quote ? 0 : -1
  const at = text.indexOf(old)
  return at >= 0 && text.indexOf(old, at + old.length) < 0 ? at : -1
}

function commentY() { // the Y text comment ranges are relative to: the document's, or the live module's
  if (mainThreads !== null) return fileLive?.synced ? fileLive : null
  return synced && ytext ? { ydoc, ytext } : null
}
function saveCommentRange(from, to) {
  const y = commentY()
  if (!y || to <= from) return null
  const encode = (pos, assoc) => btoa(String.fromCharCode(...Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(y.ytext, pos, assoc))))
  return encode(from, 1) + '.' + encode(to, -1)
}

function resolveCommentRange(encoded) {
  const y = commentY()
  if (!y) return null
  try {
    const [start, end] = encoded.split('.').map(part => Y.createAbsolutePositionFromRelativePosition(
      Y.decodeRelativePosition(Uint8Array.from(atob(part), ch => ch.charCodeAt(0))), y.ydoc))
    if (start?.type === y.ytext && end?.type === y.ytext) return { from: start.index, to: end.index }
  } catch (e) { /* Invalid or old range: fall back to the saved quote. */ }
  return null
}
