// --- Paper: selecting and copying the printed text in the preview ---
// The selection is a range of printed letters (js/features/paper.js), not a browser selection: pages are canvases that come and
// go while scrolling, and reading order, hyphens and page breaks are only known to the model.
const PAPER_DRAG = 4, PAPER_HOLD = 400, PAPER_EDGE = 32

function paperMapped(id, bytes) { // from the compile worker, before or after the pages are swapped in
  if (!bytes) return
  paperRaw.set(id, bytes)
  while (paperRaw.size > 3) paperRaw.delete(paperRaw.keys().next().value)
  if (paperJob?.id === id && !paperJob.P) paperArrived()
}
function paperShown(id, sources) { // these pages are on screen now, compiled from these texts; without texts: no letters known, id 0: the document is left
  paperTipHide()
  if (paperJob?.P && paperSel) paperOld = paperJob.P
  if (!sources) { paperJob = paperOld = null; paperRaw.clear(); paperMarkList = []; paperGlow = []; paperMarkKey = paperGlowKey = ''; paperEndDrag(); paperClear(); if (!id || !paperTyped()) paperCloseCard(); return }
  paperEndDrag()
  paperJob = { id, sources, main: docMain(), P: null }
  if (paperRaw.has(id)) paperArrived()
}
function paperArrived() { paperInk = null; paperJob.at = Date.now(); if (paperSel || paperCard) paperNow(); paperPaint(); paperMarksSoon(); paperLive() }
function paperNow() { // the model of the pages on screen, read on first use: most renders while typing never need it
  const job = paperJob, bytes = job && !job.P && paperRaw.get(job.id)
  if (bytes) {
    paperRaw.delete(job.id)
    try { job.P = paperParse(bytes, job.sources, job.main) } catch (e) { console.warn('paper-map', e); return null }
    if (paperSel && paperOld && paperOld !== job.P) {
      const kept = paperSel.all ? [0, job.P.n] : paperMove(paperOld, job.P, paperSel.from, paperSel.to)
      paperSel = kept ? { from: kept[0], to: kept[1], all: paperSel.all } : null
      if (!paperSel) paperBarOn = false
    }
    paperOld = null; paperInk = null
  }
  return job?.P || null
}
function paperCalm() { // the model for marks and live selections: of a long document only once the typing pauses, reading it takes a moment
  const wait = paperJob && !paperJob.P && !paperSel && !paperCard && paperRaw.get(paperJob.id)?.length > 2e6 ? paperJob.at + 700 - Date.now() : 0
  if (wait <= 0) return paperNow()
  paperMarksSoon(wait)
  return null
}
const paperOn = () => !!paperJob && !window.Present?.isOn()

// --- Points on the pages ---
function paperSlot(y) { // the page at a height, else the nearest one
  let lo = 0, hi = pvSlots.length - 1
  while (lo < hi) { const mid = lo + hi >> 1; if (pvSlots[mid].getBoundingClientRect().bottom + 8 < y) lo = mid + 1; else hi = mid }
  return lo
}
function paperPoint(cx, cy, reach) { // window point -> { p, i, on }; reach: of a drag
  const P = paperNow()
  if (!P?.n || !pvSlots.length) return null
  const page = paperSlot(cy), slot = pvSlots[page], r = slot.getBoundingClientRect(), k = +slot.dataset.w / (r.width || 1)
  const x = (cx - r.left) * k, y = (cy - r.top) * k
  const hit = reach ? paperAim(P, page, x, y, reach) : paperPress(P, page, x, y)
  if (hit) return hit
  for (let q = page - 1; q >= 0; q--) if (P.pages[q]) { const i = P.pages[q].at(-1).lines.at(-1).runs.at(-1).end; return { p: i, i: i - 1, on: false } }
  return { p: 0, i: 0, on: false }
}

