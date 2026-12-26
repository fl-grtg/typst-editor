// --- Paper: comments on the printed text ---
// A comment belongs to the source its letters come from, so it survives edits and shows in the editor as well.

const paperMayComment = () => !!docId && !tplName && !commentsReadOnly()

// --- Where the comments are printed ---
function paperThreads() { // [{ th, key, from, to }] in today's text of each file
  const out = [], seen = new Set(), texts = new Map(pvSrcList().map(s => [s.key, s.text]))
  const add = (th, key, from, to, text) => { if (to > from && text != null && !seen.has(th.id)) { seen.add(th.id); out.push({ th, key, from, to, text }) } }
  const open = th => !th.resolved && !th.suggestion_status && !th.package_id
  const here = mainThreads !== null ? activeFile : '', editing = !activeFile || mainThreads !== null
  for (const th of threads) if (open(th) && th.a != null && th.b != null) {
    const r = editing ? threadEditorRange(th) : { from: th.a, to: th.b }
    add(th, here, r.from, r.to, editing ? cm.state.doc.toString() : texts.get(''))
  }
  for (const th of mainThreads || []) if (open(th) && th.a != null && th.b != null) add(th, '', th.a, th.b, texts.get(''))
  for (const th of reviewThreads) {
    const key = th.path || '', quote = th.anchor_quote || th.quote, text = texts.get(key)
    if (!open(th) || seen.has(th.id) || !key && th.doc_id !== docId || key === here || !quote || text == null) continue
    const at = exactQuotePos(text, quote, th.anchor)
    if (at >= 0) add(th, key, at, at + quote.length, text)
  }
  return out
}
function paperMarksSoon(ms = 60) { if (!paperMarkT) paperMarkT = setTimeout(() => { paperMarkT = 0; paperMarksNow(); if (ms > 60) paperLive() }, ms) }
function paperMarksNow() {
  if (!paperOn() || !docId || tplName) { paperMarkList = []; paperMarkKey = ''; return }
  const list = paperThreads(), P = list.length || paperCard ? paperCalm() : paperJob.P
  if (!P && list.length) return // the letters' origins are still on their way, paperMapped comes back here
  const was = paperMarkKey, maps = new Map()
  const old = paperMarkOf === P ? new Map(paperMarkList.map(m => [m.id, m])) : new Map()
  paperMarkOf = P
  paperMarkList = []
  for (const { th, key, from, to, text } of list) {
    const printed = paperJob.sources.get(key)
    if (printed == null) continue
    if (!maps.has(key)) maps.set(key, text === printed ? p => p : diffMap(text, printed))
    const a = maps.get(key)(from), b = maps.get(key)(to, true), id = String(th.id), sig = key + ':' + a + ':' + b
    const same = old.get(id)
    if (same?.sig === sig) { paperMarkList.push({ ...same, th }); continue }
    const places = b > a ? paperCopy(P, paperPlaces(P, key, a, b), th.occurrence, th.quote) : []
    if (!places.length) continue
    const boxes = new Map()
    for (const o of places) for (const [page, l] of paperPieces(P, o.hits)) boxes.set(page, [...boxes.get(page) || [], ...l])
    paperMarkList.push({ id, th, sig, places, boxes })
  }
  const on = paperCard?.ids || []
  paperMarkKey = '|' + paperMarkList.map(m => m.id + (on.includes(m.id) ? '*' : '') + m.sig).join()
  if (paperMarkKey !== was) paperPaint()
  if (paperCard?.ids) paperCardThreads()
}
function paperPieces(P, hits) { // consecutive letters as ranges, so a mark never covers a neighbour it does not mean
  const out = new Map()
  let from = -1, last = -1
  const flush = () => { if (from >= 0) for (const [page, l] of paperBoxes(P, from, last + 1)) out.set(page, [...out.get(page) || [], ...l]) }
  for (const i of hits) {
    if (from >= 0 && i > last + 1 && (i - last > 40 || paperStrange(P, last + 1, i))) { flush(); from = i }
    else if (from < 0) from = i
    last = i
  }
  flush()
  return out
}
function paperStrange(P, a, b) { // letters between two pieces that come from other text; numbers and bullets do not count
  for (let i = a; i < b; i++) if (P.units[i].file && P.units[i].exact) return true
  return false
}
function paperMarkInk(page) {
  const on = paperCard?.ids || []
  return paperMarkList.filter(m => m.boxes.has(page)).map(m => ({ id: m.id, boxes: m.boxes.get(page), on: on.includes(m.id) }))
}
const paperTip = el('div', 'pvTip'); paperTip.hidden = true
$('rightCol').append(paperTip)
function paperTipHide() { if (!paperTipKey) return; clearTimeout(paperTipT); paperTipKey = ''; paperTip.hidden = true }
function paperTipSoon(marks, i) { // the comment under the resting mouse, like in the editor; a click opens the card
  const place = marks[0]?.places.find(o => o.hits.includes(i)), key = place ? marks.map(m => m.id) + ':' + place.from : ''
  if (key === paperTipKey) return
  paperTipHide()
  if (!key || paperCard || paperSel) return
  paperTipKey = key
  paperTipT = setTimeout(() => {
    const boxes = paperJob?.P === paperMarkOf && !paperCard && !paperSel && !paperDrag?.on && paperPieces(paperMarkOf, place.hits), a = boxes && paperSpot(boxes, false), b = a && paperSpot(boxes, true)
    if (!b) return
    paperTip.replaceChildren(commentPreview(marks.map(m => m.th)))
    paperTip.hidden = false
    const col = $('rightCol').getBoundingClientRect(), w = paperTip.offsetWidth, h = paperTip.offsetHeight, gap = 6
    paperTip.style.left = Math.max(gap, Math.min(a.left - col.left, col.width - w - gap)) + 'px'
    paperTip.style.top = (a.top - h - gap < col.top ? b.bottom + gap : a.top - h - gap) - col.top + 'px'
  }, 300)
}
function paperHover(ids) {
  paperHot = ids
  $('preview').classList.toggle('onMark', !!ids.length)
  for (const path of $('preview').querySelectorAll('.pvMark')) path.classList.toggle('hot', ids.includes(path.dataset.thread))
}
const paperMarksAt = hit => hit?.on ? paperMarkList.filter(m => m.places.some(o => o.hits.includes(hit.i))) : []
function paperMarkClick(e) {
  if (!paperMarkList.length || e.target.closest('.pvLinks a')) return false
  const hit = paperPoint(e.clientX, e.clientY)
  if (paperMarkOf !== paperJob.P) paperMarksNow()
  const found = paperMarksAt(hit)
  if (!found.length) return false
  paperOpenCard({ ids: found.map(m => m.id), boxes: found[0].boxes })
  return true
}

