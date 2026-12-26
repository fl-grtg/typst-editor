// --- Presentation mode: rendered pages one at a time (distinct from read) ---
// Self-contained: builds its own button + toolbar (shell untouched, same pattern as pvBar).
// One screen: the preview column fills the window. Presenter view: that column moves into the preview window
// (preview-window.js) for the audience, and this window shows present-view.js. Keys, page and clock live here.
const talkSvg = path => '<svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + '</svg>'
const TALK_ICONS = {
  prev: talkSvg('<path d="M10 3L5 8l5 5"/>'), next: talkSvg('<path d="M6 3l5 5-5 5"/>'), exit: talkSvg('<path d="M4 4l8 8M12 4l-8 8"/>'),
  overview: talkSvg('<rect x="2.5" y="3" width="4.5" height="4" rx=".8"/><rect x="9" y="3" width="4.5" height="4" rx=".8"/><rect x="2.5" y="9" width="4.5" height="4" rx=".8"/><rect x="9" y="9" width="4.5" height="4" rx=".8"/>'),
  laser: talkSvg('<circle cx="8" cy="8" r="2" fill="currentColor"/><path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2"/>'),
  pen: talkSvg('<path d="M2.8 13.2l.7-3L10.8 2.9a1.2 1.2 0 0 1 1.7 0l.6.6a1.2 1.2 0 0 1 0 1.7l-7.3 7.3z"/>'),
  undo: talkSvg('<path d="M3 6.5h6.5a3.2 3.2 0 0 1 0 6.4H7M5.6 3.7L2.8 6.5l2.8 2.8"/>'),
  clear: talkSvg('<path d="M6.2 13L2.6 9.4a1 1 0 0 1 0-1.4l5-5a1 1 0 0 1 1.4 0l3.7 3.7a1 1 0 0 1 0 1.4L7.8 13zM5.2 5.5l5 5M6 13h7"/>'),
  black: talkSvg('<rect x="1.8" y="3" width="12.4" height="8.4" rx="1.2" fill="currentColor"/><path d="M5.5 13.6h5"/>'),
  presenter: talkSvg('<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.4"/><path d="M9.6 2.8v10.4M11.4 5.8h1M11.4 8h1M11.4 10.2h1"/>'),
  remote: talkSvg('<rect x="4.4" y="1.6" width="7.2" height="12.8" rx="1.6"/><path d="M7.3 12h1.4"/>'),
  help: talkSvg('<path d="M5.9 6a2.2 2.2 0 1 1 3.1 2c-.7.3-1 .8-1 1.6"/><path d="M8 12.2v.1"/>'),
  pause: talkSvg('<path d="M5.8 3.8v8.4M10.2 3.8v8.4"/>'), play: talkSvg('<path d="M5 3.4L12 8l-7 4.6z"/>'), reset: talkSvg('<path d="M3.2 8a4.8 4.8 0 1 0 1.5-3.5L3 6.1M3 2.8v3.3h3.3"/>'),
}
const TALK_NAMES = { prev: 'presentation.prev', next: 'presentation.next', exit: 'presentation.exit', overview: 'presentation.overview', laser: 'presentation.laser', pen: 'presentation.pen',
  undo: 'presentation.undo', clear: 'presentation.clear', black: 'presentation.black', presenter: 'presentation.presenter', remote: 'presentation.remote', help: 'presentation.help', reset: 'presentation.reset' }