// --- Drawing ---
function paperShape(boxes) { // one outline per page: overlapping boxes do not add up to darker spots
  let d = ''
  for (const { m, x, x1, y, h } of boxes) {
    const at = (u, v) => (m[0] * u + m[2] * v + m[4]).toFixed(2) + ' ' + (m[1] * u + m[3] * v + m[5]).toFixed(2)
    d += `M${at(x, y)}L${at(x1, y)}L${at(x1, y + h)}L${at(x, y + h)}Z`
  }
  return d
}
function paperNear() { // pages worth drawing on: the visible ones and a screen around them
  const r = $('preview').getBoundingClientRect(), out = []
  if (!pvSlots.length) return out
  for (let k = paperSlot(r.top - r.height), to = paperSlot(r.bottom + r.height); k <= to; k++) out.push(k)
  return out
}
function paperPaint() { if (!paperPaintT) paperPaintT = requestAnimationFrame(() => { paperPaintT = 0; paperPaintNow() }) }
function paperPaintNow() {
  const P = paperJob?.P
  if (!paperOn()) { for (const s of pvSlots) s.querySelector('.pvInk')?.remove(); paperPlaceBar(); return }
  if (!P) paperInk = null // fresh pages, their letters are not read yet: the marks stay where they were
  else if (!paperInk) paperInk = { sel: paperSel ? paperBoxes(P, paperSel.from, paperSel.to, paperSel.all) : new Map(), key: Math.random() }
  for (const k of paperNear()) {
    const slot = pvSlots[k], sel = paperInk?.sel.get(k), marks = paperMarkInk(k), glow = paperGlowInk(k), key = (paperInk?.key || 'old') + paperMarkKey + paperGlowKey
    let ink = slot.querySelector('.pvInk')
    if (!sel && !marks.length && !glow.length) { ink?.remove(); continue }
    if (ink?._key === key) continue
    if (!ink) {
      ink = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      ink.setAttribute('class', 'pvInk'); ink.setAttribute('aria-hidden', 'true')
      ink.setAttribute('preserveAspectRatio', 'none')
      ink.setAttribute('viewBox', `0 0 ${slot.dataset.w} ${slot.dataset.w * slot.dataset.r}`)
      slot.querySelector('canvas').after(ink)
    }
    ink._key = key
    ink.replaceChildren(...marks.map(m => paperPath('pvMark' + (m.on ? ' on' : '') + (paperHot.includes(m.id) ? ' hot' : ''), m.boxes, m.id)), ...glow, ...(sel ? [paperPath('pvSel', sel)] : []))
  }
  if (P) paperGrips(P)
  paperPlaceBar()
  paperPlaceCard()
}
function paperPath(cls, boxes, id) {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('class', cls); path.setAttribute('d', paperShape(boxes))
  if (id) path.dataset.thread = id
  return path
}
function paperSpot(boxes, last) { // window rect of the first or last piece of an ink map
  const pages = [...boxes.keys()].sort((a, b) => a - b), page = last ? pages.at(-1) : pages[0]
  if (page == null || !pvSlots[page]) return null
  const list = boxes.get(page), { m, x, x1, y, h } = last ? list.at(-1) : list[0]
  const slot = pvSlots[page], r = slot.getBoundingClientRect(), k = r.width / +slot.dataset.w
  const xs = [], ys = []
  for (const u of [x, x1]) for (const v of [y, y + h]) { xs.push(m[0] * u + m[2] * v + m[4]); ys.push(m[1] * u + m[3] * v + m[5]) }
  const box = { page, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
  return { ...box, left: r.left + box.x0 * k, right: r.left + box.x1 * k, top: r.top + box.y0 * k, bottom: r.top + box.y1 * k }
}
function paperGrips(P) { // the two handles of a touch selection live on the page and scroll with it
  for (const s of pvSlots) for (const g of s.querySelectorAll('.pvGrip')) if (!paperSel || !paperSel.touch || g._sel !== paperSel) g.remove()
  if (!paperSel?.touch) return
  for (const end of [false, true]) {
    const at = paperSpot(paperInk.sel, end), slot = at && pvSlots[at.page]
    if (!slot || slot.querySelector(`.pvGrip[data-end="${end ? 1 : 0}"]`)) continue
    const g = el('div', 'pvGrip'); g._sel = paperSel; g.dataset.end = end ? 1 : 0
    // The page redraws its handles while one is dragged: the held one leaves the page but keeps getting the finger's events.
    for (const [type, run] of [['touchmove', paperTouchMove], ['touchend', paperTouchEnd], ['touchcancel', paperTouchCancel]]) g.addEventListener(type, e => { e.stopPropagation(); run(e) }, { passive: false })
    const rtl = P.runs[P.runOf[end ? paperSel.to - 1 : paperSel.from]].rtl, W = +slot.dataset.w
    g.style.left = (end !== rtl ? at.x1 : at.x0) / W * 100 + '%'
    g.style.top = at.y1 / (W * slot.dataset.r) * 100 + '%'
    slot.append(g)
  }
}

// --- The selection ---
function paperSelect(from, to, more) {
  const P = paperNow()
  if (!P) return
  from = Math.max(0, from); to = Math.min(P.n, to)
  if (from >= to) { if (paperSel) { paperSel = null; paperInk = null; paperPaint(); paperLive() } return }
  if (paperSel?.from === from && paperSel.to === to && !paperSel.all === !more?.all && !paperSel.touch === !more?.touch) return
  paperSel = { from, to, ...more }
  paperInk = null
  paperPaint(); paperLive()
}
function paperClear() { paperBarOn = false; if (paperSel) { paperSel = null; paperInk = null; paperLive() } paperPaint() }
function paperSelectAll() { const P = paperNow(); if (!P?.n) return false; paperSelect(0, P.n, { all: true }); paperBarOn = true; return true }
const paperSelText = () => { const P = paperNow(); return P && paperSel ? paperText(P, paperSel.from, paperSel.to, paperSel.all) : '' }
async function paperCopySel() {
  const text = paperSelText(), doc = $('preview').ownerDocument
  if (!text) return
  try { await doc.defaultView.navigator.clipboard.writeText(text) } catch (e) { // plain http on the local network has no clipboard API
    const was = doc.activeElement, box = doc.createElement('textarea')
    box.value = text; box.readOnly = true; box.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px'
    doc.body.append(box); box.select()
    const ok = doc.execCommand('copy')
    box.remove(); was?.focus?.({ preventScroll: true })
    if (!ok) { toast(t('common.requestFailed')); return }
  }
  toast(t('common.copied'))
}
function paperGrow(hit, d) { // drag to a letter: by letters, words or paragraphs, from the place it started
  const P = paperNow()
  if (!hit || !P) return
  if (d.unit === 1) { paperSelect(Math.min(d.a, hit.p), Math.max(d.b, hit.p), d.more); return }
  const [f, t] = (d.unit === 2 ? paperWord : paperBlock)(P, Math.min(P.n - 1, hit.i))
  paperSelect(Math.min(d.a, f), Math.max(d.b, t), d.more)
}
function paperTick() { // near an edge the pages keep coming
  const d = paperDrag, pv = $('preview')
  if (!d?.on) return
  const r = pv.getBoundingClientRect(), step = (v, lo, hi) => v < lo + PAPER_EDGE ? v - lo - PAPER_EDGE : v > hi - PAPER_EDGE ? v - hi + PAPER_EDGE : 0
  const dy = Math.max(-40, Math.min(40, step(d.y, r.top, r.bottom) * .4)), dx = Math.max(-24, Math.min(24, step(d.x, r.left, r.right) * .3))
  if (dy || dx) {
    const top = pv.scrollTop, left = pv.scrollLeft
    pv.scrollTop += dy; pv.scrollLeft += dx
    pvSelfWrite(pv) // not a reader's scroll: the editor stays where it is
    if (pv.scrollTop !== top || pv.scrollLeft !== left) paperGrow(paperPoint(d.x, d.y, d.reach), d)
  }
  d.raf = requestAnimationFrame(paperTick)
}
function paperStart(d) { paperLeaveCard(); d.on = true; paperBarOn = false; paperDrag = d; d.raf = requestAnimationFrame(paperTick); paperPaint() }
function paperEndDrag() {
  if (!paperDrag) return
  cancelAnimationFrame(paperDrag.raf)
  const was = paperDrag
  paperDrag = null
  was.off?.()
  if (was.on) { paperBarOn = !!paperSel; paperPaint(); if (paperSel) paperReveal() }
}
const paperTook = () => Date.now() < paperSkip // this click or tap belonged to the selection, not to click-to-source

let paperCaret = null // { P, p }: the last click, where a shift-click starts from
function paperMouseDown(e) {
  paperTipHide()
  if (e.button !== 0 || !paperOn() || Date.now() - paperTouchT < 900) return
  if (!e.target.closest('.pvPage')) { if (e.offsetX < $('preview').clientWidth && e.offsetY < $('preview').clientHeight) { paperLeaveCard(); if (paperSel && !paperCard) paperClear() } return } // beside the pages, not on the scrollbar
  clearTimeout(pvClickT) // a second press makes it a word, not a jump
  paperSkip = 0
  const P = paperNow(), hit = paperPoint(e.clientX, e.clientY)
  if (!hit) return
  const doc = $('preview').ownerDocument, reach = paperReach(P, hit.i), had = !!paperSel || !!paperCard && !paperMarksAt(hit).length
  if (had) paperLeaveCard()
  const d = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, unit: 1, a: hit.p, b: hit.p, reach }
  const move = ev => {
    if (!(ev.buttons & 1)) return up()
    d.x = ev.clientX; d.y = ev.clientY
    if (!d.on) {
      if (Math.hypot(d.x - d.x0, d.y - d.y0) < PAPER_DRAG) return
      paperStart(d)
    }
    paperGrow(paperPoint(d.x, d.y, reach), d)
  }
  const up = () => { if (d.on || had) paperSkip = Date.now() + 300; paperEndDrag(); if (had) paperTyped()?.focus({ preventScroll: true }) } // a click that ends a selection or closes a comment does only that
  d.off = () => { doc.removeEventListener('mousemove', move, true); doc.removeEventListener('mouseup', up, true) }
  doc.addEventListener('mousemove', move, true); doc.addEventListener('mouseup', up, true)
  paperEndDrag()
  paperDrag = d
  const caret = paperCaret?.P === P ? paperCaret.p : null
  paperCaret = { P, p: hit.p }
  if (e.shiftKey && (paperSel || caret != null)) { // extend from the far end, or from the last click
    if (!paperSel) d.a = d.b = caret
    else {
      const near = Math.abs(hit.p - paperSel.from) < Math.abs(hit.p - paperSel.to)
      d.a = d.b = hit.p < paperSel.from || near && hit.p < paperSel.to ? paperSel.to : paperSel.from
    }
    paperStart(d); paperGrow(hit, d)
  } else if (e.detail > 1 && hit.on) {
    d.unit = e.detail % 2 ? 3 : 2
    ;[d.a, d.b] = (d.unit === 2 ? paperWord : paperBlock)(P, hit.i)
    paperStart(d); paperGrow(hit, d)
  } else paperClear()
}

