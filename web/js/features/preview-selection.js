// The canvas stays responsible for all ink. Build selectable runs from the
// existing sync index only after paint, and only inside the raster window.
const pvTextPending = new WeakSet()
const PV_MEASURE_EM = 100
let pvMeasure = null
function pvQueueText(slot) {
  if (pvTextPending.has(slot) || slot.querySelector('.pvTextLayer')) return
  pvTextPending.add(slot)
  const paint = () => {
    pvTextPending.delete(slot)
    if (slot.isConnected && pvNear.has(slot)) pvPaintText(slot)
  }
  if (window.requestIdleCallback) requestIdleCallback(paint, { timeout: 160 })
  else setTimeout(paint, 0)
}
function pvReleaseText(slot) {
  pvPinnedText.delete(slot)
  if (!slot.isConnected || slot.dataset.done) return
  const layer = slot.querySelector('.pvTextLayer')
  if (!layer) return
  const sel = getSelection()
  if (!sel?.isCollapsed && (layer.contains(sel?.anchorNode) || layer.contains(sel?.focusNode))) {
    pvPinnedText.add(slot)
    return
  }
  layer.remove()
  pvQueueComments()
}
function pvPaintText(slot) {
  if (!slot.dataset.done || slot.querySelector('.pvTextLayer')) return
  const pi = +slot.dataset.page - 1, items = pvTexts[pi]
  if (!items?.length || pvSlots[pi] !== slot) return
  if (!pvMeasure) {
    pvMeasure = document.createElement('canvas').getContext('2d')
    pvMeasure.font = `${PV_MEASURE_EM}px serif`
  }
  const layer = el('div', 'pvTextLayer')
  let prev = null
  items.forEach((it, ii) => {
    if (!it.s.trim() || !it.w || !it.h) return
    // Give a drag starting just before the first glyph a selectable target.
    const lineStart = !prev || !smRow(prev, it)
    prev = it
    const span = el('span', lineStart ? 'pvLineStart' : null, it.s)
    span.dataset.run = ii
    if (it.dir === 'rtl') span.dir = 'rtl'
    const width = pvMeasure.measureText(it.s).width
    span.style.left = it.x0 / it.vw * 100 + '%'
    span.style.top = it.y0 / it.vh * 100 + '%'
    span.style.fontSize = it.h / it.vw * 100 + 'cqw'
    span.style.transform = `rotate(${it.ang}rad) translateY(-82%) scaleX(${it.w * PV_MEASURE_EM / (width || 1) / it.h})` + (lineStart ? ' translateX(-.3em)' : '')
    layer.append(span)
  })
  slot.firstChild.after(layer) // links keep their native hit targets above text
  pvQueueComments()
}
function pvSelectionPoint(node, offset, end = false) {
  // A selection ending in the gap between pages can stop before a span
  // rather than at offset zero in its text node.
  if (node === $('preview') || node?.classList?.contains('pvPage')) {
    let pi = offset - Number(end)
    if (node !== $('preview')) {
      pi = +node.dataset.page - 1
      if (pvSlots[pi] !== node) return null
      const layer = node.querySelector('.pvTextLayer')
      const after = layer ? offset > Array.prototype.indexOf.call(node.children, layer) : offset > 0
      pi += Number(after) - Number(end)
    }
    for (; pvSlots[pi]; pi += end ? -1 : 1) {
      const items = pvTexts[pi]
      if (!pvTextDone[pi]) return null
      if (!items?.length) continue
      const ii = end ? items.length - 1 : 0
      return { pi, ii, offset: end ? items[ii].s.length : 0 }
    }
    return null
  }
  if (node?.classList?.contains('pvTextLayer')) {
    const after = offset > 0 && (end || offset === node.children.length)
    node = node.children[offset - Number(after)]
    offset = after ? 1 : 0
  }
  const span = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node
  if (!span?.parentElement?.classList.contains('pvTextLayer')) return null
  if (span === node) offset = offset ? span.textContent.length : 0
  const slot = span.closest('.pvPage'), pi = +slot.dataset.page - 1
  return pvSlots[pi] === slot ? { pi, ii: +span.dataset.run, offset } : null
}
function pvSelectionRange() {
  const sel = getSelection()
  if (!sel?.rangeCount || sel.isCollapsed) return null
  const r = sel.getRangeAt(0)
  const start = pvSelectionPoint(r.startContainer, r.startOffset)
  const end = pvSelectionPoint(r.endContainer, r.endOffset, true)
  if (!start || !end || (end.pi - start.pi || end.ii - start.ii || end.offset - start.offset) <= 0) return null
  return { start, end, r, backwards: sel.anchorNode === r.endContainer && sel.anchorOffset === r.endOffset }
}
function pvSameSelection(pick, next = pvSelectionRange()) {
  // Native handles can move either endpoint without replacing the Range.
  const same = (a, b) => a.pi === b.pi && a.ii === b.ii && a.offset === b.offset
  return !!pick && !!next && pick.r === next.r && pick.backwards === next.backwards && same(pick.start, next.start) && same(pick.end, next.end)
}
function pvTextCaret(x, y) {
  const caret = document.caretPositionFromPoint?.(x, y) || document.caretRangeFromPoint?.(x, y)
  return caret && { node: caret.offsetNode || caret.startContainer, offset: caret.offset ?? caret.startOffset }
}
// A drag can start or end just outside a run. The canvas has no native
// caret, so snap to the nearest line edge, not to another page or column.
function pvDragCaret(e) {
  const { target, clientX: x, clientY: y } = e
  if (!target.isConnected) return
  if (target.closest('.pvTextLayer')) {
    const caret = pvTextCaret(x, y)
    if (caret && pvSelectionPoint(caret.node, caret.offset)) return caret
  }
  if (target.tagName !== 'CANVAS') return
  const slot = target.closest('.pvPage')
  if (!slot) return
  const pi = +slot.dataset.page - 1, items = pvTexts[pi], rect = slot.getBoundingClientRect()
  if (!items?.length || !rect.width || !rect.height) return
  const px = (x - rect.left) * items[0].vw / rect.width, py = (y - rect.top) * items[0].vh / rect.height
  if (pvImgs[pi]?.some(b => px >= b.x0 && px < b.x1 && py >= b.y0 && py < b.y1
    && (b.w < b.vw * .98 || b.h < b.vh * .98))) return
  let ii = -1, distance = Infinity
  items.forEach((it, i) => {
    if (it.rot || !it.s.trim() || Math.abs(py - it.y) > it.h) return
    const d = Math.abs(py - it.y) + Math.max(it.x0 - px, px - it.x0 - it.w, 0)
    if (d < distance) { ii = i; distance = d }
  })
  const node = slot.querySelector(`.pvTextLayer [data-run="${ii}"]`)?.firstChild
  if (node) return { node, offset: (px < items[ii].x) !== (items[ii].dir === 'rtl') ? 0 : node.length }
}
function pvHoldWord(span, x, y) {
  // Native selection handles take precedence. Some touch browsers only
  // synthesize a click on release, even after a stationary long press.
  if (!span.isConnected || pvSelectionRange()) return
  const caret = pvTextCaret(x, y), node = span.firstChild
  if (caret?.node !== node) return
  const offset = Math.min(caret.offset, node.length - 1)
  const word = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(node.data).containing(offset)
  if (!word?.isWordLike) return
  getSelection().setBaseAndExtent(node, word.index, node, word.index + word.segment.length)
  return true
}
function pvSelectedText({ start, end }) {
  // Browser plain text puts a newline between *every* absolutely positioned
  // span. Use the paper geometry instead, including intermediate evicted pages.
  let text = ''
  for (let pi = start.pi; pi <= end.pi; pi++) {
    const items = pvTexts[pi]
    if (!pvTextDone[pi] || !items) return null
    let prev = null
    for (let ii = pi === start.pi ? start.ii : 0; ii < items.length; ii++) {
      const it = items[ii], last = pi === end.pi && ii === end.ii
      const part = it.s.slice(pi === start.pi && ii === start.ii ? start.offset : 0, last ? end.offset : undefined)
      if (part) {
        if (text && (!prev || !smRow(prev, it))) text = text.endsWith('\u00ad') ? text.slice(0, -1) : text + '\n'
        else if (prev && !smGlue(prev, it) && !/\s$/.test(text) && !/^\s/.test(part)) text += ' '
        text += part
        prev = it
      }
      if (last) break
    }
  }
  return text
}