const TALK_KEY = { overview: 'O', laser: 'L', pen: 'P', undo: 'U', clear: 'E', black: 'B', presenter: 'S', help: '?', pause: 'T' }
function talkButton(name, fn) {
  const b = document.createElement('button'), label = TALK_NAMES[name] ? t(TALK_NAMES[name]) : ''
  b.type = 'button'
  b.innerHTML = TALK_ICONS[name]
  b.title = label + (TALK_KEY[name] ? ' (' + TALK_KEY[name] + ')' : ''); b.setAttribute('aria-label', label)
  b.onmousedown = e => e.preventDefault() // the focus stays: Space keeps turning pages after a click
  b.onclick = fn
  return b
}
let deckEnd = null // answers the running question to the compile worker, see deckAsk
async function deckAsk() { // slide marks and notes of the document as it is on screen
  if (!docId || tplName || !pvSrcList().some(s => DECK_NOTES.test(s.text))) return []
  const file = DECK_FILE, source = deckSource(docMain())
  if (pvWorkerFail) return window.$typst ? deckMarks(window.$typst, file, source).catch(() => []) : []
  return new Promise(done => {
    pvTail = pvTail.then(() => new Promise(next => { // in line with the compiles, they share the worker's files
      if (!pvWorker || !pvWorkerOk) { next(); done([]); return }
      const late = setTimeout(() => deckEnd?.([]), 60_000)
      deckEnd = marks => { clearTimeout(late); deckEnd = null; next(); done(marks) }
      pvWorker.postMessage({ cmd: 'deck', file, source })
    }))
  })
}
// NOTE: leading semicolon is load-bearing: the statement before may end without one.
;(function () {
  'use strict'
  let on = false, idx = 0, chosen = 0, first = 0, seen = false, prevView = 'split', prevTop = 0, bar = null, count = null, guard = false, fullscreenOwned = false, exiting = false
  let presenter = false, blank = '', clock = talkClock(0), marks = [], deck = deckRead([], 0), marksN = 0, warmN = 0, warmT = 0
  let ended = null, escAt = 0 // ended: the last talk: document, slide, time, clock and where the preview was left
  let layer = null, stage = null, cover = null // layer: the open card or overview { box, close, button }
  const pages = () => {
    const pv = $('preview')
    if (!pv) return []
    const slots = pv.querySelectorAll('.pvPage')
    return slots.length ? [...slots] : [...pv.querySelectorAll('canvas')]
  }
  const ratioOf = k => { const p = pages()[k]; return p ? +p.dataset.r || p.height / p.width || 1 : 9 / 16 }
  const slideAt = () => deck.of[idx] ?? idx
  function where() { // slide and step, both from 1
    const s = deck.slides[slideAt()] || { first: idx, last: idx }
    return { slide: slideAt() + 1, slides: Math.max(1, deck.slides.length), step: idx - s.first + 1, steps: s.last - s.first + 1 }
  }
  function show(i, announce) {
    const ps = pages()
    if (!ps.length) return false
    const n = Math.max(0, Math.min(ps.length - 1, i)), changed = !seen || n !== idx
    if (seen && changed && announce !== false) blank = '' // moving on brings the slide back
    idx = n; seen = true
    if (announce !== false) chosen = n
    if (deck.of.length !== ps.length) deck = deckRead(marks, ps.length)
    ps.forEach((p, k) => { p.hidden = k !== n })
    fit(); repaint()
    if (announce !== false && changed) window.dispatchEvent(new CustomEvent('present-page', { detail: { page: idx + 1, pages: ps.length } }))
    return true
  }
  function repaint() { // everything that shows the state of the talk
    if (!on) return
    const at = where()
    if (count && count.dataset.at !== Object.values(at).join()) { // a repeated text would be read out again
      count.dataset.at = Object.values(at).join()
      count.textContent = t('presentation.counter', { page: at.slide, pages: at.slides })
      if (at.steps > 1) { const s = document.createElement('small'); s.textContent = at.step + '/' + at.steps; s.title = t('presentation.step', { n: at.step, all: at.steps }); s.setAttribute('role', 'img'); s.setAttribute('aria-label', s.title); count.append(s) }
    }
    if (bar) {
      for (const [id, active] of [['presentLaser', inkTool === 'laser'], ['presentPen', inkTool === 'pen'], ['presentBlack', !!blank], ['presentPresenter', presenter]]) bar.querySelector('#' + id)?.setAttribute('aria-pressed', String(active))
      const pens = bar.querySelector('#presentPens')
      pens.hidden = inkTool !== 'pen'
      for (const b of pens.querySelectorAll('[data-color]')) b.setAttribute('aria-pressed', String(b.dataset.color === inkColor))
    }
    if (cover) cover.dataset.blank = blank
    inkPaint(); viewPaint(); remotePush()
  }
  function fit() {
    if (!on || exiting) return
    const pv = $('preview'), p = pages()[idx]
    if (!p) return
    const ratio = ratioOf(idx)
    const width = Math.max(1, Math.min(pv.clientWidth, pv.clientHeight / ratio))
    p.style.width = width + 'px'; p.style.height = width * ratio + 'px'
    if (stage) { stage.box.style.width = width + 'px'; stage.box.style.height = width * ratio + 'px' }
    clearTimeout(warmT)
    warmT = setTimeout(warm, 60)
  }
  // Pixels per point the drawn page needs: the audience's window and the presenter's copy both show it.
  function scale(w, h) {
    const pv = $('preview'), room = presenter && viewBox?.parts.now.room
    const need = (box, dpr) => box ? Math.min(box.clientWidth / w, box.clientHeight / h) * dpr : 0
    return Math.max(need(pv, pv?.ownerDocument.defaultView?.devicePixelRatio || 1), need(room, devicePixelRatio))
  }
  async function canvas(k) { // the page once it is drawn, sharp enough for this talk
    for (let i = 0; i < 300; i++) {
      const s = pvSlots[k]
      if (!on || !s || !oldPdf) return null
      if (!s.dataset.busy) {
        const c = s.firstChild, w = +s.dataset.w || 1
        if (s.dataset.done && Math.abs((+c.dataset.s || 0) - pvRasterScale(w, w * ratioOf(k))) < .05) return c
        await pvDraw(s, oldPdf, shownN, false, !!s.dataset.done).catch(() => {})
        if (s.dataset.done && !s.dataset.busy) return s.firstChild
      }
      await new Promise(done => pvSetTimeout(done, 40)) // drawn by the preview itself, or a new compile takes over
    }
    return null
  }
  async function warm() { // this slide and its neighbours are ready before anybody asks; far ones give their memory back
    const n = ++warmN
    for (const k of [idx, idx + 1, idx - 1]) { if (n !== warmN || !on) return; if (pvSlots[k]) await canvas(k) }
    if (n === warmN && on) pvSlots.forEach((s, k) => { if (Math.abs(k - idx) > 2) pvEvict(s) })
  }
  async function readDeck() { // notes and steps follow the slides, a talk never waits for them
    const n = ++marksN, got = await deckAsk()
    if (n !== marksN || !on) return
    marks = got; deck = deckRead(marks, pages().length)
    gridPaint(); repaint()
  }
  addEventListener('resize', () => { fit(); repaint() })
  function firstVisible() {
    const pv = $('preview')
    if (!pv) return 0
    const top = pv.getBoundingClientRect().top, ps = pages()
    for (let i = 0; i < ps.length; i++) if (ps[i].getBoundingClientRect().bottom > top + 1) return i
    return 0
  }
  function buildBar() {
    if (bar) bar.remove()
    bar = document.createElement('div')
    bar.id = 'presentBar'
    bar.setAttribute('role', 'toolbar')
    bar.setAttribute('aria-label', t('presentation.toolbar'))
    const add = (name, id, fn) => { const b = talkButton(name, fn); b.id = id; bar.append(b); return b }
    const gap = () => { const s = document.createElement('i'); bar.append(s) }
    add('prev', 'presentPrev', () => show(idx - 1))
    count = document.createElement('span')
    count.id = 'presentCount'
    count.setAttribute('role', 'status')
    count.setAttribute('aria-live', 'polite')
    bar.append(count)
    add('next', 'presentNext', () => show(idx + 1))
    gap()
    add('overview', 'presentOverview', () => toggleLayer('overview'))
    add('laser', 'presentLaser', () => inkUse('laser'))
    add('pen', 'presentPen', () => inkUse('pen'))
    const pens = document.createElement('span')
    pens.id = 'presentPens'
    pens.setAttribute('role', 'group'); pens.setAttribute('aria-label', t('presentation.pen'))
    for (const [color, key] of INK_COLORS) {
      const b = document.createElement('button')
      b.type = 'button'; b.dataset.color = color; b.style.setProperty('--pen', color)
      b.title = t(key); b.setAttribute('aria-label', b.title)
      b.onmousedown = e => e.preventDefault()
      b.onclick = () => { inkColor = color; repaint() }
      pens.append(b)
    }
    const undo = talkButton('undo', inkUndo), clear = talkButton('clear', inkClear)
    undo.id = 'presentUndo'; clear.id = 'presentClear'
    pens.append(undo, clear)
    bar.append(pens)
    add('black', 'presentBlack', () => setBlank('black'))
    gap()
    add('presenter', 'presentPresenter', () => setPresenter(!presenter))
    if (docId && user) add('remote', 'presentRemote', () => toggleLayer('remote'))
    add('help', 'presentHelpBtn', () => toggleLayer('help'))
    add('exit', 'presentExit', exit)
    document.body.appendChild(bar)
  }
  function relabel() { // language switch (parent calls Present.relabel from refreshLang, see ui-contract)
    const b = $('presentBtn')
    if (b) { const s = t('presentation.enter'); b.title = s; b.setAttribute('aria-label', s) }
    if (!bar) return
    closeLayer()
    buildBar()
    if (presenter) { viewClose(); viewOpen() }
    fit(); repaint()
  }
  const LAYERS = { overview: { open: gridOpen, close: gridClose, button: 'presentOverview' }, remote: { card: remoteCard, button: 'presentRemote' }, help: { card: helpCard, button: 'presentHelpBtn' } }
  function toggleLayer(name) {
    const was = layer?.name
    closeLayer()
    if (was === name) return
    const l = LAYERS[name]
    if (l.card) { const box = l.card(); document.body.append(box); layer = { name, box, close: () => box.remove() }; box.focus() }
    else { l.open(); layer = { name, box: gridBox, close: l.close } }
    $(l.button)?.setAttribute('aria-expanded', 'true')
  }
  function closeLayer() { // true: something was open
    if (!layer) return false
    const l = layer, inside = l.box.contains(document.activeElement)
    layer = null
    l.close()
    $(LAYERS[l.name].button)?.removeAttribute('aria-expanded')
    if (inside) (presenter ? viewBox : $('preview'))?.focus({ preventScroll: true })
    return true
  }
  document.addEventListener('pointerdown', e => { if (layer && layer.name !== 'overview' && !layer.box.contains(e.target) && !e.target.closest('#presentBar,#toast')) closeLayer() }, true)
  function setBlank(color) { blank = blank === color ? '' : color; repaint() }
  function setClock(action) {
    if (action) { clock = (action === 'reset' ? clockReset : clockToggle)(clock, Date.now()); repaint() }
    return clockAt(clock, Date.now())
  }
  async function setPresenter(v) {
    if (!on || presenter === v || (v && mobileLayout.matches)) return
    closeLayer()
    presenter = v
    document.body.classList.toggle('presenter', v)
    if (v) {
      viewOpen(); fit(); repaint()
      viewBox.focus({ preventScroll: true })
      await audience()
    } else {
      if (pvWin?.talk) pvWinClose()
      viewClose(); fit(); repaint()
      $('preview').focus()
    }
  }
  async function audiencePlace() { // fills the other screen where the browser can tell (Chromium, asks once); else a window to drag there
    try {
      if (screen.isExtended && window.getScreenDetails) {
        const all = await getScreenDetails(), s = all.screens.find(x => x !== all.currentScreen)
        if (s) return { x: s.availLeft, y: s.availTop, w: s.availWidth, h: s.availHeight }
      }
    } catch (e) {} // not allowed
    const w = Math.round(Math.min(960, screen.availWidth * .6))
    return { x: screenX + 60, y: screenY + 60, w, h: Math.round(w * ratioOf(idx)) }
  }
  async function audience() { // opens the audience's window, or makes the open one fill its screen
    if (!on || !presenter) return
    if (pvWin) {
      // the click happened here: Chromium lets it count over there
      try { pvWin.win.postMessage('fullscreen', { targetOrigin: location.origin, delegate: 'fullscreen' }) } catch (e) { toast(t('presentation.audienceHow')) }
      return
    }
    const place = await audiencePlace()
    if (!on || !presenter || pvWin) return
    fullscreenOwned = false // browsers leave full screen for a new window: that is not the end of the talk
    if (!pvWinOpen(place)) { toast({ message: t('presentation.blocked'), type: 'warning', duration: 15000, action: { label: t('common.retry'), onClick: audience } }); return }
    const { win } = pvWin
    win.document.addEventListener('fullscreenchange', repaint)
    win.addEventListener('message', () => full(win.document, () => toast(t('presentation.audienceHow'))))
    fit(); repaint()
  }
  let canFull = false // may a click in this window put the audience's one in full screen? Only browsers that know the option read it
  window.postMessage('', { targetOrigin: location.origin, get delegate() { canFull = true } })
  function full(doc, failed) {
    const root = doc.documentElement, ask = root.requestFullscreen || root.webkitRequestFullscreen
    return Promise.resolve(ask ? ask.call(root) : Promise.reject(new Error())).catch(() => failed?.())
  }
  function toggleFull() { // in the window that has the focus
    const doc = window.pvWinDoc?.hasFocus() ? window.pvWinDoc : document
    if (doc.fullscreenElement) { fullscreenOwned = false; doc.exitFullscreen().catch(() => {}) }
    else if (presenter && doc === document && pvWin) audience()
    else full(doc)
  }
  function enter() {
    if (on) return false
    if (!pages().length) { toast(t('presentation.noPages')); return false }
    if (window.pvWinDoc) pvWinClose() // slides take over the main window
    prevView = document.body.classList.contains('read') ? 'read' : document.body.classList.contains('editonly') ? 'editor' : 'split'
    prevTop = $('preview') ? $('preview').scrollTop : 0
    on = true; seen = false; idx = ended?.doc === docId && ended.top === prevTop ? Math.min(ended.page, pages().length - 1) : firstVisible() // not scrolled since: the last slide cannot reach the top
    first = idx; escAt = 0
    blank = ''; clock = ended?.doc === docId && Date.now() - ended.at < 60_000 ? ended.clock : talkClock(Date.now()); // started again right away: the same talk goes on
     marks = []; deck = deckRead([], pages().length)
    document.body.classList.add('present-switch', 'present')
    stage = inkStage(); stage.box.id = 'presentStage'
    cover = document.createElement('div'); cover.id = 'presentCover'
    const hint = document.createElement('button'); hint.id = 'presentHint'; hint.type = 'button'; hint.textContent = t('presentation.audienceHint')
    hint.onclick = () => full(hint.ownerDocument)
    $('rightCol').append(stage.box, cover, hint)
    buildBar(); show(idx); readDeck(); stayAwake(true)
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement
    const reqFs = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen
    if (!fsEl && reqFs) {
      fullscreenOwned = true
      Promise.resolve(reqFs.call(document.documentElement)).then(() => { if (!on && (document.fullscreenElement || document.webkitFullscreenElement)) return (document.exitFullscreen || document.webkitExitFullscreen)?.call(document); navigator.keyboard?.lock?.(['Escape'])?.catch(() => {}); fit() }).catch(() => { fullscreenOwned = false }).finally(endSwitch)
    } else endSwitch()
    window.dispatchEvent(new CustomEvent('present-enter', { detail: { page: idx + 1, pages: pages().length } }))
    const x = $('preview')
    if (x) x.focus()
    return true
  }
  function endSwitch() { requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove('present-switch'))) }
  function exit() {
    if (!on) return false
    closeLayer()
    document.body.classList.add('present-switch'); exiting = true
    const exitFs = document.exitFullscreen || document.webkitExitFullscreen
    if (fullscreenOwned && (document.fullscreenElement || document.webkitFullscreenElement) && exitFs) {
      fullscreenOwned = false
      Promise.resolve(exitFs.call(document)).then(exit, exit)
      return true
    }
    const page = idx === first ? null : pages()[idx] // the preview shows the slide the talk stopped at
    ended = { doc: docId, page: idx, at: Date.now(), clock, top: -1 }
    on = false; seen = false; exiting = false
    activeToasts.filter(x => x.replaceGroup() === 'talk').forEach(x => x.dismiss(true, false))
    clearTimeout(warmT); marksN++
    remoteStop(); stayAwake(false); navigator.keyboard?.unlock?.()
    document.body.classList.remove('present', 'presenter')
    fullscreenOwned = false
    inkTool = ''; inkHeld = false; inkStages.delete(stage)
    for (const id of ['presentStage', 'presentCover', 'presentHint']) $(id)?.remove()
    stage = cover = null
    if (presenter) { presenter = false; viewClose() }
    pages().forEach(p => { p.hidden = false })
    if (bar) { bar.remove(); bar = null; count = null }
    if (pvWin?.talk) pvWinClose(prevView)
    if ($('preview')) $('preview').scrollTop = prevTop
    const id = prevView === 'editor' ? 'vEdit' : prevView === 'read' ? 'vRead' : 'vSplit'
    const b = $(id)
    if (b && !b.classList.contains('on')) b.click() // prior mode back via existing control (no sync logic here)
    if (typeof pvRelayout === 'function') { try { pvRelayout() } catch (e) {} }
    if (page) $('preview').scrollTop += page.getBoundingClientRect().top - $('preview').getBoundingClientRect().top
    ended.top = $('preview')?.scrollTop
    endSwitch()
    window.dispatchEvent(new CustomEvent('present-exit'))
    return true
  }
  document.addEventListener('keydown', e => { // capture: runs before the editor Esc chain (modal still wins)
    if (!on) return
    // Any open dialog owns Escape and the arrow/space keys; otherwise Esc would exit the
    // presentation while leaving the dialog open and Space would page behind the backdrop.
    if (['modal', 'helpOverlay', 'setPop'].some(id => { const n = $(id); return n && n.style.display !== 'none' }) || $('keySecret')) return
    const done = () => { e.preventDefault(); e.stopPropagation() }
    if (e.key === 'F5') { done(); return } // many clickers send it for "start"; a reload would end the talk
    if (e.key === 'Escape') {
      done()
      if (e.repeat || closeLayer()) return
      if (presenter && Date.now() - escAt > 3000) { escAt = Date.now(); toast({ message: t('presentation.escAgain'), replaceGroup: 'talk' }) } // a slip must not close the audience's window
      else exit()
      return
    }
    const at = e.target, tag = (at && at.tagName) || ''
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'z') { done(); inkUndo(); return }
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
    if (layer?.name === 'overview') {
      if (key === 'o' || key === 'g') { done(); closeLayer() } else if (gridKey(e)) { if (key !== 'Tab') done() }
      else if (key === '?') done()
      return
    }
    if ((key === ' ' || key === 'Enter') && at?.matches?.('button:focus-visible')) return // reached with Tab: the key presses it
    const letters = {
      o: () => toggleLayer('overview'), g: () => toggleLayer('overview'), l: () => inkLaserKey(true, e.repeat), p: () => inkUse('pen'), e: inkClear, u: inkUndo,
      b: () => setBlank('black'), '.': () => setBlank('black'), w: () => setBlank('white'), s: () => setPresenter(!presenter), f: toggleFull, t: () => setClock('toggle'), '?': () => toggleLayer('help'),
    }
    if (letters[key]) { done(); if (!e.repeat || key === 'l') letters[key](); return }
    if (key.startsWith('Arrow') && /^(ArrowUp|ArrowDown)$/.test(key) && at?.id === 'presentNotes' && at.scrollHeight > at.clientHeight) return // long notes scroll
    let d = 0
    if (key === 'ArrowRight' || key === 'ArrowDown' || key === 'PageDown' || (key === ' ' && !e.shiftKey)) d = 1
    else if (key === 'ArrowLeft' || key === 'ArrowUp' || key === 'PageUp' || (key === ' ' && e.shiftKey)) d = -1
    else if (key === 'Home') { done(); show(0); return }
    else if (key === 'End') { done(); show(pages().length - 1); return }
    else return
    done()
    show(idx + d)
  }, true)
  document.addEventListener('keyup', e => { if (on && e.key?.toLowerCase() === 'l') inkLaserKey(false) }, true)
  document.addEventListener('fullscreenchange', () => {
    if (!on || !fullscreenOwned || document.fullscreenElement) { fit(); return }
    if (layer) { fullscreenOwned = false; closeLayer(); fit() } else exit() // Esc without the key lock above
  })
  document.addEventListener('visibilitychange', () => { if (on) stayAwake(true) }) // the browser drops it in a hidden tab
  document.addEventListener('mousemove', e => { if (on && bar) bar.classList.toggle('near', e.clientY > innerHeight - uiPx(100) && Math.abs(e.clientX - innerWidth / 2) < bar.offsetWidth / 2 + uiPx(80)) })
  let tx0 = null
  document.addEventListener('touchstart', e => { if (on && e.touches.length === 1) tx0 = e.touches[0].clientX }, { passive: true })
  document.addEventListener('touchend', e => { // swipe between pages (buttons stay for a11y)
    if (!on || tx0 === null || inkUsed || presenter || layer) { tx0 = null; return }
    const dx = e.changedTouches[0].clientX - tx0
    tx0 = null
    if (Math.abs(dx) > 40) show(idx + (dx < 0 ? 1 : -1))
  })
  function armObserver() { // render/doc switch replaces preview children: re-pin or leave (old callbacks never drive the new view)
    const pv = $('preview')
    if (!pv) return
    new MutationObserver(() => {
      if (!on || guard) return
      guard = true
      try {
        const ps = pages()
        if (!ps.length) exit()
        else { deck = deckRead(marks, ps.length); show(chosen, false); gridPaint(); readDeck() }
      } finally { guard = false }
    }).observe(pv, { childList: true })
  }
  function armButton() { // entry point next to the zoom pill (no shell change, same pattern as pvBar)
    if ($('presentBtn')) return
    const tools = $('pvTools')
    if (!tools) { setTimeout(armButton, 1000); return }
    const b = document.createElement('button')
    b.id = 'presentBtn'
    b.innerHTML = '<svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4 2.5L13 8l-9 5.5z"/></svg>'
    const s = t('presentation.enter')
    b.title = s; b.setAttribute('aria-label', s)
    b.onclick = () => (on ? exit() : enter())
    const grp = tools.querySelector('.grp')
    if (grp) grp.appendChild(b)
    else tools.appendChild(b)
  }
  window.Present = {
    enter, exit, toggle: () => (on ? exit() : enter()), isOn: () => on, page: () => idx + 1, pages: () => pages().length, go: i => show(i), relabel,
    slide: slideAt, slides: () => deck.slides, where, ratio: (k = idx) => ratioOf(k), notes: () => deck.notes[idx] || '', scale, canvas, repaint, audience, closeLayer,
    layer: () => layer?.box, canFull, blank: color => { if (color) setBlank(color); return blank }, clock: setClock, running: () => !!clock.since, presenter: setPresenter,
    fit: () => { fit(); repaint() },
  }
  armObserver()
  armButton()
})()
