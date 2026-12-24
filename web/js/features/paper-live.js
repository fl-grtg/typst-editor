// --- Paper: selections shown on both sides, live ---
// What is selected on the pages lights up in the editor, what is selected in the editor lights up on the pages,
// and co-authors see each other's selection in both places, whichever side it was made on.
let paperLiveT = 0
function paperLive() { if (!paperLiveT) paperLiveT = setTimeout(() => { paperLiveT = 0; paperLiveNow() }, 30) } // once per few frames, also while dragging

const paperEditKey = () => activeFile || ''
function paperLiveNow() {
  const P = paperOn() ? paperSel || paperHasGlow() ? paperCalm() : paperJob.P : null
  if (paperOn() && !P) return // the letters are on their way, paperArrived calls again
  paperToEditor(P)
  const glow = P ? paperGlows(P) : [], key = glow.map(g => g.sig).join('|')
  if (key !== paperGlowKey) { paperGlow = glow; paperGlowKey = key; paperPaint() }
  pushPresence()
}

// --- Paper -> editor ---
const paperSource = (P, from, to) => paperOrigin(P, from, to, paperHome(P, from, to, paperSites(P))) || paperOrigin(P, from, to) // in the file it mostly is about
let paperTwin = '', paperTwinAt = null
function paperSites(P) { // key -> [{ at, end, key }]: the #include lines of the printed files
  if (P.sites) return P.sites
  const srcs = [...paperJob.sources].map(([key, text]) => ({ key, text })), quote = (s, at) => s.indexOf('"', s.indexOf('"', at) + 1) + 1
  return P.sites = new Map(srcs.map((s, i) => [s.key, smIncludes(srcs, i).map(o => ({ at: s.text[o.at - 1] === '#' ? o.at - 1 : o.at, end: quote(s.text, o.at), key: srcs[o.si].key }))]))
}
function paperToEditor(P) {
  const key = paperEditKey(), printed = paperJob?.sources.get(key), text = cm.state.doc.toString(), rs = []
  const at = P && paperSel && !tplName && printed != null ? paperShare(P, paperSel.from, paperSel.to, key, paperSites(P)) : null // one passage, with the code in between
  if (at) {
    const map = text === printed ? p => p : diffMap(printed, text), from = map(at.from), to = Math.min(text.length, map(at.to, true))
    if (to > from) rs.push(Decoration.mark({ class: 'cmPaperSel' }).range(from, to))
  }
  paperTwinAt = rs.length ? { from: rs[0].from, to: rs[0].to } : null
  const sig = rs.map(r => r.from + '-' + r.to).join()
  if (sig === paperTwin && sig === '') return
  paperTwin = sig
  cm.dispatch({ effects: setPaperSel.of(RangeSet.of(rs, true)) })
}
async function paperReveal() { // after the drag: open the file the passage is written in and bring it into view, like a click does
  paperLiveNow()
  const P = paperJob?.P, sel = paperSel, doc = docId, epoch = openN
  if (!syncOn || !P || !sel || tplName || document.body.classList.contains('read')) return
  const key = paperHome(P, sel.from, sel.to, paperSites(P))
  if (key == null) return
  if (key !== paperEditKey()) {
    if (window.suggestionDraft) return // leaving a draft asks first: only on a click
    try { if (!await switchTab(key)) return } catch (e) { return }
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))) // the tab puts back its own scroll position first
    if (doc !== docId || epoch !== openN || paperEditKey() !== key || paperSel !== sel) return
    paperLiveNow()
  }
  if (paperTwinAt == null) return
  const box = cm.scrollDOM, y0 = cm.lineBlockAt(paperTwinAt.from).top, y1 = cm.lineBlockAt(paperTwinAt.to).bottom
  if (y1 - y0 < box.clientHeight ? y0 >= box.scrollTop && y1 <= box.scrollTop + box.clientHeight : y0 < box.scrollTop + box.clientHeight * .8 && y1 > box.scrollTop + box.clientHeight * .2) return
  syncSkip = true // our own scroll: the pages stay under the reader's mouse
  cm.dispatch({ effects: EditorView.scrollIntoView(paperTwinAt.from, { y: 'center' }) })
  requestAnimationFrame(() => requestAnimationFrame(() => { pvSelfWrite(cm.scrollDOM); syncSkip = false }))
}

