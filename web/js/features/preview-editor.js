async function pvOpenSource(key, stillCurrent) {
  if (window.suggestionDraft || key.startsWith('@doc/')) return false // never leave a draft or open a different document
  const doc = docId, epoch = openN, session = window.changeSession
  const current = () => doc === docId && epoch === openN && session === window.changeSession
    && !window.suggestionDraft && stillCurrent() && !pvHasCommentDraft()
  const source = pvSrcList().find(s => s.key === key)?.text
  if (source == null || !current()) return false
  try { if (!await switchTab(key, false, false, current)) return false } catch (e) { return false }
  if (key !== activeFile || !current()) return false
  cancelSyncPv() // tabRestoreState selected the old cursor and queued a follow
  const seq = tabSeq
  await new Promise(requestAnimationFrame) // let the tab restore its scroll before revealing the latest range
  return seq === tabSeq && key === activeFile && current() && source === getT()
}

// Mirror a paper selection without taking the browser selection away from the preview.
function pvSelectSource({ key, from, to }, backwards) {
  if (!docId || tplName || key !== activeFile || pvHasCommentDraft()) return false
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > cm.state.doc.length) return false
  if ($('cmWrap').hidden) {
    if (/\.bib$/i.test(key)) bibSwitch.click()
    else if (/\.(csv|tsv)$/i.test(key)) gridSwitch.click()
  }
  cancelSyncPv(); cancelSyncEd(); leadBy('pv')
  smoothStop($('preview')); smoothStop(cm.scrollDOM)
  pvSetSelection(backwards ? { anchor: to, head: from } : { anchor: from, head: to })
  return true
}

function pvSetSelection(selection) {
  const skip = syncSkip
  syncSkip = true
  try {
    // drawSelection paints unfocused ranges too. Only reveal it when the editor is visible.
    cm.dispatch({ selection, scrollIntoView: selection.head != null && !!cm.scrollDOM.clientHeight })
  } finally { syncSkip = skip }
}

function pvHasCommentDraft() {
  if (popAnchor == null) return false
  const fields = [...$('pop').querySelectorAll('input,textarea,[data-comment-input]')]
  return fields.some(i => i.value.trim()) || [...popDrafts.keys()].some(id => !fields.some(i => i.id === id))
}

function pvCanComment(range) {
  if (!range || !docId || tplName || commentsReadOnly() || range.key !== activeFile || pvHasCommentDraft()) return false
  if (activeFile && (mainThreads === null || !liveTab(activeFile) || !fileCommentsOk())) return false
  const m = cm.state.selection.main
  if (m.empty || m.from !== range.from || m.to !== range.to) return false
  // Proposals reload by line and quote, without a Yjs relative position.
  if (window.changeSession && !window.changeSession.original) {
    const line = cm.state.doc.lineAt(m.from), quote = cm.state.sliceDoc(m.from, m.to)
    if (quote.length > 500 || getT().indexOf(quote, line.from) !== m.from) return false
  }
  // A proposal's original is a snapshot. Its mapped live range may now
  // contain replacement text rather than the passage shown on paper.
  if (window.changeSession?.original || window.suggestionDraft) {
    return shadow.slice(editorToSource(m.from), editorToSource(m.to, true)) === cm.state.sliceDoc(m.from, m.to)
  }
  return true
}

function pvCommentSelection(range, rect, quote) {
  if (!rect || !pvCanComment(range)) return false
  openPop(cm.state.doc.lineAt(range.from).number, true, null, null, rect, quote)
  return true
}

function pvPlaceComment(pop) {
  const r = pop._previewRect, pv = $('preview').getBoundingClientRect()
  pop.style.visibility = ''
  pop.style.maxHeight = Math.min(360, innerHeight - 16) + 'px'
  const w = pop.offsetWidth, h = pop.offsetHeight
  const left = Math.max(8, Math.min(pv.left + 8, innerWidth - w - 8))
  const top = r.bottom + 8 + h <= innerHeight - 8 ? r.bottom + 8 : r.top - h - 8
  pop.style.left = Math.max(left, Math.min(r.left, innerWidth - w - 8)) + 'px'
  pop.style.top = Math.max(8, Math.min(top, innerHeight - h - 8)) + 'px'
}

