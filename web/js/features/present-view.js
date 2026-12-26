// --- Presenter view, overview of all slides and key help of a presentation ---
let viewBox = null, viewN = 0, viewTick = 0 // viewBox: the presenter view while it is open
let gridBox = null, gridObs = null, gridBusy = false
let gridPdf = null, gridThumbs = new Map() // pictures of the overview belong to one compiled PDF

function viewOpen() {
  const box = viewBox = el('section')
  box.id = 'presenter'; box.tabIndex = -1
  box.setAttribute('aria-label', t('presentation.presenter'))
  const top = el('div', 'pnTop'), side = el('div', 'pnSide')
  const place = el('div', 'pnPlace'), day = el('time', 'pnDay'), run = el('span', 'pnRun')
  place.id = 'presentPlace'; run.id = 'presentClock'
  run.setAttribute('role', 'timer')
  const pause = talkButton('pause', () => window.Present.clock('toggle')), reset = talkButton('reset', () => window.Present.clock('reset'))
  pause.id = 'presentPause'; reset.id = 'presentReset'
  const show = el('button', 'pnShow')
  show.id = 'presentAudience'; show.type = 'button'
  show.onclick = () => window.Present.audience()
  const times = el('div', 'pnTimes'), timer = el('div', 'pnTimer')
  timer.append(run, pause, reset)
  times.append(day, timer, show)
  top.append(place, el('span', 'pnTitle', docTitle), times)
  const now = viewPane('presentNow'), next = viewPane('presentNextSlide', 'presentation.nextSlide')
  now.pane.setAttribute('role', 'group'); now.pane.setAttribute('aria-label', t('presentation.now'))
  now.stage = inkStage(); now.frame.append(now.stage.box, el('span', 'pnBlank'))
  const notes = el('div', 'pnNotes')
  notes.id = 'presentNotes'; notes.tabIndex = 0
  notes.setAttribute('role', 'region'); notes.setAttribute('aria-label', t('presentation.notes'))
  side.append(next.pane, el('h2', '', t('presentation.notes')), notes)
  box.append(top, now.pane, side)
  Object.assign(box, { parts: { place, day, run, pause, show, now, next, notes } })
  document.body.append(box)
  viewTick = setInterval(viewClock, 500)
}
function viewPane(id, key) {
  const pane = el('div', 'pnPane'), head = key && el('h2', '', t(key)), room = el('div', 'pnRoom'), frame = el('div', 'pnFrame'), canvas = el('canvas')
  pane.id = id
  canvas.width = canvas.height = 0
  canvas.setAttribute('role', 'img')
  frame.append(canvas); room.append(frame); pane.append(...head ? [head] : [], room)
  return { pane, head, room, frame, canvas }
}
function viewClose() {
  if (!viewBox) return
  clearInterval(viewTick)
  inkStages.delete(viewBox.parts.now.stage)
  viewBox.remove()
  viewBox = null
}
function viewClock() {
  if (!viewBox) return
  const { day, run } = viewBox.parts
  day.textContent = clockDay(new Date())
  run.textContent = clockText(window.Present.clock())
}
const viewFit = (room, ratio) => Math.max(1, Math.min(room.clientWidth, room.clientHeight / ratio))
async function viewSlide(p, k, label) { // copies the page drawn for the audience, so both always look the same
  const n = viewN, ratio = window.Present.ratio(k)
  const width = viewFit(p.room, ratio)
  p.frame.style.width = width + 'px'; p.frame.style.height = width * ratio + 'px'
  p.canvas.setAttribute('aria-label', label)
  const from = await window.Present.canvas(k)
  if (n !== viewN || !viewBox || !from) return
  const w = Math.round(width * devicePixelRatio), h = Math.round(width * ratio * devicePixelRatio)
  p.canvas.width = w; p.canvas.height = h
  const ctx = p.canvas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(from, 0, 0, w, h)
  p.canvas.dataset.page = k + 1
}
function viewPaint() {
  if (!viewBox) return
  viewN++
  const P = window.Present, { place, pause, show, now, next, notes } = viewBox.parts, at = P.where(), k = P.page() - 1, more = k + 1 < P.pages()
  place.textContent = t('presentation.slide', { n: at.slide, all: at.slides }) + (at.steps > 1 ? ' · ' + t('presentation.step', { n: at.step, all: at.steps }) : '')
  const run = P.running(), label = t(run ? 'presentation.pause' : 'presentation.resume')
  pause.innerHTML = TALK_ICONS[run ? 'pause' : 'play']; pause.title = label; pause.setAttribute('aria-label', label)
  show.hidden = !!window.pvWinDoc && (!P.canFull || !!window.pvWinDoc.fullscreenElement) // only where a click here does something
  show.textContent = t(window.pvWinDoc ? 'presentation.audienceFull' : 'presentation.audience')
  now.frame.dataset.blank = P.blank()
  now.frame.lastChild.textContent = P.blank() ? t(P.blank() === 'black' ? 'presentation.isBlack' : 'presentation.isWhite') : ''
  next.head.textContent = t(!more ? 'presentation.end' : at.step < at.steps ? 'presentation.nextStep' : 'presentation.nextSlide')
  next.room.hidden = !more
  next.room.style.setProperty('--next', P.ratio(k + 1))
  const text = P.notes()
  if (notes.dataset.text !== text || !notes.firstChild) {
    notes.dataset.text = text
    notes.classList.toggle('none', !text)
    notes.textContent = text || t('presentation.noNotes', { code: '#metadata[…] <note>' })
    notes.scrollTop = 0
  }
  viewClock()
  viewSlide(now, k, t('preview.pageLabel', { n: k + 1 }))
  if (more) viewSlide(next, k + 1, t('preview.pageLabel', { n: k + 2 }))
}