// --- Touch: hold selects a word, two handles adjust it ---
let paperTouchT = 0
function paperTouchStart(e) {
  paperTouchT = Date.now()
  clearTimeout(paperTouch?.t)
  if (e.touches.length !== 1 || !paperOn()) { paperTouch = null; if (paperDrag) paperEndDrag(); return }
  const p = e.touches[0], grip = e.target.closest('.pvGrip')
  if (grip && paperSel) {
    e.preventDefault()
    const end = grip.dataset.end === '1', at = paperSpot(paperInk.sel, end), anchor = end ? paperSel.from : paperSel.to
    paperTouch = { grip: true, dx: 0, dy: (at.top + at.bottom) / 2 - p.clientY } // the finger holds the handle, the text is above it
    paperStart({ x: p.clientX, y: p.clientY + paperTouch.dy, unit: 1, a: anchor, b: anchor, more: { touch: true }, reach: paperReach(paperNow(), end ? anchor : anchor - 1) })
    return
  }
  if (!e.target.closest('.pvPage')) return
  const d = paperTouch = { x: p.clientX, y: p.clientY, dy: 0 }
  d.t = setTimeout(() => {
    const P = paperNow(), hit = paperPoint(d.x, d.y)
    if (paperTouch !== d || !hit?.on) return
    d.held = true
    paperSkip = Date.now() + 60000
    navigator.vibrate?.(10)
    const [a, b] = paperWord(P, hit.i)
    paperStart({ x: d.x, y: d.y, unit: 2, a, b, more: { touch: true }, reach: paperReach(P, hit.i) })
    paperSelect(a, b, { touch: true })
  }, PAPER_HOLD)
}
function paperTouchMove(e) {
  const d = paperTouch, p = e.touches[0]
  if (!d) return
  if (e.touches.length > 1) { clearTimeout(d.t); paperTouch = null; paperEndDrag(); return }
  if (!d.held && !d.grip) { if (Math.hypot(p.clientX - d.x, p.clientY - d.y) > 10) { clearTimeout(d.t); paperTouch = null } return }
  if (e.cancelable) e.preventDefault()
  if (!paperDrag) return
  paperDrag.x = p.clientX; paperDrag.y = p.clientY + d.dy
  const hit = paperPoint(paperDrag.x, paperDrag.y, paperDrag.reach)
  if (hit && !(paperDrag.unit === 1 && hit.p === paperDrag.a)) paperGrow(hit, paperDrag) // a handle never closes the selection
}
function paperTouchEnd(e) {
  paperTouchT = Date.now()
  const d = paperTouch
  clearTimeout(d?.t)
  paperTouch = null
  if (!d?.held && !d?.grip) return
  if (e.cancelable) e.preventDefault() // no emulated click
  paperSkip = Date.now() + 500
  paperEndDrag()
}
function paperTouchCancel() { clearTimeout(paperTouch?.t); paperTouch = null; paperSkip = 0; paperEndDrag() }
function paperTap(e) { // a plain tap or click: on a comment it opens the card, with a selection or an open card it only ends that
  if (paperTook()) return true
  if (!paperOn()) return false
  const open = !!paperCard
  if (paperSel) { paperLeaveCard(); paperClear(); return true }
  if (paperMarkClick(e)) return true
  if (open) paperLeaveCard()
  return open
}