// Highlight open discussions in the active source without wrapping or
// splitting text nodes (which would invalidate a native selection).
let pvCommentTimer = 0
const pvCommentIds = new WeakMap()
let pvMarkedNodes = new WeakMap()
function pvClaimComment(id) {
  const marks = CSS.highlights?.get('pv-comments')
  if (!id || !marks?.size) return CSS.highlights?.delete('pv-comment-hover')
  const hover = new Highlight()
  for (const r of marks) if (String(pvCommentIds.get(r)) === id) hover.add(r)
  CSS.highlights.set('pv-comment-hover', hover)
}
function pvRevealComment(th) {
  // Never reopen the card: it may contain an unsent reply.
  if (th.a == null) return toast(t('comments.detached'))
  const { from, to } = threadEditorRange(th)
  if (cm.scrollDOM.clientHeight) {
    cm.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true })
    cancelSyncPv()
  }
  if (!pvPaperMatches() || pvTextDone.includes(false)) return toast(t('preview.stillLoading'))
  const pop = $('pop')
  for (const r of CSS.highlights?.get('pv-comments') || []) {
    if (pvCommentIds.get(r) !== th.id || !r.startContainer.isConnected) continue
    r.startContainer.parentElement.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    pop._previewRect = r.getBoundingClientRect()
    movePop()
    return
  }
  // Evicted pages have no DOM ranges. The sync index still has their coordinates.
  const hit = smHitAt(from), slot = hit && pvSlots[hit.pi]
  if (!slot) return toast(t('comments.detached'))
  const height = +slot.dataset.w * +slot.dataset.r
  pvGotoTarget({ page: hit.pi, top: height * (1 - hit.it.y / hit.it.vh) })
}
function pvQueueComments() {
  if (!CSS.highlights) return
  pvHideCommentHover()
  clearTimeout(pvCommentTimer)
  pvCommentTimer = 0
  if (!threads.length || window.suggestionDraft || window.changeSession || (activeFile && mainThreads === null)) {
    CSS.highlights.delete('pv-comments')
    return
  }
  // A burst of edits, indexing, or scrolling should only paint the settled view.
  pvCommentTimer = setTimeout(async () => {
    const timer = pvCommentTimer, paper = pvTexts
    await pvIndexing
    if (timer !== pvCommentTimer || paper !== pvTexts || !docId || tplName || !$('preview').querySelector('.pvTextLayer')) return
    if (pvTextDone.includes(false) || !pvPaperMatches()) { CSS.highlights.delete('pv-comments'); return }
    const marks = new Highlight()
    pvMarkedNodes = new WeakMap()
    let map
    for (const th of threads) {
      if (th.resolved || th.suggestion_status || !th.quote || th.a == null || th.b <= th.a) continue
      map ??= smMap()
      pvMarkThread(marks, th, map)
    }
    CSS.highlights.set('pv-comments', marks)
  }, 250)
}
function pvMarkThread(marks, th, M) {
  const si = M.srcs.findIndex(s => s.key === activeFile)
  if (si < 0) return
  const { from, to } = threadEditorRange(th), words = M.byPos[si]
  let lo = 0, hi = words.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (words[mid][0] <= from) lo = mid + 1; else hi = mid }
  const spans = new Map()
  for (let j = Math.max(0, lo - 1); j < words.length && words[j][0] < to; j++) {
    const ti = words[j][1], token = M.toks[ti], slot = pvSlots[token.pi]
    if (token.link || !slot?.dataset.done || pvAmbiguous(M, ti)) continue
    const map = M.srcs[si].words[M.own[ti].wi].map
    for (let k = 0; k < map.length; k++) {
      if (map[k] < from || map[k] >= to) continue
      const ii = token.li[k], key = token.pi + ':' + ii
      if (!spans.has(key)) spans.set(key, { slot, ii, start: token.lo[k] })
      spans.get(key).end = token.lo[k]
    }
  }
  for (const { slot, ii, start, end } of spans.values()) {
    const node = slot.querySelector(`.pvTextLayer [data-run="${ii}"]`)?.firstChild
    if (!node) continue
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, srcAfter(node.data, end))
    pvCommentIds.set(range, th.id)
    if (!pvMarkedNodes.has(node)) pvMarkedNodes.set(node, [])
    pvMarkedNodes.get(node).push(range)
    marks.add(range)
  }
}
function pvMarkAt(e) {
  if (!pvMarkedNodes.has(e.target.firstChild) || !CSS.highlights?.has('pv-comments') || pvSelectionRange() || pvHasCommentDraft()) return
  const caret = pvTextCaret(e.clientX, e.clientY)
  if (!caret) return
  const ranges = pvMarkedNodes.get(caret.node)?.filter(r => r.isPointInRange(caret.node, caret.offset))
  if (!ranges?.length || !pvPaperMatches()) return
  const list = ranges.map(r => threads.find(t => t.id === pvCommentIds.get(r))).filter(t => t && !t.resolved && t.a != null && t.b > t.a)
  if (list.length) return { th: list[0], list, r: ranges[0] }
}
function pvOpenMark(e) {
  const hit = pvMarkAt(e)
  if (hit) return pvShowThread(hit)
}
function pvShowThread({ th, r }) {
  pvHideCommentHover()
  if (!r.startContainer.isConnected || !threads.includes(th) || th.resolved || pvHasCommentDraft() || !pvPaperMatches()) return false
  openPop(cm.state.doc.lineAt(threadEditorRange(th).from).number, false, null, th.id, r.getBoundingClientRect())
  return true
}

