// --- Preview windows: clone the preview column into same-origin popups ---
// Every click on the pvTools button opens one more window and switches the
// main window to the editor; view switches afterwards never close them.
let pvWins = new Set()
let pvWinObs = null, pvWinSyncRaf = 0, pvWinSyncFull = false, pvWinSyncIdx = new Set(), pvWinTimer = 0

function pvWinGeometry(win) {
  if (!win || win.closed) return null
  try {
    const g = { x: win.screenX, y: win.screenY, w: win.innerWidth, h: win.innerHeight }
    return [g.x, g.y, g.w, g.h].every(Number.isFinite) && g.w > 100 && g.h > 100 ? g : null
  } catch (e) { return null }
}
function pvWinSaveGeometry(win) {
  const g = pvWinGeometry(win)
  if (g) lsSet('typst_pvwin', JSON.stringify(g))
}
function pvWinOpenGeometry() {
  let g = null, haveSaved = false
  try {
    const saved = JSON.parse(localStorage.getItem('typst_pvwin') || 'null')
    if (saved && [saved.x, saved.y, saved.w, saved.h].every(Number.isFinite) && saved.w > 100 && saved.h > 100) { g = saved; haveSaved = true }
  } catch (e) {}
  if (!g) {
    const rc = $('rightCol')
    g = {
      x: window.screenX + window.outerWidth,
      y: window.screenY,
      w: Math.round((rc && rc.clientWidth) || window.outerWidth * .45),
      h: window.innerHeight,
    }
  }
  const off = pvWins.size * 36 // cascade so repeated popups do not stack exactly
  return { x: g.x + off, y: g.y + off, w: g.w, h: g.h, saved: haveSaved }
}
function pvWinMirrorHtml(e) {
  if (!e.win || e.win.closed) return
  const from = document.documentElement, to = e.doc.documentElement
  const lang = to.getAttribute('lang')
  for (const a of [...to.attributes]) to.removeAttribute(a.name)
  for (const a of from.attributes) to.setAttribute(a.name, a.value)
  if (to.getAttribute('lang') !== lang) { applyI18n(e.doc); pvWinMirrorTitle(e) }
}
function pvWinMirrorBody(e) {
  if (!e.win || e.win.closed) return
  const skip = new Set(['file-view', 'pvout', 'pvwin', 'read', 'editonly', 'present', 'present-switch'])
  const classes = [...document.body.classList].filter(c => !skip.has(c))
  e.doc.body.className = ['pvwin', ...classes].join(' ')
}
function pvWinMirrorTitle(e) {
  if (!e.win || e.win.closed) return
  e.doc.title = t('preview.windowTitle', { title: document.title })
}
function pvWinWatchDpr(e) {
  if (!e.win || e.win.closed) return
  try {
    e.mql = e.win.matchMedia('(resolution: ' + (e.win.devicePixelRatio || 1) + 'dppx)')
    e.mql.addEventListener('change', () => { pvQueueRescale(); pvWinSyncFull = true; pvWinSchedule(); pvWinWatchDpr(e) }, { once: true })
  } catch (err) {}
}
function pvWinCopyCanvas(s, d) {
  if (d.width !== s.width) d.width = s.width
  if (d.height !== s.height) d.height = s.height
  if (s.width > 1 && s.height > 1) try { d.getContext('2d').drawImage(s, 0, 0) } catch (err) {}
}
function pvWinPaintCanvases(s, d) {
  if (s.nodeType === 1 && s.tagName === 'CANVAS') pvWinCopyCanvas(s, d)
  for (let i = 0; i < s.childNodes.length; i++) pvWinPaintCanvases(s.childNodes[i], d.childNodes[i])
}
function pvWinCloneDeep(s) {
  const c = s.cloneNode(true) // canvas bitmaps are not cloned: copy them over
  pvWinPaintCanvases(s, c)
  return c
}
function pvWinSyncAttrs(s, d) {
  for (const a of [...d.attributes]) if (!s.hasAttribute(a.name)) d.removeAttribute(a.name)
  for (const a of s.attributes) if (d.getAttribute(a.name) !== a.value) d.setAttribute(a.name, a.value)
}
function pvWinSyncNode(s, d) {
  if (s.nodeType === 3) { if (d.nodeValue !== s.nodeValue) d.nodeValue = s.nodeValue; return }
  if (s.nodeType !== 1 || d.nodeType !== 1 || s.tagName !== d.tagName) return
  pvWinSyncAttrs(s, d)
  if (s.tagName === 'CANVAS') { pvWinCopyCanvas(s, d); return }
  const sc = s.childNodes, dc = d.childNodes
  let bad = sc.length !== dc.length
  if (!bad) for (let i = 0; i < sc.length; i++) {
    if (sc[i].nodeType !== dc[i].nodeType || (sc[i].nodeType === 1 && sc[i].tagName !== dc[i].tagName)) { bad = true; break }
  }
  if (bad) { d.replaceChildren(...[...sc].map(pvWinCloneDeep)); return }
  for (let i = 0; i < sc.length; i++) pvWinSyncNode(sc[i], dc[i])
}
function pvWinEnsure(e) { // rasterize main slots the popup shows (main preview may be hidden)
  if (!oldPdf || !pvSlots.length || window.Present?.isOn()) return
  const pr = e.preview.getBoundingClientRect(), pad = pr.height
  e.preview.querySelectorAll('.pvPage').forEach(s => {
    const r = s.getBoundingClientRect()
    if (r.bottom < pr.top - pad || r.top > pr.bottom + pad) return
    const ms = pvSlots[+s.dataset.page - 1]
    if (!ms || ms.dataset.busy) return
    if (!ms.dataset.done) { pvDraw(ms, oldPdf, shownN).catch(() => {}); return }
    const c = ms.firstChild, w = +ms.dataset.w || 0, h = w * (+ms.dataset.r || 1.414)
    if (c && w && Math.abs((+c.dataset.s || 0) - pvRasterScale(w, h)) >= 0.05) pvDraw(ms, oldPdf, shownN, false, true).catch(() => {})
  })
}
function pvWinSyncEntry(e, idxs) {
  if (e.win.closed || window.Present?.isOn()) return
  const src = $('preview'), dst = e.preview, tools = $('pvTools')
  if (!src || !dst) return
  if (tools && e.tools) pvWinSyncNode(tools, e.tools)
  pvWinSyncAttrs(src, dst)
  const sc = [...src.children], dc = [...dst.children]
  if (!idxs || sc.length !== dc.length) dst.replaceChildren(...sc.map(pvWinCloneDeep))
  else for (const i of idxs) if (sc[i] && dc[i]) pvWinSyncNode(sc[i], dc[i])
  pvWinEnsure(e)
}
function pvWinSchedule() {
  if (pvWinSyncRaf) return
  pvWinSyncRaf = requestAnimationFrame(() => {
    pvWinSyncRaf = 0
    const full = pvWinSyncFull, idxs = pvWinSyncIdx
    pvWinSyncFull = false; pvWinSyncIdx = new Set()
    for (const e of [...pvWins]) pvWinSyncEntry(e, full ? null : idxs)
  })
}
function pvWinObserve() {
  const pv = $('preview')
  if (!pv || pvWinObs) return
  pvWinObs = new MutationObserver(recs => {
    if (!pvWins.size || window.Present?.isOn()) return
    for (const r of recs) {
      if (r.target === pv && r.type === 'childList') pvWinSyncFull = true
      let n = r.target
      while (n && n.parentNode !== pv) n = n.parentNode
      if (n && n.parentNode === pv) pvWinSyncIdx.add([...pv.children].indexOf(n))
    }
    pvWinSchedule()
  })
  pvWinObs.observe(pv, { childList: true, subtree: true, attributes: true, characterData: true })
  const tools = $('pvTools')
  if (tools) new MutationObserver(() => { if (pvWins.size && !window.Present?.isOn()) pvWinSchedule() })
    .observe(tools, { childList: true, subtree: true, attributes: true, characterData: true })
}
function pvWinForget(e) {
  if (!pvWins.delete(e)) return
  for (const ob of e.obs) ob.disconnect()
  e.obs = []
  e.mql = null
}
function pvWinClose(e) {
  pvWinSaveGeometry(e.win)
  pvWinForget(e)
  try { if (e.win && !e.win.closed) e.win.close() } catch (err) {}
}
function pvWinSetScroll(e, top) {
  e.fromMain = true; e.fromTop = top
  e.preview.scrollTop = top
  requestAnimationFrame(() => { e.fromMain = false })
}
function pvWinOpen() {
  if (mobileLayout.matches || !window.open) return false
  const rightCol = $('rightCol'), pv = $('preview')
  if (!rightCol || !pv) return false
  pvWinObserve()
  const g = pvWinOpenGeometry()
  let win = null
  try {
    win = window.open('', '', 'popup,width=' + Math.round(g.w) + ',height=' + Math.round(g.h) + ',left=' + Math.round(g.x) + ',top=' + Math.round(g.y))
  } catch (err) {}
  if (!win) { toast(t('preview.windowBlocked')); return false }
  if (!g.saved) try { // first popup: fill the screen it landed on (saved sizes win later on)
    win.moveTo(win.screen.availLeft || 0, win.screen.availTop || 0)
    win.resizeTo(win.screen.availWidth || win.screen.width, win.screen.availHeight || win.screen.height)
  } catch (err) {}
  const doc = win.document
  doc.open()
  doc.write('<!doctype html><html><head></head><body></body></html>')
  doc.close()
  const base = doc.createElement('base')
  base.href = location.href
  doc.head.appendChild(base)
  const charset = doc.createElement('meta')
  charset.setAttribute('charset', 'utf-8')
  doc.head.appendChild(charset)
  for (const node of document.head.querySelectorAll('style, link[rel~=stylesheet], link[rel~=icon]')) doc.head.appendChild(node.cloneNode(true))
  doc.body.className = 'pvwin'
  const clone = pvWinCloneDeep(rightCol)
  doc.body.appendChild(clone)
  const e = {
    win, doc, root: clone, preview: clone.querySelector('#preview'), tools: clone.querySelector('#pvTools'),
    manual: false, fromMain: false, fromTop: 0, obs: [], mql: null,
  }
  pvWins.add(e)
  pvWinMirrorHtml(e); pvWinMirrorBody(e); pvWinMirrorTitle(e)
  e.obs = [
    new MutationObserver(() => pvWinMirrorHtml(e)),
    new MutationObserver(() => pvWinMirrorBody(e)),
    new MutationObserver(() => pvWinMirrorTitle(e)),
  ]
  e.obs[0].observe(document.documentElement, { attributes: true })
  e.obs[1].observe(document.body, { attributes: true })
  const title = document.querySelector('title')
  if (title) e.obs[2].observe(title, { childList: true, characterData: true, subtree: true })
  pvWinSyncEntry(e, null)
  e.preview.scrollTop = pv.scrollTop
  if (docId || tplName) setView('editor') // popped out: read in the window(s), edit here
  win.addEventListener('resize', () => {
    pvWinEnsure(e)
    clearTimeout(e.saveT)
    e.saveT = setTimeout(() => pvWinSaveGeometry(win), 300)
  })
  win.addEventListener('pagehide', () => { pvWinSaveGeometry(win); pvWinForget(e) })
  win.addEventListener('keydown', ev => {
    if (!(ev.ctrlKey || ev.metaKey || ev.altKey) && !/^F\d{1,2}$/.test(ev.key)) return
    const copy = new KeyboardEvent('keydown', {
      key: ev.key, code: ev.code, ctrlKey: ev.ctrlKey, shiftKey: ev.shiftKey, altKey: ev.altKey, metaKey: ev.metaKey,
      repeat: ev.repeat, bubbles: true, cancelable: true,
    })
    document.dispatchEvent(copy)
    if (copy.defaultPrevented) ev.preventDefault()
  }, true)
  e.root.addEventListener('click', ev => pvWinClick(e, ev))
  e.preview.addEventListener('scroll', () => {
    if (e.fromMain && Math.abs(e.preview.scrollTop - e.fromTop) < 1) return
    e.manual = true // this window reads on its own now; the main preview follows it below
    const mpv = $('preview')
    if (mpv && Math.abs(mpv.scrollTop - e.preview.scrollTop) >= 1) mpv.scrollTop = e.preview.scrollTop
    pvWinEnsure(e)
  }, { passive: true })
  e.preview.addEventListener('wheel', ev => {
    if (!ev.ctrlKey) return
    ev.preventDefault()
    $('preview')?.dispatchEvent(new WheelEvent('wheel', { deltaY: ev.deltaY, ctrlKey: true, bubbles: true, cancelable: true }))
  }, { passive: false })
  pvWinWatchDpr(e)
  clearInterval(pvWinTimer)
  pvWinTimer = setInterval(() => {
    for (const entry of [...pvWins]) if (entry.win.closed) { pvWinSaveGeometry(entry.win); pvWinForget(entry) }
    if (!pvWins.size) clearInterval(pvWinTimer)
  }, 500)
  win.focus()
  return true
}
function pvWinFit(e, mode) { // fit width/page from THIS window's size (main may be smaller or hidden)
  if (!pvPageSize) return
  pvModeSet(mode)
  const pv = e.preview, prev = pvZoom
  if (mode === 'width') {
    const avail = pv.clientWidth - 32
    if (avail > 0) pvZoom = Math.max(PV_MIN, Math.min(PV_MAX, Math.round(avail / pvPageSize.width * 100)))
  } else {
    const avail = pv.clientHeight - 92, width = pv.clientWidth - 32
    if (avail > 0 && width > 0) pvZoom = Math.max(PV_MIN, Math.min(PV_MAX, Math.floor(Math.min(avail / pvPageSize.height, width / pvPageSize.width) * 100)))
  }
  if (pvZoom !== prev) { applyPv(); saveSet() }
  pvRelayout()
}
function pvWinClick(e, ev) {
  const t = ev.target
  const btn = t.closest ? t.closest('button') : null
  if (btn && e.tools && e.tools.contains(btn)) {
    if (btn.id === 'pvWinBtn') { pvWinOpen(); return }
    if (btn.id === 'fitBtn') { pvWinFit(e, 'width'); return }
    if (btn.id === 'fitPageBtn') { pvWinFit(e, 'page'); return }
    $(btn.id)?.click() // zoom, follow, present: the main buttons own the state
    return
  }
  const pv = $('preview')
  if (!pv) return
  if (btn && e.preview.contains(btn)) {
    const mine = [...e.preview.querySelectorAll('button')]
    pv.querySelectorAll('button')[mine.indexOf(btn)]?.click()
    return
  }
  const a = t.closest ? t.closest('.pvLinks a') : null
  if (a) {
    if (!a.dataset.pvLink) return // external link: open natively from the popup
    ev.preventDefault()
    e.manual = false
    const slot = a.closest('.pvPage'), page = slot ? +slot.dataset.page - 1 : -1
    pvSlots[page]?.querySelector('a[data-pv-link="' + a.dataset.pvLink + '"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    return
  }
  const cv = t.closest ? t.closest('canvas') : null
  if (!cv) return
  const slot = cv.closest('.pvPage'), page = slot ? +slot.dataset.page - 1 : -1
  const mainCv = pvSlots[page]?.querySelector('canvas') || pv.querySelectorAll('canvas')[page]
  if (!mainCv) return
  e.manual = false
  const r = cv.getBoundingClientRect(), mr = mainCv.getBoundingClientRect()
  const fx = r.width ? (ev.clientX - r.left) / r.width : .5, fy = r.height ? (ev.clientY - r.top) / r.height : .5
  mainCv.dispatchEvent(new MouseEvent('click', {
    bubbles: true, cancelable: true,
    clientX: mr.left + fx * mr.width, clientY: mr.top + fy * mr.height,
  }))
}
addEventListener('present-exit', () => { pvWinSyncFull = true; pvWinSchedule() })
addEventListener('pagehide', () => { for (const e of [...pvWins]) pvWinClose(e) })
mobileLayout.addEventListener('change', () => { if (mobileLayout.matches) for (const e of [...pvWins]) pvWinClose(e) })
const pvWinMainPv = $('preview')
if (pvWinMainPv) pvWinMainPv.addEventListener('scroll', () => {
  if (!pvWins.size || window.Present?.isOn()) return
  const mpv = $('preview'), reader = !smoothWrote(mpv)
  for (const e of pvWins) {
    if (e.win.closed || (e.manual && !reader)) continue // a window reading elsewhere stays there
    e.manual = false
    pvWinSetScroll(e, mpv.scrollTop)
  }
}, { passive: true })
if (!window.open && $('pvWinBtn')) $('pvWinBtn').style.display = 'none'
