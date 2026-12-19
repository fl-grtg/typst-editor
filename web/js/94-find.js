// --- Find + replace (Ctrl+F), hits as marks, Enter = next ---
let findOpen = false, findHits = [], findI = 0, findCase = false, findRe = false // F10: regex toggle; hits are {a,b} (literal: b = a + q.length)
let findWithTimer = 0, findWithN = 0
function openFind() {
  if (!$('app').classList.contains('on')) return
  if (mobileLayout.matches && document.body.classList.contains('read')) setView('editor')
  findOpen = true; $('find').hidden = false
  if (!$('fToggle').querySelector('.navIcon')) $('fToggle').prepend(navGlyph(navIcons.replace))
  paintFindOptions()
  const m = cm.state.selection.main
  if (!m.empty) $('fQ').value = getT().slice(m.from, m.to).split('\n')[0].slice(0, 80) // selection becomes search
  markFind(); $('fQ').focus(); $('fQ').select()
}
function findWith(q) { // sidebar content hit: wait for the freshly opened text, then find the term in it
  const n = ++findWithN
  clearTimeout(findWithTimer)
  if (!q) return
  let left = 60 // up to ~6s: the Yjs sync can trail the open by a few frames
  const run = () => {
    if (n !== findWithN) return
    if (!getT() && left-- > 0) { findWithTimer = setTimeout(run, 100); return }
    if (!$('app').classList.contains('on')) return
    scrollRestore = null // a content hit wins over the saved reading spot
    // the sidebar counts plain case-insensitive text: a leftover regex/case toggle would find something else (or "bad regex")
    findCase = false; findRe = false
    openFind()
    $('fQ').value = q
    markFind(true)
    $('fQ').focus(); $('fQ').select()
  }
  run()
}
function closeFind() {
  findOpen = false; $('find').hidden = true
  showReplace(false)
  cm.dispatch({ effects: setFind.of(RangeSet.of([])) }); cm.focus()
}
function showReplace(show) {
  $('fReplace').hidden = !show; $('fToggle').setAttribute('aria-expanded', String(show))
}
function findActions() {
  const editable = cm.state.facet(EditorView.editable)
  $('fToggle').hidden = !editable
  if (!editable && !$('fReplace').hidden) showReplace(false)
  $('fPrev').disabled = $('fNext').disabled = !findHits.length
  $('fRep').disabled = $('fAll').disabled = !findHits.length || !editable
}
function paintFind(sel, invalid = false) {
  cm.dispatch({ effects: setFind.of(RangeSet.of(findHits.map((h, i) =>
    Decoration.mark({ class: i === findI ? 'cm-find-cur' : 'cm-find' }).range(h.a, h.b)), true)) })
  if (sel && findHits.length) {
    const h = findHits[findI]
    cm.dispatch({ selection: { anchor: h.a, head: h.b }, effects: EditorView.scrollIntoView(h.a, { y: 'center' }) })
  }
  const q = $('fQ').value, count = findHits.length
  $('fN').textContent = invalid ? t('find.badRegex') : !q ? '' : findI < 0 ? count : (findI + 1) + '/' + count
  $('fN').classList.toggle('miss', !!q && !count)
  $('fQ').setAttribute('aria-invalid', String(invalid))
  findActions()
}
function markFind(sel = true) { // sel=false: recount only, never steal selection/scroll (typing beside an open find)
  findHits = []; findI = -1
  const q = $('fQ').value
  if (!q) { paintFind(false); return }
  if (findRe) { // F10 regex: invalid pattern shows 'bad regex', never throws
    try {
      const re = new RegExp(q, findCase ? 'g' : 'gi')
      for (const m of getT().matchAll(re)) {
        if (m[0].length && findHits.length < 500) findHits.push({ a: m.index, b: m.index + m[0].length })
      } // zero-length matches skipped (matchAll steps on by itself, no hang)
    } catch (e) { paintFind(false, true); return }
  } else {
    const t = findCase ? getT() : getT().toLowerCase(), n = findCase ? q : q.toLowerCase()
    let p = 0, hit
    while ((hit = t.indexOf(n, p)) >= 0 && findHits.length < 500) { findHits.push({ a: hit, b: hit + q.length }); p = hit + q.length } // no overlap: else replace-all breaks transaction
  }
  if (!findHits.length) { paintFind(false); return }
  if (!sel) { paintFind(false); return } // all blue, none current: cursor stays where the user works
  findI = findHits.findIndex(h => h.a >= cm.state.selection.main.from)
  if (findI < 0) findI = 0
  paintFind(true)
}
function stepFind(d) {
  if (!findHits.length) return
  if (findI < 0 || findI >= findHits.length) findI = d > 0 ? -1 : 0 // resume from the ends when nothing is current
  findI = (findI + d + findHits.length) % findHits.length
  paintFind(true)
}
function doRep(all) {
  if (!cm.state.facet(EditorView.editable)) return
  const q = $('fQ').value, r = $('fR').value
  if (!q || !findHits.length) return
  if (findI < 0 || findI >= findHits.length) { const hd = cm.state.selection.main.head; findI = findHits.findIndex(h => hd >= h.a && hd <= h.b); if (findI < 0) findI = findHits.findIndex(h => h.a >= hd); if (findI < 0) findI = 0 } // deselected by click: hit under cursor first, else nearest ahead
  if (findRe) { // F10: regex replace, $1 groups supported (lookbehind across hit edges unsupported: silent no-op)
    let one
    try { one = new RegExp('^(?:' + q + ')$', (findCase ? '' : 'i') + 's') } catch (e) { return }
    const t = getT(), rep = h => t.slice(h.a, h.b).replace(one, r)
    if (all) cm.dispatch({ changes: findHits.map(h => ({ from: h.a, to: h.b, insert: rep(h) })) })
    else { const h = findHits[findI], ins = rep(h); cm.dispatch({ changes: { from: h.a, to: h.b, insert: ins }, selection: { anchor: h.a + ins.length } }) }
  } else {
    const h = findHits[findI]
    cm.dispatch(all
      ? { changes: findHits.map(x => ({ from: x.a, to: x.b, insert: r })) }
      : { changes: { from: h.a, to: h.b, insert: r }, selection: { anchor: h.a + r.length } })
  }
  markFind() // onEdit recounts anyway, here at once for counter
}
$('fQ').oninput = () => markFind(true)
$('fToggle').onclick = () => {
  const show = $('fReplace').hidden, sc = cm.scrollDOM, top = sc.scrollTop, height = $('find').offsetHeight
  showReplace(show)
  // Compensate for the changing top padding without jumping back to a match the reader scrolled past.
  if (top > 0) { sc.scrollTop = top + $('find').offsetHeight - height; pvSelfWrite(sc) }
  $(show ? 'fR' : 'fQ').focus()
}
for (const id of ['fQ', 'fR']) $(id).addEventListener('keydown', e => {
  if (e.key !== 'Enter') return
  e.preventDefault(); stepFind(e.shiftKey ? -1 : 1)
})
function paintFindOptions() {
  const button = $('fOptions'), active = [findCase && t('shell.matchCase'), findRe && t('shell.regex')].filter(Boolean)
  button.classList.toggle('on', !!active.length)
  button.title = t('find.options') + (active.length ? ': ' + active.join(', ') : '')
  button.setAttribute('aria-label', button.title)
}
$('fOptions').onclick = e => {
  e.stopPropagation()
  const button = $('fOptions')
  if (button.getAttribute('aria-expanded') === 'true') return window.closeMenu(true)
  const apply = () => { paintFindOptions(); markFind(); $('fQ').focus() }
  window.showMenuAt(button, [
    { label: t('shell.matchCase'), checked: findCase, run: () => { findCase = !findCase; apply() } },
    { label: t('shell.regex'), checked: findRe, run: () => { findRe = !findRe; apply() } }
  ], 'center', { name: 'findOptions' })
}
$('fPrev').onclick = () => stepFind(-1)
$('fNext').onclick = () => stepFind(1)
$('fRep').onclick = () => doRep(false)
$('fAll').onclick = () => doRep(true)
$('fX').onclick = closeFind
document.querySelector('a[href="#cm"]')?.addEventListener('click', () => setTimeout(() => { try { cm.focus() } catch (e) {} }, 60)) // skip link: keyboard focus into editor, not just scroll