let pvHoverMark = null, pvHoverTimer, pvLeaveTimer, pvHoverCard
function pvHideCommentHover() {
  if (!pvHoverMark) return
  clearTimeout(pvHoverTimer)
  clearTimeout(pvLeaveTimer)
  pvLeaveTimer = 0
  pvHoverMark.r.startContainer.parentElement?.classList.remove('pvCommentHit')
  if (claimKind === 'data-comment-id' && claimId === String(pvHoverMark.th.id)) clearClaim()
  pvHoverCard?.remove()
  pvHoverMark = pvHoverCard = null
}
function pvLeaveComment() {
  if (!pvHoverMark || pvLeaveTimer) return
  if (!pvHoverCard) return pvHideCommentHover()
  // Allow the pointer to cross the gap between the highlight and the card.
  pvLeaveTimer = setTimeout(pvHideCommentHover, 180)
}
function pvHoverComment(e) {
  if (e.pointerType === 'touch' || e.buttons || popAnchor != null) return pvHideCommentHover()
  const hit = pvMarkAt(e)
  if (!hit) return pvLeaveComment()
  clearTimeout(pvLeaveTimer)
  pvLeaveTimer = 0
  if (hit.r === pvHoverMark?.r) return
  pvHideCommentHover()
  pvHoverMark = hit
  hit.r.startContainer.parentElement.classList.add('pvCommentHit')
  claimHighlight('data-comment-id', String(hit.th.id))
  pvHoverTimer = setTimeout(() => {
    if (popAnchor != null || !hit.r.startContainer.isConnected || !pvPaperMatches()) return pvHideCommentHover()
    const tip = pvHoverCard = commentHoverCard(hit.list, () => pvShowThread(hit))
    tip.id = 'pvCommentHover'
    tip.onpointerenter = () => { clearTimeout(pvLeaveTimer); pvLeaveTimer = 0 }
    tip.onpointerleave = pvLeaveComment
    tip._previewRect = hit.r.getBoundingClientRect()
    document.body.append(tip)
    pvPlaceComment(tip)
  }, 300)
}