;(function () {
  const pv = $('preview'), bar = el('div'), copy = icoBtn('ibtn', ICO_DUP), comment = el('button', 'ibtn')
  bar.id = 'pvSelection'
  copy.id = 'pvCopy'
  comment.id = 'pvComment'
  comment.append($('cNew').querySelector('svg').cloneNode(true))
  bar.append(copy, comment)
  bar.hidden = true
  pv.after(bar)
  let active = null, opening = null, dragging = null, frame = 0, hold = 0, held = false, finger = null
  const resize = new ResizeObserver(schedule)
  function reset() {
    resize.disconnect()
    active = opening = null
    bar.hidden = true
  }
  function place() {
    if (dragging) return
    if (!active || !active.r.startContainer.isConnected) return reset()
    if (!active.observed) {
      resize.disconnect()
      resize.observe(pv)
      resize.observe(pvSlots[active.start.pi]) // zoom resizes the page, not the preview pane
      active.observed = true
    }
    const rect = active.r.getBoundingClientRect(), view = pv.getBoundingClientRect()
    bar.hidden = rect.bottom < view.top || rect.top > view.bottom || rect.right < view.left || rect.left > view.right || !view.height
    if (bar.hidden) return
    comment.hidden = !active.mirrored || !pvCanComment(active.source) || !pvPaperMatches()
    const touch = matchMedia('(pointer: coarse)').matches
    const limit = view.bottom - bar.offsetHeight - 4
    // Keep the actions in the page margin when possible, off the surrounding lines.
    const edge = pvSlots[active.start.pi].getBoundingClientRect().right
    const margin = Math.min(edge - bar.offsetWidth / 2, view.right - bar.offsetWidth - 12)
    if (!touch && margin >= rect.right + 4) {
      bar.style.left = margin + 'px'
      bar.style.top = Math.max(view.top + 4, Math.min((rect.top + rect.bottom - bar.offsetHeight) / 2, limit)) + 'px'
      return
    }
    const x = (Math.max(view.left, rect.left) + Math.min(view.right, rect.right) - bar.offsetWidth) / 2
    const above = rect.top - bar.offsetHeight - 8
    bar.style.left = Math.max(view.left + 4, Math.min(x, view.right - bar.offsetWidth - 4)) + 'px'
    const below = rect.bottom + (touch ? 24 : 8)
    bar.style.top = (above >= view.top && (!touch || below > limit) ? above : Math.min(below, limit)) + 'px'
  }
  function snapMargin(down, e) {
    if (!down.caret?.node.isConnected || (!down.canvas && e.target.tagName !== 'CANVAS')
      || Math.hypot(e.clientX + pv.scrollLeft - down.x, e.clientY + pv.scrollTop - down.y) <= 5) return
    const b = pvDragCaret(e), sel = getSelection()
    if (b && (sel.anchorNode !== down.caret.node || sel.anchorOffset !== down.caret.offset || sel.focusNode !== b.node || sel.focusOffset !== b.offset)) {
      sel.setBaseAndExtent(down.caret.node, down.caret.offset, b.node, b.offset)
    }
  }
  function clearMirror(pick) {
    // Never leave a partial selection in the editor when the drag crosses files.
    if (pick?.mirrored && pick.mirrored === cm.state.selection.main) pvSetSelection({ anchor: pick.mirrored.anchor })
  }
  const current = () => active && (syncOn || document.body.classList.contains('read')) && pvSameSelection(active) && pvPaperMatches()
  async function update() {
    frame = 0
    if (dragging?.move) snapMargin(dragging, dragging.move)
    const pick = pvSelectionRange()
    if (!pick || window.Present?.isOn()) {
      if (dragging) clearMirror(active)
      return reset()
    }
    if (pvSameSelection(active, pick)) return place()
    ++pvJumpSeq // even a copy-only selection supersedes a pending preview jump
    const previous = active
    active = pick
    copy.title = t('common.copy')
    copy.setAttribute('aria-label', copy.title)
    comment.title = t('comments.tipYes')
    comment.setAttribute('aria-label', t('comments.newAria'))
    const all = pick.r.startContainer === pv && pick.r.endContainer === pv
    if (!all && docId && !tplName && current()) {
      if (pvTextDone.includes(false)) {
        place()
        await pvIndexing
        if (active !== pick || !current()) return
      }
      pick.source = pvSourceRange(pick.start, pick.end)
    }
    if (!pick.source) clearMirror(previous)
    const key = pick.source?.key
    if (opening && opening.key !== key) opening = null
    if (key == null || opening) return place()
    if (key !== activeFile) {
      // One open per file, not one per pointer move. Use the newest endpoints after loading.
      const request = opening = { key }
      place()
      const ok = await pvOpenSource(key, () => {
        if (opening !== request) return false
        if (current()) return true
        // selectionchange can precede the frame that updates active. Keep the
        // same file request alive, but never select the previous endpoints.
        const next = pvSelectionRange()
        return next && (syncOn || document.body.classList.contains('read')) && pvPaperMatches() &&
          pvSourceRange(next.start, next.end)?.key === key
      })
      if (opening !== request) return
      opening = null
      // A newer pointer position can still be waiting for the paper index.
      if (!ok || active?.source?.key !== key || !current()) return
    }
    if (pvSelectSource(active.source, active.backwards)) active.mirrored = cm.state.selection.main
    place()
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(update)
  }
  pv.addEventListener('pointermove', pvHoverComment, { passive: true })
  pv.addEventListener('pointerleave', pvLeaveComment)
  pv.addEventListener('pointerdown', pvHideCommentHover)
  pv.addEventListener('scroll', pvHideCommentHover, { passive: true })
  window.addEventListener('present-enter', pvHideCommentHover)
  window.addEventListener('resize', pvHideCommentHover)
  document.addEventListener('keydown', pvHideCommentHover)
  pv.addEventListener('pointerover', e => {
    // A pointer can arrive before the first idle callback.
    if (e.target.tagName === 'CANVAS' && e.target.parentElement.dataset.done) pvPaintText(e.target.parentElement)
  })
  pv.addEventListener('pointerdown', e => {
    clearTimeout(hold)
    finger = null
    held = false
    if (e.button || !e.isPrimary || window.Present?.isOn()) return
    if (e.target.tagName !== 'CANVAS' && !e.target.closest('.pvTextLayer')) return
    ++pvJumpSeq // cancel the previous click before a drag or long press can finish
    if (e.pointerType === 'touch') {
      if (e.target.closest('.pvTextLayer') && Intl.Segmenter) {
        finger = e
        hold = setTimeout(() => { held = pvHoldWord(e.target, e.clientX, e.clientY) }, 600)
      }
      return
    }
    if (e.target.tagName === 'CANVAS' && pvSelectionRange()) getSelection().removeAllRanges()
    // A wheel or edge scroll can move another line under this point before release.
    dragging = { id: e.pointerId, x: e.clientX + pv.scrollLeft, y: e.clientY + pv.scrollTop,
      canvas: e.target.tagName === 'CANVAS', caret: pvDragCaret(e) }
    reset()
  })
  pv.addEventListener('pointermove', e => {
    if (dragging?.id === e.pointerId) {
      dragging.move = e
      if (dragging.canvas || e.target.tagName === 'CANVAS') schedule()
    }
    if (finger && Math.hypot(e.clientX - finger.clientX, e.clientY - finger.clientY) > 8) {
      clearTimeout(hold)
      finger = null
    }
  }, { passive: true })
  pv.addEventListener('touchend', e => {
    if (held && e.cancelable) e.preventDefault()
    held = false
  }, { passive: false })
  for (const event of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(event, e => {
    clearTimeout(hold)
    finger = null
    const down = dragging
    if (!down || event !== 'blur' && e.pointerId !== down.id) return
    dragging = null
    if (event === 'pointerup') snapMargin(down, e)
    schedule()
  })
  pv.addEventListener('click', e => {
    if (e.detail !== 3 || !e.target.closest('.pvTextLayer')) return
    const slot = e.target.closest('.pvPage'), items = pvTexts[+slot.dataset.page - 1]
    const row = smRows(items, new Set()).find(row => row.ii.includes(+e.target.dataset.run))
    if (!row) return
    const node = ii => slot.querySelector(`[data-run="${ii}"]`)?.firstChild
    const a = node(Math.min(...row.ii)), b = node(Math.max(...row.ii))
    if (a && b) getSelection().setBaseAndExtent(a, 0, b, b.length)
  }, true)
  document.addEventListener('selectionchange', () => {
    // pointerdown precedes the browser clearing the previous selection.
    for (const slot of [...pvPinnedText]) pvReleaseText(slot)
    if (active || pv.contains(getSelection()?.anchorNode)) schedule()
  })
  pv.addEventListener('scroll', () => {
    if (finger) { clearTimeout(hold); finger = null }
    if (active || dragging) schedule()
  }, { passive: true })
  window.addEventListener('present-enter', reset)
  pv.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.target !== pv || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey
      || e.key.toLowerCase() !== 'a' || !pvSlots.length || window.Present?.isOn()) return
    e.preventDefault()
    if (pvTextDone.includes(false)) return toast(t('preview.stillLoading'))
    // Select the paper, not the editor UI. Copy also includes unmounted pages.
    getSelection().selectAllChildren(pv)
  })
  for (const target of [pv, bar]) target.addEventListener('keydown', e => {
    if (e.key === 'Escape' && active) { getSelection().removeAllRanges(); reset() }
  })
  document.addEventListener('copy', e => {
    if (e.defaultPrevented || !e.clipboardData || document.activeElement?.matches('textarea,input,[contenteditable=true]')) return
    const pick = pvSelectionRange()
    if (!pick || e.target.closest?.('textarea,input,[contenteditable=true]')) return
    e.preventDefault()
    const text = pvSelectedText(pick)
    if (text == null) toast(t('preview.stillLoading'))
    else e.clipboardData.setData('text/plain', text)
  })
  bar.onmousedown = e => e.preventDefault()
  copy.onclick = () => {
    const pick = pvSelectionRange()
    if (!pick) return
    const text = pvSelectedText(pick)
    if (text == null) toast(t('preview.stillLoading'))
    else {
      // Keep the native range even when clipboard access is denied or absent on LAN HTTP.
      const copied = () => toast(t('common.copied'))
      const fallback = () => {
        if (!pvSameSelection(pick)) return
        // The button explicitly targets the PDF even if a search field still has focus.
        const write = e => {
          if (!e.clipboardData) return
          e.preventDefault()
          e.clipboardData.setData('text/plain', text)
          copied()
        }
        document.addEventListener('copy', write, true)
        try { document.execCommand('copy') } finally { document.removeEventListener('copy', write, true) }
      }
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(copied, fallback)
      else fallback()
    }
  }
  comment.onclick = () => {
    if (dragging || !active?.mirrored || !pvSameSelection(active) || !pvPaperMatches() || !pvCanComment(active.source)) { comment.hidden = true; return }
    const { r, source } = active, quote = pvSelectedText(active)
    if (quote == null) return
    reset()
    pvCommentSelection(source, r.getBoundingClientRect(), quote)
  }
})()