// --- Card beside the text ---
const paperBox = el('div'); paperBox.id = 'pvCard'; paperBox.hidden = true; paperBox.tabIndex = -1
paperBox.setAttribute('role', 'dialog'); paperBox.setAttribute('aria-label', t('comments.newAria'))
$('rightCol').append(paperBox)
paperBox.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); paperCloseCard(); $('preview').focus({ preventScroll: true }) } }, true)

const paperTyped = () => paperCard ? [...paperBox.querySelectorAll('[data-comment-input]')].find(i => i.value.trim()) : null // text nobody has sent yet
function paperOpenCard(card) {
  const typed = paperTyped()
  if (typed) { typed.focus({ preventScroll: true }); return } // only sending or closing the card ends it
  closePop(true); paperTipHide()
  paperCard = card; paperBarOn = false
  paperBox.hidden = false
  paperMarksNow(); paperInk = null; paperPaint()
  if (card.fresh) paperCardFresh()
  else { paperCardThreads(true); paperBox.focus({ preventScroll: true }) }
}
function paperCloseCard() {
  if (!paperCard) return
  paperCard = null
  paperBox.hidden = true; paperBox.replaceChildren()
  paperMarksSoon(); paperInk = null; paperPaint()
}
function paperLeaveCard() { // a press elsewhere closes the card, unless it holds text nobody has sent yet
  if (paperCard && !paperTyped()) paperCloseCard()
}
document.addEventListener('click', e => { // the preview closes its own card, dialogs and menus belong to it
  if (paperCard && !e.composedPath().includes($('rightCol')) && !e.target.closest('#modal,#toast,#menu,#submenu,[role^=menuitem]')) paperLeaveCard()
})
function paperHead(title) {
  const bar = el('div', 'bar'), x = icoBtn('ib', ICO_X), acts = el('span', 'barActs')
  x.title = t('common.close'); x.setAttribute('aria-label', x.title); x.onclick = paperCloseCard
  acts.append(x); bar.append(el('b', 'barTitle', title), acts)
  return bar
}
function paperCardThreads(force) { // the threads under the clicked mark; closes when the last one is done or gone, unless a reply is still unsent
  const found = paperCard.ids.map(id => paperMarkList.find(m => m.id === id)?.th).filter(Boolean)
  const unsent = [...paperBox.querySelectorAll('[data-comment-input]')].filter(i => i.value.trim())
  if (!force && unsent.some(i => !found.some(th => i.id === 'r_' + th.id))) return
  if (!found.length) { if (!force) paperCloseCard(); return }
  const sig = JSON.stringify(found.map(th => [th.id, th.text, th.quote, th.replies]))
  if (!force && sig === paperCard.sig) return
  const typed = unsent.map(i => [i.id, i.value])
  const focus = paperBox.ownerDocument.activeElement?.id
  paperCard.sig = sig
  paperBox.replaceChildren(paperHead(t(found.length > 1 ? 'comments.listTitle' : 'comments.newAria')), ...found.map(th => threadCard({ ...th, a: 0, b: 0 }))) // quote as printed
  paperBox.querySelectorAll('.qt').forEach((q, i) => { q.onclick = () => { const th = found[i]; paperCloseCard(); jumpThread(threads.find(o => o.id === th.id) || th).catch(e => toast(e.message)) } })
  for (const [id, value] of typed) { const i = paperBox.querySelector('#' + CSS.escape(id)); if (i) i.value = value }
  if (focus) paperBox.querySelector('#' + CSS.escape(focus))?.focus({ preventScroll: true })
  paperPlaceCard()
}
function paperPlaceCard() {
  if (!paperCard || paperBox.hidden) return
  if (mobileLayout.matches) { paperBox.style.cssText = ''; return } // a sheet, placed by the stylesheet
  const mark = paperCard.ids && paperMarkList.find(m => paperCard.ids.includes(m.id))
  const boxes = mark ? mark.boxes : paperCard.boxes || paperInk?.sel, a = boxes?.size && paperSpot(boxes, false), b = boxes?.size && paperSpot(boxes, true)
  if (!a || !b) return
  const col = $('rightCol').getBoundingClientRect(), pv = $('preview').getBoundingClientRect(), gap = 8
  const above = a.top - pv.top - gap * 2, below = pv.bottom - b.bottom - gap * 2
  paperBox.style.maxHeight = Math.max(uiPx(160), Math.min(uiPx(420), pv.height - 2 * gap)) + 'px'
  const h = paperBox.offsetHeight, w = paperBox.offsetWidth
  let y = below >= h || below >= above ? b.bottom + gap : a.top - h - gap
  y = Math.max(pv.top + gap, Math.min(y, pv.bottom - h - gap))
  paperBox.style.top = y - col.top + 'px'
  paperBox.style.left = Math.max(gap, Math.min(b.left - col.left, col.width - w - gap)) + 'px'
}
addEventListener('resize', () => paperPlaceCard()) // placement and maxHeight follow the interface size (applyUi emits resize)