// Overview
function gridOpen() {
  const box = gridBox = el('div')
  box.id = 'presentGrid'
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', t('presentation.overview'))
  document.body.append(box)
  gridPaint()
  box.querySelector('[aria-current]')?.focus()
}
function gridClose() {
  gridObs?.disconnect(); gridObs = null
  gridBox?.remove(); gridBox = null
}
function gridPaint() { // also after a compile while it is open
  if (!gridBox) return
  const P = window.Present, focus = gridBox.contains(document.activeElement) ? +document.activeElement.dataset.slide : -1, near = new Set()
  if (gridPdf !== oldPdf) { gridPdf = oldPdf; gridThumbs = new Map() }
  gridObs?.disconnect()
  gridObs = new IntersectionObserver(seen => {
    for (const s of seen) near[s.isIntersecting ? 'add' : 'delete'](s.target)
    gridDraw(near)
  }, { root: gridBox, rootMargin: '50% 0' + 'px' })
  gridBox.replaceChildren(...P.slides().map((slide, i) => {
    const b = el('button'), pic = el('span', 'pgPic'), n = el('span', 'pgNum', String(i + 1)), steps = slide.last - slide.first + 1
    b.type = 'button'; b.dataset.slide = i
    b.setAttribute('aria-label', t('presentation.slide', { n: i + 1, all: P.slides().length }))
    if (i === P.slide()) b.setAttribute('aria-current', 'true')
    pic.style.aspectRatio = 1 / P.ratio(slide.last)
    if (steps > 1) n.append(el('small', '', t('presentation.steps', { n: steps })))
    if (gridThumbs.has(slide.last)) pic.append(gridThumbs.get(slide.last))
    b.append(pic, n)
    b.onclick = () => { P.closeLayer(); P.go(slide.first) }
    gridObs.observe(b)
    return b
  }))
  if (focus >= 0) gridBox.children[Math.min(focus, gridBox.children.length - 1)]?.focus()
}
async function gridDraw(near) { // one after the other, only tiles near the visible part, so 200 slides open as fast as 5
  if (gridBusy) return
  gridBusy = true
  try {
    for (;;) {
      const pdf = oldPdf, b = [...near].filter(x => x.isConnected && !x.querySelector('canvas')).sort((x, y) => x.dataset.slide - y.dataset.slide)[0]
      if (!b || !gridBox || !pdf || pdf !== gridPdf) return
      const k = window.Present.slides()[b.dataset.slide]?.last
      if (k === undefined) return
      const page = await pdf.getPage(k + 1), one = page.getViewport({ scale: 1 }), c = document.createElement('canvas')
      const viewport = page.getViewport({ scale: Math.max(1, b.clientWidth) * Math.min(2, devicePixelRatio) / one.width })
      c.width = Math.ceil(viewport.width); c.height = Math.ceil(viewport.height)
      await page.render({ canvasContext: c.getContext('2d'), viewport }).promise
      if (pdf !== gridPdf) continue
      gridThumbs.set(k, c)
      b.firstChild.replaceChildren(c)
    }
  } catch (e) { console.warn('overview', e) } // the PDF was replaced meanwhile: gridPaint starts again
  finally { gridBusy = false }
}
function gridKey(e) { // arrows move the focus, Enter is the button's own click
  if (e.key === 'Enter' && !e.isTrusted) { gridBox.querySelector(':focus')?.click(); return true } // pressed in the audience's window
  const all = [...gridBox.children], at = all.indexOf(document.activeElement), cols = all.filter(b => b.offsetTop === all[0]?.offsetTop).length
  const to = { ArrowRight: at + 1, ArrowLeft: at - 1, ArrowDown: at + cols, ArrowUp: at - cols, Home: 0, End: all.length - 1, PageDown: at + 3 * cols, PageUp: at - 3 * cols }[e.key]
  if (to === undefined) return e.key === 'Tab'
  all[Math.max(0, Math.min(all.length - 1, to))]?.focus()
  return true
}

// Keys
const TALK_KEYS = [['→|↓|Space', 'presentation.next'], ['←|↑', 'presentation.prev'], ['Home|End', 'presentation.kEnds'], ['O|G', 'presentation.overview'], ['S', 'presentation.presenter'],
  ['F', 'presentation.fullscreen'], ['L', 'presentation.laser'], ['P', 'presentation.pen'], ['U', 'presentation.undo'], ['E', 'presentation.clear'],
  ['B', 'presentation.black'], ['W', 'presentation.white'], ['T', 'presentation.kClock'], ['?', 'presentation.help'], ['Esc', 'presentation.exit']]
function helpCard() {
  const card = el('div', 'talkCard'), list = el('dl')
  card.id = 'presentHelp'
  card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', t('presentation.help'))
  card.tabIndex = -1
  for (const [keys, key] of TALK_KEYS) {
    const names = el('dt')
    for (const k of keys.split('|')) names.append(el('kbd', '', k === 'Space' ? t('presentation.space') : k))
    list.append(names, el('dd', '', t(key)))
  }
  card.append(el('h2', '', t('presentation.help')), list, el('p', '', t('presentation.kHold')))
  return card
}