// --- Editor and co-authors -> paper ---
function paperPeers() { // [{ id, name, color, key, from, to }] other people's selections
  const out = [], aw = prov?.awareness
  if (!aw || tplName || window.changeSession || window.suggestionDraft) return out
  for (const [id, st] of aw.getStates()) {
    if (id === aw.clientID || !st.u) continue
    const at = st.at?.key ? st.at : st.active && st.sel ? { key: '', from: absPos(st.sel.a, ydoc), to: absPos(st.sel.h, ydoc) } : null
    if (!at || at.from == null || at.to == null || at.from === at.to) continue
    out.push({ id, name: st.u.name || '?', color: /^#[0-9a-f]{6}$/i.test(st.u.color) ? st.u.color : '#ff5f57', key: String(at.key), from: Math.min(at.from, at.to), to: Math.max(at.from, at.to) })
  }
  return out
}
const paperOwnRange = () => { const m = cm.state.selection.main; return paperSel || m.empty || tplName ? null : m }
const paperHasGlow = () => !!paperOwnRange() || paperPeers().length > 0
function paperGlows(P) {
  const own = paperOwnRange(), list = paperPeers(), texts = new Map(pvSrcList().map(s => [s.key, s.text]))
  if (own) { list.unshift({ id: 0, key: paperEditKey(), from: own.from, to: own.to }); texts.set(paperEditKey(), cm.state.doc.toString()) }
  const out = []
  for (const g of list) {
    const printed = paperJob.sources.get(g.key), text = texts.get(g.key)
    if (printed == null) continue
    const map = text == null || text === printed ? p => p : diffMap(text, printed), a = map(g.from), b = map(g.to, true)
    const sig = [P.id ||= Math.random(), g.id, g.key, a, b].join(), was = paperGlow.find(o => o.sig === sig)
    if (was) { out.push(was); continue }
    const boxes = new Map()
    for (const o of b > a ? paperCopy(P, paperPlaces(P, g.key, a, b), 0) : []) for (const [page, l] of paperPieces(P, o.hits)) boxes.set(page, [...boxes.get(page) || [], ...l])
    out.push({ ...g, sig, boxes, first: Math.min(...boxes.keys()) })
  }
  return out
}
function paperGlowInk(page) { // svg nodes for one page
  const out = []
  for (const g of paperGlow) {
    const boxes = g.boxes.get(page)
    if (!boxes) continue
    const path = paperPath(g.id ? 'pvPeer' : 'pvSel', boxes)
    if (g.id) path.style.fill = g.color
    out.push(path)
    if (!g.id || g.first !== page) continue
    const { m, x, y } = boxes[0], tag = document.createElementNS('http://www.w3.org/2000/svg', 'text')
    tag.setAttribute('class', 'pvPeerName'); tag.style.fill = g.color; tag.textContent = g.name
    tag.setAttribute('x', m[0] * x + m[2] * y + m[4]); tag.setAttribute('y', Math.max(7, m[1] * x + m[3] * y + m[5] - 1.5))
    out.push(tag)
  }
  return out
}
function paperPresence() { // the own selection as others should see it: { key, from, to } in today's text, null without one
  if (paperSel && paperJob?.P && paperJob.sources.get('') != null) {
    if (paperSel.at === undefined) paperSel.at = paperSource(paperJob.P, paperSel.from, paperSel.to)
    const at = paperSel.at
    if (!at) return null
    const now = paperToday({ ...at, text: paperJob.sources.get(at.key) ?? '' })
    return now.to > now.from ? { key: at.key, from: now.from, to: now.to, paper: true } : null
  }
  const m = paperOwnRange()
  return m && activeFile ? { key: activeFile, from: m.from, to: m.to } : null
}