// --- Bar ---
const paperBar = el('div', 'pvBar')
paperBar.hidden = true
paperBar.setAttribute('role', 'toolbar')
{
  const add = (icon, key, run) => {
    const b = el('button', 'ibtn'); b.type = 'button'; b.innerHTML = icon; b.append(el('span', null, t(key)))
    b.onmousedown = e => e.preventDefault() // the preview keeps the focus and with it Ctrl+C
    b.onclick = run
    paperBar.append(b)
    return b
  }
  add(ICO_DUP, 'common.copy', paperCopySel).id = 'pvCopy'
  add(ICO_COMMENT, 'comments.newAria', () => paperComment()).id = 'pvComment'
}
$('rightCol').append(paperBar)
function paperPlaceBar() {
  const show = paperBarOn && paperSel && paperOn() && paperInk && !paperCard
  paperBar.hidden = !show
  if (!show) return
  paperBar.querySelector('#pvComment').hidden = !paperMayComment()
  const col = $('rightCol').getBoundingClientRect(), pv = $('preview').getBoundingClientRect()
  const a = paperSpot(paperInk.sel, false), b = paperSpot(paperInk.sel, true)
  if (!a || !b) { paperBar.hidden = true; return }
  const w = paperBar.offsetWidth, h = paperBar.offsetHeight, gap = 8, below = b.bottom + (paperSel.touch ? 30 : gap)
  let y = a.top - h - gap // above the first line (the strip over the pages is free too), else under the last, else inside the view
  if (y < (a.top > pv.top ? col.top + 2 : pv.top + gap)) y = below + h <= pv.bottom - gap && below > pv.top ? below : pv.top + gap
  y = Math.min(y, pv.bottom - h - gap)
  const x = a.page === b.page && Math.abs(a.top - b.top) < 4 ? (a.left + b.right) / 2 : a.left + w / 2
  paperBar.style.left = Math.max(gap, Math.min(x - w / 2 - col.left, col.width - w - gap)) + 'px'
  paperBar.style.top = y - col.top + 'px'
}