// --- A new comment ---
function paperTarget() { // what the selection stands for in the source, in the text it was printed from
  const P = paperNow()
  if (!P || !paperSel) return null
  let { from, to } = paperSel, at = paperSource(P, from, to) || paperAnchor(P, from, to)
  if (at?.key && !fileCommentsOk()) at = paperAnchor(P, from, to, '') // a guest of one document comments there
  const places = at ? paperPlaces(P, at.key, at.from, at.to) : []
  const mine = places.length > 1 ? places.findIndex(o => o.from < to && o.to > from) + 1 : 0
  return { key: at?.key || '', from: at?.from ?? 0, to: at?.to ?? 0, text: paperJob.sources.get(at?.key || '') ?? '', quote: paperText(P, from, to, paperSel.all).slice(0, 500), occurrence: mine }
}
function paperToday(o) { // the same passage in the text as it is now
  const text = pvSrcList().find(s => s.key === o.key)?.text ?? o.text
  if (text === o.text) return { text, from: o.from, to: o.to }
  const map = diffMap(o.text, text), from = map(o.from), to = map(o.to, true)
  return { text, from, to: Math.max(from, to) }
}
async function paperComment() {
  if (!paperSel || !paperMayComment()) return
  const at = paperTarget()
  if (!at) return
  if (window.changeSession || window.suggestionDraft) { // a proposal keeps its own comments: hand the passage to the editor's card
    const doc = docId
    if ((activeFile || '') !== at.key && !await switchTab(at.key) || doc !== docId) return
    const now = paperToday({ ...at, text: at.text }), end = cm.state.doc.length
    if (document.body.classList.contains('read')) setView('split')
    cm.dispatch({ selection: { anchor: Math.min(end, now.from), head: Math.min(end, now.to) }, effects: EditorView.scrollIntoView(Math.min(end, now.from), { y: 'center' }) })
    paperClear()
    openPop(cm.state.doc.lineAt(Math.min(end, now.from)).number, true)
    return
  }
  paperOpenCard({ fresh: at, boxes: paperInk?.sel || paperBoxes(paperNow(), paperSel.from, paperSel.to, paperSel.all) })
}
function paperCardFresh() {
  const at = paperCard.fresh, card = paperCard, doc = docId, epoch = openN
  const box = el('div', 'nw'), row = el('div', 'rr'), short = at.quote.replace(/\s+/g, ' ')
  const inp = commentField({ id: 'pvNew', placeholder: t('comments.newPh'), ariaLabel: t('comments.newAria'), maxLength: 2000 })
  const ok = icoBtn('ib', ICO_SEND); ok.title = t('comments.send'); ok.setAttribute('aria-label', ok.title)
  const send = async () => {
    inp.commitMentions?.()
    if (doc !== docId || epoch !== openN || !inp.value.trim() || commentTooLong(inp) || ok.disabled) return
    ok.disabled = true
    try {
      const now = paperToday(at), source = now.text.slice(now.from, now.to)
      const y = at.key ? fileLive?.synced && fileLive.path === at.key ? fileLive : null : synced && ytext ? { ydoc, ytext } : null
      const fits = y && y.ytext.toString() === now.text // relative positions only for exactly this text
      await api('POST', `/api/docs/${doc}/comments`, {
        anchor: now.text.slice(0, now.from).split('\n').length, text: inp.value, quote: at.quote, anchor_quote: source.trim() ? source.slice(0, 500) : '',
        anchor_range: fits && source.trim() ? saveCommentRange(now.from, now.to, y) : null, path: at.key, occurrence: at.occurrence,
      })
      if (doc !== docId || epoch !== openN) return
      if (paperCard === card) { paperCloseCard(); paperClear() }
      await Promise.all([refresh(''), loadProjectComments(), paperMainReload()])
      paperMarksSoon()
    } catch (e) { toast(e.message) } finally { ok.disabled = false }
  }
  ok.onclick = send
  inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); send() } })
  row.append(inp, ok)
  box.append(el('div', 'qt nwQt', '"' + (short.length > 90 ? short.slice(0, 90) + '…' : short) + '"'), row, inp._limitNote)
  paperBox.replaceChildren(paperHead(t('comments.newAria')), box)
  paperPlaceCard()
  inp.focus({ preventScroll: true })
}
async function paperMainReload() { // a module tab is open: the document's own comments wait aside and miss the new one
  if (mainThreads === null) return
  const doc = docId, { comments } = await api('GET', `/api/docs/${doc}/comments`)
  if (doc !== docId || mainThreads === null) return
  withMainThreads(() => {
    const old = new Map(threads.map(th => [th.id, th]))
    threads = comments.filter(th => !th.suggestion_status || th.suggestion_status === 'pending').map(th => { const o = old.get(th.id); return o ? { ...th, a: o.a, b: o.b, _deleted: o._deleted } : th })
    initRanges()
  })
}
