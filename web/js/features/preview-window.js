// --- Preview window: the one preview column moves into a popup and back ---
// The real element moves (listeners and canvases stay attached), so follow, clicks and zoom
// run on the same code as in the main window. $() finds it there through window.pvWinDoc.
let pvWin = null // { win, col, home, view, obs, talk }; talk: it is the audience's window of a presentation
window.pvWinDoc = null
const PV_WIN_KEY = 'typst_pvwin'

function pvWinSave(win) {
  const g = { x: win.screenX, y: win.screenY, w: win.innerWidth, h: win.innerHeight }
  if (Object.values(g).every(Number.isFinite) && g.w > 100 && g.h > 100) lsSet(PV_WIN_KEY, JSON.stringify(g))
}
function pvWinPlace() { // where the reader left it, else right over the preview it replaces
  try {
    const g = JSON.parse(localStorage.getItem(PV_WIN_KEY) || 'null')
    if (g && [g.x, g.y, g.w, g.h].every(Number.isFinite) && g.w > 100 && g.h > 100) return g
  } catch (e) {}
  const r = $('rightCol').getBoundingClientRect(), w = r.width || innerWidth * .45
  return { x: screenX + outerWidth - w, y: screenY + Math.max(0, outerHeight - innerHeight), w, h: r.height || innerHeight }
}
function pvWinMirror() { // theme, palette, language and state classes the preview styles depend on
  const from = document.documentElement, to = window.pvWinDoc.documentElement
  for (const a of [...to.attributes]) if (!from.hasAttribute(a.name)) to.removeAttribute(a.name)
  for (const a of from.attributes) if (to.getAttribute(a.name) !== a.value) to.setAttribute(a.name, a.value)
  window.pvWinDoc.body.className = ['pvwin', ...[...document.body.classList].filter(c => !['editonly', 'file-view', 'noside'].includes(c))].join(' ')
  window.pvWinDoc.title = t('preview.windowTitle', { title: $('title').textContent })
}
function pvWinPaintBtn() {
  const b = $('pvWinBtn'), key = pvWin ? 'preview.windowBack' : 'shell.vWin'
  b.dataset.i18nTitle = b.dataset.i18nAria = key
  b.title = t(key); b.setAttribute('aria-label', b.title)
  b.classList.toggle('on', !!pvWin)
  scPaintTooltips()
}
function pvWinSettle(top) { // the column changed windows: same reading spot, new size and pixel ratio
  const pv = $('preview')
  for (const s of pvSlots) pvDraw._tasks?.get(s)?.cancel() // half-drawn pages start over with the fonts at hand
  pv.scrollTop = top
  pvSelfWrite(pv)
  if (pvPageSize) { pvModeApply(); pvRelayout() }
  if (pvWatchState) pvWatch(pvWatchState.doc, pvWatchState.id, pvWatchState.myDoc, pvWatchState.myTplName)
  pvQueueRescale()
}
function pvWinWatchDpr(win) { // moved to a screen with another pixel ratio
  win.matchMedia('(resolution: ' + (win.devicePixelRatio || 1) + 'dppx)').addEventListener('change', () => {
    if (pvWin?.win !== win) return
    pvQueueRescale(); pvWinWatchDpr(win)
    if (pvWin.talk) window.Present.fit()
  }, { once: true })
}
function pvWinKey(ev) { // app shortcuts keep working while the preview window has the focus
  if (!pvWin?.talk && !(ev.ctrlKey || ev.metaKey || ev.altKey) && !/^F\d{1,2}$/.test(ev.key)) return
  const copy = new KeyboardEvent(ev.type, {
    key: ev.key, code: ev.code, ctrlKey: ev.ctrlKey, shiftKey: ev.shiftKey, altKey: ev.altKey, metaKey: ev.metaKey,
    repeat: ev.repeat, bubbles: true, cancelable: true,
  })
  document.body.dispatchEvent(copy)
  if (copy.defaultPrevented) ev.preventDefault()
}
// A preview window that covers the main window makes the browser treat the main one as hidden: its frames stop and its
// timers crawl, and with them pdf.js, zoom and glides, which all run there. So while popped out, frames (pdf.js asks for
// them itself) and the preview's own timers wait in both windows; the preview window's count while the main one is hidden.
function pvWinRace(setName, clearName) {
  const set = window[setName].bind(window), clear = window[clearName].bind(window), open = new Map()
  let last = 0
  return [(cb, ms) => {
    const win = window.pvWinDoc?.defaultView
    if (!win) return set(cb, ms)
    const id = --last // negative: never one of the browser's own ids
    const run = () => { if (open.has(id)) { stop(id); cb(performance.now()) } }
    const relay = () => { if (document.hidden) run(); else if (open.has(id)) win.requestAnimationFrame(relay) }
    open.set(id, set(run, ms))
    win[setName](relay, ms)
    return id
  }, stop]
  function stop(id) {
    clear(open.get(id) ?? id)
    open.delete(id)
  }
}
;[window.requestAnimationFrame, window.cancelAnimationFrame] = pvWinRace('requestAnimationFrame', 'cancelAnimationFrame')
const [pvSetTimeout, pvClearTimeout] = pvWinRace('setTimeout', 'clearTimeout')
function pvWinToEditor() { // a click in the preview window jumped to the source: type on right there
  if (!window.pvWinDoc.hasFocus()) return
  // Browsers ignore window.focus() here. Opening this window by its name raises it, in Firefox only with a URL:
  // the same one with a # is a jump within the page, never a reload.
  if (!location.href.includes('#')) history.replaceState(history.state, '', location.href + '#')
  pvWin.win.open(location.href, window.name)
}
function pvWinOpen(talk) { // talk: { x, y, w, h } of the audience's window; false: the browser blocked it
  if (pvWin) { pvWin.win.focus(); return true }
  if ((mobileLayout.matches && !talk) || (!docId && !tplName) || (window.Present?.isOn() && !talk)) return false
  const g = talk || pvWinPlace(), col = $('rightCol'), pv = $('preview'), top = pv.scrollTop
  const win = window.open('', '', 'popup,' + Object.entries({ width: g.w, height: g.h, left: g.x, top: g.y }).map(([k, v]) => k + '=' + Math.round(v)).join(','))
  if (!win) { if (!talk) toast(t('preview.windowBlocked')); return false }
  const doc = win.document
  doc.open(); doc.write('<!doctype html><meta charset="utf-8"><body>'); doc.close()
  const base = doc.createElement('base'); base.href = location.href; doc.head.append(base)
  for (const n of document.head.querySelectorAll('style, link[rel~=stylesheet], link[rel~=icon]')) doc.head.append(n.cloneNode(true))
  window.uiFit(doc)
  const view = document.body.classList.contains('read') ? 'read' : document.body.classList.contains('editonly') ? 'editor' : 'split'
  window.name ||= 'typst-editor-' + Date.now()
  smoothStop(pv)
  const home = document.createComment('preview')
  col.replaceWith(home)
  doc.body.append(col)
  pvWin = { win, col, home, view, obs: new MutationObserver(pvWinMirror), talk: !!talk }
  window.pvWinDoc = doc
  setView('editor')
  pvWinMirror()
  for (const n of [document.documentElement, document.body]) pvWin.obs.observe(n, { attributes: true })
  pvWin.obs.observe($('title'), { childList: true, characterData: true, subtree: true })
  pvWinPaintBtn()
  pvWinSettle(top)
  win.addEventListener('resize', () => { if (talk) window.Present.fit(); else if (pvWin?.win === win) { pvWinSave(win); if (pvPageSize && pvZoomMode !== 'pct') { pvModeApply(); pvRelayout() } } })
  win.addEventListener('keydown', pvWinKey, true)
  if (talk) win.addEventListener('keyup', pvWinKey, true)
  win.addEventListener('pagehide', () => { if (pvWin?.win === win) pvWinClose() }) // closed or reloaded: take the preview out before its document goes away
  pvWinWatchDpr(win)
  win.focus()
  return true
}
function pvWinClose(view) { // back into the main window, in `view` or the one before the pop-out
  if (!pvWin) return
  const w = pvWin, pv = $('preview'), top = pv.scrollTop
  smoothStop(pv)
  if (!w.talk) pvWinSave(w.win)
  w.obs.disconnect()
  w.home.replaceWith(w.col)
  pvWin = null
  window.pvWinDoc = null
  setView(view || w.view)
  pvWinPaintBtn()
  pvWinSettle(top)
  if (w.talk) window.Present.fit() // closed by hand: the talk goes on here
  w.win.close()
  setTimeout(() => w.win.close()) // after a reload's pagehide too: no blank window stays behind
}
function pvWinHold(m) { // view changes from code while popped out (another document, a template): apply on return
  if (m !== 'editor') pvWin.view = m
  return 'editor'
}
window.pvWinOpen = () => { pvWinOpen() }
$('pvWinBtn').onclick = () => { if (pvWin) pvWinClose(); else pvWinOpen() }
addEventListener('pagehide', () => { const w = pvWin?.win; pvWinClose(); w?.close() })