// --- Wiring: on the preview element itself, it can move into its own window ---
{
  const pv = $('preview')
  let hoverT = 0
  pv.addEventListener('mousedown', paperMouseDown)
  pv.addEventListener('dragstart', e => { if (e.target.closest?.('.pvPage')) e.preventDefault() }) // text of a link is text too
  pv.addEventListener('click', e => { if (paperTook()) { e.preventDefault(); e.stopImmediatePropagation() } }, true)
  pv.addEventListener('mousemove', e => {
    if (hoverT || paperDrag?.on || !paperOn() || Date.now() - paperTouchT < 900) return
    hoverT = requestAnimationFrame(() => {
      hoverT = 0
      const hit = e.target.closest?.('.pvPage') ? paperPoint(e.clientX, e.clientY) : null
      const marks = paperMarksAt(hit)
      pv.classList.toggle('onText', !!hit?.on && !marks.length)
      paperHover(marks.map(m => m.id)); paperTipSoon(marks, hit?.i)
    })
  }, { passive: true })
  pv.addEventListener('mouseleave', () => { cancelAnimationFrame(hoverT); hoverT = 0; paperHover([]); paperTipHide() })
  pv.addEventListener('touchstart', paperTouchStart, { passive: false })
  pv.addEventListener('touchmove', paperTouchMove, { passive: false })
  pv.addEventListener('touchend', paperTouchEnd, { passive: false })
  pv.addEventListener('touchcancel', paperTouchCancel, { passive: true })
  pv.addEventListener('contextmenu', e => {
    if (!e.target.closest?.('.pvPage')) return
    if (Date.now() - paperTouchT < 1500) { e.preventDefault(); return } // the hold already selected
    const hit = paperSel && paperPoint(e.clientX, e.clientY)
    if (hit?.on && hit.i >= paperSel.from && hit.i < paperSel.to) { e.preventDefault(); paperBarOn = true; paperPaint() }
  })
  pv.addEventListener('scroll', paperTipHide, { passive: true })
  pv.addEventListener('scroll', paperPaint, { passive: true })
  new ResizeObserver(paperPaint).observe(pv)
  pv.addEventListener('copy', e => { // the browser's own menu entry
    const text = paperSelText()
    if (text && e.clipboardData) { e.clipboardData.setData('text/plain', text); e.preventDefault() }
  })
  pv.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase()
    if (!paperOn() || e.altKey) return
    if (mod && key === 'a') { if (paperSelectAll()) e.preventDefault(); return }
    if (!paperSel) return
    if (mod && key === 'c') { e.preventDefault(); paperCopySel() }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); paperClear() }
    else if (e.shiftKey && (key === 'arrowleft' || key === 'arrowright')) {
      e.preventDefault()
      const P = paperNow(), on = key === 'arrowright'
      let to = paperSel.to
      if (mod) to = on ? paperWord(P, Math.min(P.n - 1, to + 1))[1] : paperWord(P, Math.max(0, to - 2))[0]
      else to += on ? 1 : -1
      if (to > paperSel.from) paperSelect(paperSel.from, to)
    }
  })
  $('cmWrap').addEventListener('mousedown', () => paperSel && paperClear()) // selecting in the editor ends it here
}
window.__paper = { now: paperNow, text: paperSelText, get sel() { return paperSel }, get marks() { return paperMarkList }, get took() { return paperTook() }, unmapped: () => paperShown(1, null), point: (cx, cy) => paperPoint(cx, cy), boxes: (a, b) => paperBoxes(paperNow(), a, b), spot: paperSpot } // test hook
