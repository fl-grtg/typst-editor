// --- Sync source: what each source line shows on paper, and which source letter a preview click hits ---
function pvPageHint(pi, total, n, at, frac) { // click page -> source line: section window first, then layout ratio
  const f0 = typeof frac === 'number' && isFinite(frac) ? Math.max(0, Math.min(1, frac)) : 0.5
  if (at && at.sec) {
    const a = at.sec.line, b = at.next ? at.next.line - 1 : total
    const span = at.next ? Math.max(1, at.next.page - at.sec.page) : Math.max(1, n - at.sec.page)
    const f = Math.max(0, Math.min(1, ((pi - at.sec.page) + f0) / Math.max(1, span))) // the page of the next heading, above it: still this section, never past its last line
    return Math.max(1, Math.min(total, Math.round(a + f * Math.max(0, b - a))))
  }
  if (at && at.next) return Math.max(1, Math.min(total, at.next.line)) // above the first heading: that heading is the honest anchor
  return Math.max(1, Math.min(total, Math.round((pi + f0) / Math.max(1, n) * total) + 1))
}
function pvCanvasList() { // virtual slots first, fallback bare canvases
  const pv = $('preview')
  const sl = pv.querySelectorAll('.pvPage canvas')
  if (sl.length) return [...sl]
  return [...pv.querySelectorAll('canvas')]
}
function pvPosIn(txt, s, off, hint, strict) { // exact needle first, then its words across source line breaks and markup; strict: a lone shared word is no match
  const seen = pvViewPos(txt, s, off, hint) // visible text only: URLs, markup and raw pipes never capture the click
  if (seen >= 0) return seen
  const at = locateNear(txt, s, hint)
  if (at >= 0) return at + off
  const heard = pvViewWords(txt, s, off, hint, strict ? 2 : 0) // the clicked word with its neighbours: exact letter, even when the run differs
  if (heard >= 0) return heard
  const words = pvNormWords(s)
  if (!words.length || (strict && words.length < 3)) return -1 // two words matched across raw code ("1." of a numbering string + the heading below) prove nothing
  const o = Math.max(0, Math.min(off, s.length))
  let wi = words.length - 1, k = words[wi].text.length // past the last word: its end
  for (let i = 0; i < words.length; i++) {
    if (o <= words[i].end) { wi = i; k = words[i].map.filter(r => r < o).length; break } // normalized index under the click
  }
  const p = syncNeedleAt(txt, s, hint, wi)
  if (p < 0) return -1
  const word = (txt.slice(p).match(/^[\p{L}\p{N}\p{M}]+/u) || [''])[0]
  const nm = syncNormMap(word) // source word: NFD (a+¨) and ligatures have their own lengths
  return p + (k < nm.map.length ? nm.map[k] : word.length) // the same letter inside the matched source word
}
function pvNormWords(s) { // syncText words with their raw span: "don’t" -> don@0-3, t@4-5
  const { s: n, map } = syncNormMap(s)
  const out = []
  for (const m of n.matchAll(/[\p{L}\p{N}]+/gu)) {
    const at = m.index, end = at + m[0].length
    out.push({ start: map[at], end: end < n.length ? map[end] : s.length, text: m[0], map: map.slice(at, end) })
  }
  return out
}
function pvFileAnchor(key, main) { // main line where a text file enters the page (include first, import as weak hint)
  if (!key) return 0
  const dir = docFolder ? docFolder + '/' : ''
  const site = srcViewOf(main).includeSites?.find(s => !s.outOfFlow && smPath(dir, s.path) === key)
  if (site) return site.line
  const want = tabName(key).replace(/^\.?\//, '').replace(/\.typ$/i, '')
  const mask = srcMask(main).split('\n')
  const base = want.split('/').pop()
  let weak = 0, loose = 0 // loose: same file name in another folder, only used when no full path matches anywhere
  for (let i = 0; i < mask.length; i++) {
    const m = mask[i].match(/(?:^|[#=({,;]|\blet\s+\w+\s*=)\s*(include|import)\s*\(?\s*(?:<([^>]+)>|"([^"]+)"|([^\s:,)]+))/) // #include "a.typ", #include("a.typ"), #let x = include "a.typ", #{ include "a.typ" }
    if (!m) continue
    const path = smPath(dir, String(m[2] || m[3] || m[4] || '')).replace(/\.typ$/i, '') // the document's relative paths start in its folder
    if (path === want) { if (m[1] === 'include') return i + 1; if (!weak) weak = i + 1 }
    else if (path.split('/').pop() === base && !loose) loose = m[1] === 'include' ? i + 1 : 0
  }
  return weak || loose
}
function pvSrcImages(anchors = new Map(), decorations = new Set()) { // image() calls that can reach the page, in render order
  // Splice the image calls at the same nested include sites as printed words.
  const srcs = pvSrcList().map(({ key, text }) => {
    const { images, includeSites, dynamic, margins } = srcObjs(text)
    for (const part of margins) decorations.add(part)
    return { key, words: images, includeSites, dynamic }
  })
  const count = pvImgs.reduce((n, page) => n + page.length, 0)
  let stream = smStream(srcs, count, { images: true })
  // A custom layout can discard its argument. Only drop uncertain includes
  // when the direct calls account for every image on the finished paper.
  if ((stream.length > count || decorations.size) && !pvTextDone.includes(false)) {
    const direct = stream.filter(([, , conditional]) => !conditional)
    const bodyCount = decorations.size ? pvImgBoxes(direct.length, decorations, true).length : count
    if (direct.length === bodyCount) stream = direct
  }
  let includeLine = 0
  return stream.map(([si, wi, , site], i) => {
    const { key, words } = srcs[si], { line, col, footnote, caption } = words[wi]
    if (key) includeLine = site
    // A main-file image after an include on the same line must sort after its images.
    const order = (key || line === includeLine) ? includeLine + (i + 1) / (stream.length + 1) : line
    if (key) {
      // Index by local image number so a repeated include doesn't restart the line order.
      if (!anchors.has(key)) anchors.set(key, [])
      anchors.get(key)[wi] ??= { order: line, hint: order }
    }
    return { key, line, col, order, footnote, caption }
  })
}
function pvImgHint(b) { // the text above the image names the page's own source line best
  const items = pvTexts[b.page] || [], y = (b.y0 + b.y1) / 2
  let best = null, bd = Infinity
  for (const it of items) {
    if (it.rot || !it.s.trim() || syncText(it.s).length < 4) continue
    const d = it.y <= y ? y - it.y : (it.y - y) * 4 // text below only when nothing is above
    if (d < bd) { bd = d; best = it }
  }
  return best
}
function pvTextSrcLine(items, it, pi, anchors) { // PDF text -> the line and file that own it (cross-file images need this)
  const needles = pvClickNeedles(items, it, 0)
  const total = cm.state.doc.lines || 1
  const hint = pvPageHint(pi, total, pvTexts.length, pvSecAtY(pi, it.y), it.y / (it.vh || 1))
  const cur = activeFile || '', list = pvSrcList().slice().sort((a, b) => (a.key === cur ? -1 : b.key === cur ? 1 : 0))
  for (const src of list) {
    const txt = src.text || '', n = txt.split('\n').length
    if (!txt) continue
    const h = Math.max(1, Math.min(n, Math.round(hint / Math.max(1, total) * n)))
    for (const nd of needles) {
      const at = pvPosIn(txt, nd.s.trim(), nd.off || 0, h)
      if (at < 0) continue
      const line = txt.slice(0, at).split('\n').length
      if (!src.key) return { key: '', line, order: line }
      // A caption in a nested file shares its outer include line with other files.
      const local = anchors.get(src.key)
      const order = local ? local[pvImgNearest(local, line, new Set())].hint
        : pvFileAnchor(src.key, pvMainText()) + line / (n + 1)
      return { key: src.key, line, order }
    }
  }
  return null
}
function pvImgMatch() { // PDF image boxes -> image() lines: the closest pair wins first, so a box without a source cannot take a real image's slot
  if (!pvImgs.some(p => p && p.length)) { pvImgMemo = null; return [] } // no picture on any page: no source scan, no pairing
  const sig = pvSrcSig(), total = cm.state.doc.lines || 1, memo = pvImgMemo
  if (memo && memo.sig === sig && memo.outline === pvOutlineGen && memo.shown === shownN && memo.active === (activeFile || '') && memo.total === total
    && pvImgSame(memo.imgs, pvImgs) && pvImgSame(memo.texts, pvTexts)) return memo.out // cursor follows reuse the pairing of the same screen
  const anchors = new Map(), decorations = new Set(), srcs = pvSrcImages(anchors, decorations)
  const boxes = pvImgBoxes(srcs.length, decorations), out = [], hints = []
  // A complete draw stream preserves nested and repeated includes. Nearby text
  // can belong to the parent or a previous occurrence, so only use it to fill gaps.
  if (boxes.length === srcs.length) {
    // Notes are drawn below their paragraph, floats next to their caption,
    // not necessarily at the point where they occur in the source.
    const placed = new Map(), flow = []
    // Reserve notes from the bottom up, preserving their relative order.
    for (let index = srcs.length - 1; index >= 0; index--) {
      const src = srcs[index]
      let box
      if (src.caption) {
        const hits = boxes.filter(b => !placed.has(b) && pvTexts[b.page]?.some(it =>
          it.s.includes(src.caption) && it.y >= b.y1 && it.y - b.y1 < 4 * it.h))
        if (hits.length === 1) box = hits[0]
      } else if (src.footnote) {
        // A note can move behind later body images, never ahead of earlier ones.
        const page = boxes[index].page
        box = boxes.findLast((b, i) => i >= index && b.page === page && !placed.has(b) && b.y0 > b.vh * .65)
      }
      if (box) placed.set(box, src)
      else flow.push(src)
    }
    for (const b of boxes) out.push({ ...b, src: placed.get(b) || flow.pop() })
  } else if (boxes.length && srcs.length) {
    boxes.sort((a, b) => a.page - b.page || a.y0 - b.y0 || a.x0 - b.x0)
    for (let bi = 0; bi < boxes.length; bi++) {
      const b = boxes[bi], y = b.y0 + b.h / 2
      const near = pvImgHint(b), own = near ? pvTextSrcLine(pvTexts[b.page] || [], near, b.page, anchors) : null
      hints.push(own ? own.order : pvPageHint(b.page, total, pvTexts.length, pvSecAtY(b.page, y), y / (b.vh || 1)))
    }
    const used = new Set(), heap = [], take = bi => {
      const si = pvImgNearest(srcs, hints[bi], used)
      if (si >= 0) pvImgHeapPush(heap, [Math.abs(srcs[si].order - hints[bi]), bi, si])
    }
    for (let bi = 0; bi < boxes.length; bi++) take(bi)
    while (heap.length) { // every box offers its nearest free source: the smallest offer is the next pair of the old full sort
      const [, bi, si] = pvImgHeapPop(heap)
      if (used.has(si)) { take(bi); continue }
      used.add(si)
      out.push({ ...boxes[bi], src: srcs[si] })
    }
    out.sort((a, b) => a.page - b.page || a.y0 - b.y0 || a.x0 - b.x0) // click lookup walks the page in reading order
  }
  pvImgMemo = { sig, outline: pvOutlineGen, shown: shownN, active: activeFile || '', total, imgs: pvImgs.slice(), texts: pvTexts.slice(), out }
  return out
}
function pvImgSame(a, b) { return a.length === b.length && a.every((v, i) => v === b[i]) } // page lists fill in over the render: identity per page, not just the outer array
let pvImgMemo = null // { sig, outline, shown, active, total, imgs, texts, out }
function pvImgCmp(a, b) { return a[0] - b[0] || a[1] - b[1] || a[2] - b[2] } // distance, box, source: exactly the old pair sort
function pvImgNearest(srcs, hint, used) { // closest free source to the page hint, ties in document order
  let lo = 0, hi = srcs.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (srcs[mid].order < hint) lo = mid + 1; else hi = mid }
  let l = lo - 1, r = lo, best = -1, bd = Infinity
  while (l >= 0 || r < srcs.length) {
    const dl = l >= 0 ? Math.abs(srcs[l].order - hint) : Infinity
    const dr = r < srcs.length ? Math.abs(srcs[r].order - hint) : Infinity
    if (Math.min(dl, dr) > bd) break
    if (dl <= dr) { if (!used.has(l) && (dl < bd || (dl === bd && l < best))) { bd = dl; best = l } l-- }
    if (dr <= dl) { if (!used.has(r) && (dr < bd || (dr === bd && r < best))) { bd = dr; best = r } r++ }
  }
  return best
}
function pvImgHeapPush(h, e) {
  h.push(e)
  let i = h.length - 1
  while (i > 0) {
    const p = (i - 1) >> 1
    if (pvImgCmp(h[p], e) <= 0) break
    h[i] = h[p]; i = p
  }
  h[i] = e
}
function pvImgHeapPop(h) {
  const top = h[0], last = h.pop()
  if (!h.length) return top
  let i = 0
  for (;;) {
    const l = i * 2 + 1, r = l + 1
    if (l >= h.length) break
    const c = r < h.length && pvImgCmp(h[r], h[l]) < 0 ? r : l
    if (pvImgCmp(last, h[c]) <= 0) break
    h[i] = h[c]; i = c
  }
  h[i] = last
  return top
}
function pvImgLineHit(line) { // cursor on an image/figure line -> its rendered box
  const imgs = pvImgMatch()
  if (!imgs.length) return null
  const lines = getT().split('\n'), key = activeFile || ''
  const seen = srcViewLine(lines, line), words = seen != null && syncText(seen).length >= 4 // a caption line has its own words on paper: they anchor it, not the picture above
  let best = null, bd = Infinity
  for (const b of imgs) {
    if ((b.src.key || '') !== key || (words && line !== b.src.line)) continue
    const from = pvFigureStart(lines, b.src.line) || b.src.line
    if (line < from || line > pvCallEnd(lines, from)) continue
    const d = Math.abs(line - b.src.line)
    if (d < bd) { bd = d; best = b }
  }
  return best
}
function pvMathNorm(s) { return String(s || '').normalize('NFKC').replace(/\s+/g, '') } // 𝑛 -> n, ligatures kept short
function pvMathLines(items) { // display math: math-font runs alone on their visual line, glyphs in reading order
  const isMath = it => !it.rot && it.fam && /math/i.test(it.fam) && String(it.s || '').trim()
  if (!items.some(isMath)) return []
  const eqNum = o => /^[(\[]?\s*(?:\d+|[A-Za-z]|[ivxlcdm]+)(?:[.\-–]\d+)*[a-z]?\s*[)\]]?$/.test(String(o.s || '').trim()) // "(1)", "(2.3a)": equation numbering in the body font
  const rest = items.filter(o => !o.rot && String(o.s || '').trim() && !isMath(o) && !eqNum(o)), rows = []
  for (const it of items.filter(isMath).sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
    const L = rows[rows.length - 1], h = it.h || 10
    if (!L || Math.abs(it.y - L.y) > Math.max(2, h * 0.7)) rows.push({ y: it.y, h, items: [it] })
    else L.items.push(it)
  }
  const out = []
  for (const L of rows) {
    if (rest.some(o => Math.abs(o.y - L.y) <= Math.max(o.h || 10, L.h) * 0.6)) continue // inline math: ordinary text beside it
    const iv = L.items.slice().sort((a, b) => a.x0 - b.x0)
    L.s = ''
    L.own = []
    for (const it of iv) { // one item can hold several glyphs ("123"): each gets its own slice of the box
      const cs = [...pvMathNorm(it.s)], n = cs.length
      cs.forEach((ch, k) => { L.s += ch; L.own.push(n > 1 ? { ...it, x0: it.x0 + (it.w || 0) * k / n, w: (it.w || 0) / n } : it) })
    }
    if (!L.s) continue
    L.x0 = Math.min(...iv.map(o => o.x0))
    L.x1 = Math.max(...iv.map(o => o.x0 + (o.w || 0)))
    L.y0 = Math.min(...iv.map(o => o.y - (o.h || 10) / 2))
    L.y1 = Math.max(...iv.map(o => o.y + (o.h || 10) / 2))
    L.vw = iv[0].vw
    L.vh = iv[0].vh
    out.push(L)
  }
  return out
}
function pvSrcMath() { // block formulas with their visible glyphs and a source spot for every glyph
  const sig = pvSrcSig()
  if (pvSrcMathMemo && pvSrcMathMemo.sig === sig) return pvSrcMathMemo.out
  const main = pvMainText(), mainN = main.split('\n').length, out = []
  let loose = 0
  for (const src of pvSrcList()) {
    if (!src || !src.text) continue
    const view = srcViewOf(src.text), base = src.key ? (pvFileAnchor(src.key, main) || mainN + (++loose) * 1e5) : 0
    const ord = line => src.key ? base + line / (view.lines.length + 1) : line // a file line is a fraction of its include line: units stay main-file lines
    for (const f of view.math) {
      let s = ''
      const own = []
      for (let li = f.line - 1; li < f.end; li++) {
        const L = view.lines[li]
        for (const seg of L.note ? [L, L.note] : [L]) for (let i = 0; i < seg.s.length; i++) { // a formula inside a footnote lives in the note segment
          const at = seg.map[i]
          if ((L.line === f.line && at < f.from) || (L.line === f.end && at >= f.to)) continue
          const ch = pvMathNorm(seg.s[i])
          for (const c of ch) { s += c; own.push({ line: L.line, at }) }
        }
      }
      const display = f.equation ? f.equation.display : f.display
      const bounds = f.equation?.bounds?.end ? f.equation.bounds : { line: f.line, end: f.end, from: f.from - 1, to: f.to + 1 }
      if (s) out.push({ key: src.key || '', ...bounds, s, own, order: ord(f.line), inline: !display })
    }
  }
  pvSrcMathMemo = { sig, out: out.sort((a, b) => a.order - b.order) }
  return pvSrcMathMemo.out
}
function pvSrcSig() { // every source text: a memo must never survive an edit
  let h = 2166136261
  const mix = s => { for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) }
  for (const s of pvSrcList()) { mix(s.key || ''); mix(s.text || '') }
  return h >>> 0
}
let pvSrcMathMemo = null // { sig, out }
function pvAlign(a, b) { // glyphs of one PDF math line -> a formula (skips on the formula side are free: fraction parts)
  const n = a.length, m = b.length, d = Array.from({ length: n + 1 }, () => new Int16Array(m + 1)), map = new Int32Array(n).fill(-1)
  if (!n || !m) return { cost: n, map }
  for (let i = 1; i <= n; i++) d[i][0] = i
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1], d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  }
  let end = 0
  for (let j = 1; j <= m; j++) if (d[n][j] < d[n][end]) end = j
  for (let i = n, j = end; i > 0;) {
    if (j > 0 && a[i - 1] === b[j - 1] && d[i][j] === d[i - 1][j - 1]) { map[i - 1] = --j; i-- }
    else if (j > 0 && d[i][j] === d[i][j - 1]) j--
    else i--
  }
  return { cost: d[n][end], map }
}
const PV_MATH_MAX_COST = 0.5 // unmatched PDF glyphs per glyph: above this the line is not the same formula
function pvMathCands(L, hint, srcs) { // formulas that explain enough of this visual line, best first
  const out = [], n = srcs.length
  let lo = 0, hi = n
  while (lo < hi) { // srcs is in document order (pvSrcMath): start at the page hint and walk outwards
    const mid = (lo + hi) >> 1
    if (srcs[mid].order < hint) lo = mid + 1
    else hi = mid
  }
  let l = lo - 1, r = lo, best = Infinity, full = false
  while (l >= 0 || r < n) {
    const dl = l >= 0 ? Math.abs(srcs[l].order - hint) : Infinity
    const dr = r < n ? Math.abs(srcs[r].order - hint) : Infinity
    if (full && Math.min(dl, dr) > best) break // a full map owns every glyph: farther formulas can only lose the click and the line
    const ix = dl <= dr ? l-- : r++, f = srcs[ix]
    const al = pvAlign(L.s, f.s)
    let ratio = al.cost / Math.max(1, L.s.length)
    if (ratio > PV_MATH_MAX_COST) { // a wide table row holds several cells: judge the glyphs this formula really covers
      let a = -1, b = -1
      for (let i = 0; i < al.map.length; i++) if (al.map[i] >= 0) { if (a < 0) a = i; b = i }
      const win = b - a + 1
      if (win < 2) continue // a lone glyph in a longer row proves nothing
      let err = 0
      for (let i = a; i <= b; i++) if (al.map[i] < 0) err++
      ratio = err / win
      if (ratio > PV_MATH_MAX_COST) continue
      if ((win - err) / Math.max(1, f.s.length) < 1 - PV_MATH_MAX_COST) continue // the cell must be this formula, not three shared glyphs ("2+2" of a²+b²=c² inside x²+2x+1)
    }
    const score = ratio * 1000 + Math.abs(f.order - hint)
    out.push({ src: f, map: al.map, ratio, score, ix })
    full = full || al.cost === 0
    if (score < best) best = score
  }
  return out.sort((a, b) => a.score - b.score || a.ix - b.ix) // ties keep the document order, as a stable scan would
}
function pvMathMatch() { // PDF math lines -> formulas: glyph similarity first, the page position breaks ties
  const srcs = pvSrcMath(), out = []
  if (!srcs.length) return out
  const total = cm.state.doc.lines || 1, sig = pvSrcSig() // any source edit may move a section or a formula
  const memo = pvMathMemo
  if (memo && memo.sig === sig && memo.outline === pvOutlineGen && memo.shown === shownN && memo.total === total && memo.active === (activeFile || '')
    && memo.texts.length === pvTexts.length && memo.texts.every((t, i) => t === pvTexts[i])) return memo.out // the section map reads the open tab's headings
  for (let pi = 0; pi < pvTexts.length; pi++) for (const L of pvMathLines(pvTexts[pi] || [])) {
    const y = (L.y0 + L.y1) / 2
    const hint = pvPageHint(pi, total, pvTexts.length, pvSecAtY(pi, y), y / (L.vh || 1))
    const cands = pvMathCands(L, hint, srcs)
    if (cands.length) out.push({ page: pi, line: L, src: cands[0].src, map: cands[0].map, cands })
  }
  pvMathMemo = { sig, outline: pvOutlineGen, shown: shownN, total, active: activeFile || '', texts: pvTexts.slice(), out }
  return out
}
let pvMathMemo = null // { sig, outline, shown, total, texts, out }
function pvMathIndex(line, x) { // clicked x -> the glyph under it (nearest center)
  let best = 0, bd = Infinity
  for (let i = 0; i < line.own.length; i++) {
    const it = line.own[i], d = Math.abs(it.x0 + (it.w || 0) / 2 - x)
    if (d < bd) { bd = d; best = i }
  }
  return best
}
function pvMapChunk(map, i) { // contiguous glyphs this formula owns around the clicked one (two grid cells: one cell)
  if (!map || i < 0 || i >= map.length || map[i] < 0) return 0
  let a = i, b = i
  while (a > 0 && map[a - 1] >= 0) a--
  while (b + 1 < map.length && map[b + 1] >= 0) b++
  return b - a + 1
}
function pvMathAt(pi, x, y, sx, sy) { // click inside a display formula (overlapping fraction lines: nearest glyph decides)
  let best = null, bd = Infinity, bg = Infinity
  for (const m of pvMathMatch()) {
    if (m.page !== pi) continue
    const L = m.line, x0 = L.x0 * sx, x1 = L.x1 * sx, y0 = L.y0 * sy, y1 = L.y1 * sy
    const dx = x < x0 ? x0 - x : x > x1 ? x - x1 : 0
    const dy = y < y0 ? y0 - y : y > y1 ? y - y1 : 0
    const d = dx * dx + dy * dy
    if (d > 9) continue // more than 3 CSS px beside a formula: not a hit
    const i = pvMathIndex(L, x / (sx || 1)), it = L.own[i]
    const gx = (it.x0 + (it.w || 0) / 2) * sx, gy = it.y * sy
    const g = (gx - x) * (gx - x) + (gy - y) * (gy - y)
    const cands = m.cands || [{ src: m.src, map: m.map, score: 0 }]
    let pick = null // a visual row can hold two formulas: the clicked glyph says which one
    for (const a of cands) {
      const chunk = pvMapChunk(a.map, i)
      if (!chunk) continue
      if (!pick || chunk > pick.chunk || (chunk === pick.chunk && a.score < pick.score)) pick = { ...a, chunk }
    }
    if (!pick) pick = { ...cands[0], chunk: 0 } // click on whitespace: nearest formula, as before
    if (d < bd || (d === bd && (g < bg || (g === bg && pick.chunk > (best ? best.chunk : 0))))) {
      bd = d; bg = g; best = { ...m, i, src: pick.src, map: pick.map, score: pick.score, chunk: pick.chunk }
    }
  }
  return best
}
function pvMathLineHit(line, col) { // cursor inside a block formula -> its rendered box (all lines of it)
  if (!pvTexts.some(p => p && p.some(it => it.fam && /math/i.test(it.fam)))) return null
  const key = activeFile || '', maths = pvMathMatch()
  if (!maths.length) return null
  let best = null
  for (const m of maths) {
    if (m.src.inline || m.src.key !== key || line < m.src.line || line > m.src.end) continue
    if ((line === m.src.line && col < m.src.from) || (line === m.src.end && col >= m.src.to)) continue
    const L = m.line
    if (!best) best = { page: m.page, x0: L.x0, x1: L.x1, y0: L.y0, y1: L.y1, h: L.y1 - L.y0, vw: L.vw, vh: L.vh }
    else {
      best.x0 = Math.min(best.x0, L.x0); best.x1 = Math.max(best.x1, L.x1)
      best.y0 = Math.min(best.y0, L.y0); best.y1 = Math.max(best.y1, L.y1)
      best.h = best.y1 - best.y0
    }
  }
  return best
}
async function pvJumpSrc(src, col) { // preview object -> its file and line/column (switch tabs only when needed)
  return smGo({ key: src.key, line: src.line, col: col || 0 })
}
async function pvJumpMath(hit) { // clicked formula glyph -> the same line and letter in the source formula
  const map = hit.map || pvAlign(hit.line.s, hit.src.s).map, k = map[hit.i]
  const at = k >= 0 ? hit.src.own[k] : null
  if (!at) return null // no matching glyph: use the formula itself
  return pvJumpSrc({ ...hit.src, line: at.line }, at.at)
}
function pvScrollBox(b, force, typing) { // cursor on an image/formula line -> center its rendered box
  const cv = pvCanvasList()[b.page], pv = $('preview')
  if (!cv) return false
  const pr = pv.getBoundingClientRect(), cr = cv.getBoundingClientRect()
  const sy = cr.height / (b.vh || cv.height || 1)
  const want = pv.scrollTop + (cr.top - pr.top) + ((b.y0 + b.y1) / 2) * sy - pv.clientHeight / 2
  pvFollowTarget(pv, want, force, typing)
  return true
}
function pvFollowTarget(pv, want, force, typing) {
  if (typing && Math.abs(want - pv.scrollTop) <= pv.clientHeight / 3) return // keep the middle two thirds still across line wraps
  const target = smoothTarget(pv, want)
  if (target == null) return
  const distance = Math.abs(target - pv.scrollTop)
  if (distance <= SYNC_PX) {
    if (!typing) smoothStop(pv) // a corrected navigation target supersedes the old glide
    return
  }
  syncEdOff = 0
  syncEdX = -1
  if (force && distance > 300) smoothScroll(pv, target)
  else smoothFollow(pv, target)
}
function pvCaptionCut(s) { // Typst adds "Figure 1: " / "Table 1: " in front of a caption that the source does not have
  const m = String(s || '').match(/^(?:figure|table|listing|algorithm|equation|diagram|chart|abbildung|tabelle|diagramm|gleichung|liste|figura|tabla|tabela|tabella|tableau|ecuación|équation|equazione|equação|figuur|tabel|vergelijking|figur|tabell|ekvation|ligning|rysunek|równanie|obrázek|tabulka|rovnice|kuva|taulukko|şekil|tablo|рисунок|таблица|уравнение|σχήμα|πίνακας|図|表|图|式|그림|표)\s*(?:\d+|[A-Z]|[IVXLC]+)(?:[.\-–]\d+)*\s*[:.：—–-]\s*/iu)
  return m ? m[0].length : 0
}
function pvSuppCut(s) { // a custom supplement ("Fig. 2: ", "Exhibit 3 – ", "Abb. 1. "): a short word, a number and a separator in front of the caption
  const m = String(s || '').match(/^\p{L}{2,14}\.?\s+\d+(?:[.\-–]\d+)*\s*[:.—–-]\s+(?=\p{L})/u)
  return m ? m[0].length : 0
}
function pvNumCut(s) { // "1.2 Results", "A. Anhang", "iv) item": length of a generated numbering prefix before a title (0: none)
  const m = String(s || '').match(/^(?:\d+(?:\.\d+)*\.?|[A-Z]\.|[ivxlcdm]+[.)]|[a-z]\)|\d+\))\s+(?=\p{L})/u)
  return m ? m[0].length : 0
}
function pvBlockLines(items, it) { // paragraph around the click: full visual lines, columns split, normal line step
  const h = Math.max(1, it.h || 10), tol = Math.max(1.5, h * 0.55)
  const ok = items.filter(o => o.s && o.s.trim() && !o.rot && Math.abs((o.h || 0) - h) < Math.max(1, h * 0.14)) // relative: the render scale changes with the page count
  const lines = []
  for (const o of ok.sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
    const L = lines[lines.length - 1]
    if (!L || Math.abs(o.y - L.y) > tol) lines.push({ y: o.y, runs: [[o]] })
    else L.runs[L.runs.length - 1].push(o)
  }
  for (const L of lines) { // wide horizontal gap: two columns, never one paragraph
    const runs = []
    for (const o of L.runs[0].slice().sort((a, b) => a.x0 - b.x0)) {
      const r = runs[runs.length - 1], p = r && r[r.length - 1]
      if (!r || (o.x0 || 0) - ((p.x0 || 0) + (p.w || 0)) > Math.max(h * 1.5, 6)) runs.push([o]) // Typst's column gutter (4% ≈ 2.2em) is wider than any justified space
      else r.push(o)
    }
    L.runs = runs
  }
  const at = lines.findIndex(L => L.runs.some(r => r.includes(it)))
  if (at < 0) return [it]
  const range = r => [Math.min(...r.map(o => o.x0 || 0)), Math.max(...r.map(o => (o.x0 || 0) + (o.w || 0)))]
  const mine = range(lines[at].runs.find(r => r.includes(it)))
  const row = L => {
    for (const r of L.runs) {
      const b = range(r)
      if (Math.min(b[1], mine[1]) - Math.max(b[0], mine[0]) > Math.min(b[1] - b[0], mine[1] - mine[0]) * 0.5) return r
    }
    return null
  }
  let a = at, b = at
  while (a > 0 && lines[a].y - lines[a - 1].y <= h * 1.8 && row(lines[a - 1])) a--
  while (b < lines.length - 1 && lines[b + 1].y - lines[b].y <= h * 1.8 && row(lines[b + 1])) b++
  const out = []
  for (let k = a; k <= b; k++) out.push(...row(lines[k]))
  return out
}
function pvBlockNeedle(items, it, col) { // whole paragraph: a wrapped, repeated line is ambiguous on its own
  const block = pvBlockLines(items, it)
  if (block.length < 2) return []
  return [false, true].map(drop => { // real compound first ("E-Mail"), automatic hyphenation second ("Silbentrennung")
    let s = '', off = 0, soft = false, prev = null
    for (const o of block) {
      const raw = String(o.s || ''), t = raw.trim()
      if (!t) continue
      const same = prev && Math.abs((o.y || 0) - (prev.y || 0)) < Math.max(1.5, (o.h || 10) * 0.55)
      if (s && soft && drop) s = s.slice(0, -1) // the source word continues on the next line
      let sep = 0
      if (s) {
        if (soft) sep = 0
        else if (same && !/\s$/.test(String(prev.s || ''))) { // run split mid-word: no invented space
          const gap = (o.x0 || 0) - ((prev.x0 || 0) + (prev.w || 0))
          sep = gap > Math.max(1, (o.h || 10) * 0.1) ? 1 : 0
        } else sep = 1
      }
      if (o === it) off = s.length + sep + (col || 0)
      s += (sep ? ' ' : '') + t
      soft = /[-\u2010\u00ad]$/.test(t)
      prev = o
    }
    const cut = pvCaptionCut(s)
    return { s: s.slice(cut), off: Math.max(0, off - cut) }
  })
}
function pvClickNeedles(items, it, col) { // clicked item first; short cells and math glyphs add their PDF line
  const out = [], seen = new Set()
  const add = (s, off, min) => {
    s = String(s || '').trim()
    const norm = syncText(s)
    if (norm.length < (min || 4) || seen.has(norm)) return false
    seen.add(norm)
    out.push({ s, off: Math.max(0, Math.min(s.length, off || 0)) })
    return true
  }
  const raw = String(it.s || '').trim(), cut = pvCaptionCut(raw), body = raw.slice(cut)
  for (const blk of pvBlockNeedle(items, it, col)) { // paragraph context first: prose wraps one source line over several PDF lines
    add(blk.s, blk.off)
    const g = pvSuppCut(blk.s)
    if (g && blk.off >= g) add(blk.s.slice(g), blk.off - g) // the same paragraph without a custom supplement prefix
  }
  const num = pvNumCut(body) // "1.2 Results": the heading/list number is generated, the title is in the source
  if (num && (col || 0) - cut >= 0) add(body.slice(num), Math.max(0, (col || 0) - cut - num), 2)
  if (/\p{L}/u.test(body)) add(body, (col || 0) - cut, /\p{L}{3}/u.test(body) ? 2 : 4) // "Yes", "Bob", "FAQ": a three-letter cell is still its own word; "mg" needs its row
  const sup = cut ? 0 : pvSuppCut(body)
  if (sup && (col || 0) >= sup) add(body.slice(sup), (col || 0) - sup)
  if (/\p{L}{3}/u.test(body) && out.length) return out // a real word needs no line guessing
  const bare = !/\p{L}/u.test(body) // no letters: a generated marker (footnote/citation/equation number) or a number in a table cell
  const ih = Math.max(1, it.h || 10)
  for (const tol of [ih * 0.45, ih * 0.9]) { // short cells, numbers and math glyphs: the row is the context (relative to the type size, not to the render scale)
    const line = items.filter(o => !o.rot && Math.abs(o.y - it.y) <= tol).sort((a, b) => a.x0 - b.x0)
    let s = '', off = 0, rest = '', gap = 0
    for (const o of line) {
      const t = String(o.s || '').trim()
      if (!t) continue
      if (o === it) { off = s.length + (s ? 1 : 0) + (col || 0); gap = rest.length } // the marker sits in this gap of the rest
      else rest += (rest ? ' ' : '') + t
      s += (s ? ' ' : '') + t
    }
    const hs = line.filter(o => o !== it && String(o.s || '').trim()).map(o => o.h || 10).sort((a, b) => a - b)
    const cell = bare && hs.length && Math.abs((it.h || 10) - hs[hs.length >> 1]) < ih * 0.15 && !/^[(\[]/.test(body) // full-size digits beside full-size text: a table number, really in the source
    const cut2 = pvCaptionCut(s), text = s.slice(cut2)
    if (cell && /\p{L}{3}/u.test(text)) add(text, off - cut2) // "42" in "Alice 42 Berlin": the row finds the number itself
    if (bare) { // a superscript marker is not in the source: its line still is
      const cut3 = pvCaptionCut(rest), text3 = rest.slice(cut3)
      if (/\p{L}{3}/u.test(text3) && add(text3, Math.max(0, gap - cut3))) break // the caret lands where the marker stands, not at the row start
    }
    if (/\p{L}{3}/u.test(text) && add(text, off - cut2)) break
  }
  if (!out.length && /\p{L}{2}/u.test(body)) add(body, (col || 0) - cut, 2) // alone on its row: the cell itself is all there is
  return out
}
const SRC_MATH = { // visible glyphs for common Typst math commands: tokens still map to the command start
  sum: '∑', prod: '∏', int: '∫', oint: '∮', infty: '∞', infinity: '∞', oo: '∞', partial: '∂', nabla: '∇',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ',
  iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ',
  tau: 'τ', upsilon: 'υ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  arrow: '→', times: '×', div: '÷', plusminus: '±', minus: '−', equiv: '≡', approx: '≈', neq: '≠', in: '∈', subset: '⊂', supset: '⊃',
  'plus.minus': '±', 'minus.plus': '∓', 'arrow.r': '→', 'arrow.l': '←', 'arrow.l.r': '↔', 'arrow.r.double': '⇒', 'arrow.l.r.double': '⇔',
  'arrow.t': '↑', 'arrow.b': '↓', 'arrow.r.bar': '↦', 'in.not': '∉', 'subset.eq': '⊆', 'supset.eq': '⊇', 'eq.not': '≠', 'eq.triple': '≡',
  'epsilon.alt': 'ϵ', 'phi.alt': 'ϕ', 'theta.alt': 'ϑ', 'dot.c': '⋅', 'dot.op': '⋅', 'times.circle': '⊗', 'plus.circle': '⊕',
  dot: '⋅', dots: '…', 'dots.h': '…', 'dots.c': '⋯', 'dots.v': '⋮', ast: '∗', star: '⋆', circle: '∘', compose: '∘', prop: '∝', degree: '°',
  le: '≤', ge: '≥', lt: '<', gt: '>', ne: '≠', eq: '=', forall: '∀', exists: '∃', emptyset: '∅', nothing: '∅', not: '¬',
  and: '∧', or: '∨', union: '∪', sect: '∩', without: '∖', ell: 'ℓ', aleph: 'ℵ', hbar: 'ℏ', prime: '′',
  RR: 'ℝ', NN: 'ℕ', ZZ: 'ℤ', QQ: 'ℚ', CC: 'ℂ'
}
const SRC_MATH_FN = new Set([ // math functions: the call is layout, only its arguments are glyphs (sqrt/root draw a radical)
  'frac', 'root', 'sqrt', 'vec', 'mat', 'cases', 'binom', 'abs', 'norm', 'floor', 'ceil', 'round', 'lr', 'mid', 'attach', 'scripts', 'limits', 'op',
  'upright', 'italic', 'bold', 'cal', 'bb', 'sans', 'mono', 'frak', 'serif', 'display', 'inline', 'script', 'sscript', 'overline', 'underline',
  'overbrace', 'underbrace', 'overbracket', 'underbracket', 'hat', 'tilde', 'macron', 'breve', 'acute', 'grave', 'caron', 'diaer', 'cancel',
  'accent', 'class', 'stretch', 'primes', 'dot', 'dot.double', 'dot.triple', 'arrow', 'arrow.l', 'arrow.l.r', 'bar', 'circle'
])
const SRC_MATH_OPS = [ // math shorthands, longest first: the PDF shows the symbol, never the ASCII
  ['<==>', '⟺'], ['==>', '⟹'], ['|->', '↦'], ['<->', '↔'], ['->', '→'], ['<-', '←'], ['=>', '⇒'], ['<=', '≤'], ['>=', '≥'],
  ['!=', '≠'], ['...', '…'], [':=', '≔'], ['<<', '≪'], ['>>', '≫'], ['-', '−'], ['*', '∗']
]
const SRC_KW = new Set(['let', 'set', 'show', 'import', 'include', 'if', 'for', 'while', 'context', 'return', 'break', 'continue']) // statements run to their line end
const SRC_STR_KEYS = new Set(['caption', 'title', 'attribution', 'header', 'footer', 'body', 'subtitle']) // named string arguments that print their text (alt/description/title of #set document do not)
const SRC_BLOCKS = new Set(['if', 'for', 'while', 'context']) // statements that end with their last block, markup continues right behind it
const SRC_DYNAMIC = new Set([...SRC_BLOCKS, 'set', 'show', 'hide', 'let', 'place', 'figure', 'metadata'])
const SRC_INLINE = new Set(['emph', 'strong', 'text', 'underline', 'overline', 'strike', 'highlight', 'sub', 'super', 'smallcaps', 'upper', 'lower', 'link']) // styling calls: their brackets sit inside a word
const SRC_HIDE = new Set(['let', 'import', 'include', 'metadata']) // these never render where they stand, not even their [content]
const SRC_STR_SHOW = new Set(['text', 'strong', 'emph', 'underline', 'overline', 'strike', 'highlight', 'smallcaps', 'upper', 'lower', 'super', 'sub', 'raw', 'heading', 'quote', 'footnote', 'block', 'box', 'align', 'pad', 'par']) // a positional string argument is the shown body
const SRC_FLOW = new Set([...SRC_INLINE, ...SRC_STR_SHOW, 'page', 'table', 'grid', 'columns', 'stack', 'list', 'enum', 'terms', 'include', 'import'])
const srcViewCache = new Map() // bounded: pvSrcList alternates between open files, never rescan every call
function srcPlainView(raw) { // a data file (.bib): every line is text as written, Typst markup rules (// comments, #, $) do not apply
  const out = raw.split('\n').map((line, li) => {
    const s = line.replace(/\r$/, ''), lead = s.length - s.trimStart().length, t = s.trim()
    return { line: li + 1, s: t, map: t.split('').map((_, k) => lead + k), raw: line }
  })
  return { lines: out, math: [] }
}
function srcViewOf(text) { // visible source text with a raw offset per character (links, raw, math: no URL or markup noise)
  const raw = String(text), hit = srcViewCache.get(raw)
  if (hit) return hit
  const view = /^\s*@[A-Za-z]+\s*[{(]/.test(raw) && !/^\s*[#=]/m.test(raw) ? srcPlainView(raw) : srcViewScan(raw) // BibTeX entries start with @type{
  srcViewCache.set(raw, view)
  if (srcViewCache.size > 8) srcViewCache.delete(srcViewCache.keys().next().value)
  return view
}
function srcViewScan(raw) { // one pass over the whole text: a mode stack carries calls, code blocks, [content] and math across lines
  const lines = raw.split('\n'), out = [], mathSpans = [], notes = []
  const includeSites = [], dynamic = [], images = [], margins = new Set()
  // Code and content blocks introduce local names; a declaration can bind a path or an image.
  const scopes = [new Map()]
  const lookup = name => scopes.findLast(scope => scope.has(name))?.get(name)
  const st = [{ k: 'm' }] // m: markup (c: inside [..]), e: code after # (cl: open brackets, kw: statement), x: display math
  let block = 0, fence = 0, base = 0
  const top = () => st[st.length - 1]
  const endCode = at => {
    const f = st.pop()
    if (f.figure != null && images.length === f.figure + 1) {
      const call = raw.slice(f.start, base + at)
      if (/\bplacement\s*:/.test(call)) images[f.figure].caption = call.match(/\bcaption\s*:\s*[\["]([^\]"]+)[\]"]/)?.[1].trim()
    }
    if (f.range) f.range.to = base + at
  }
  const hidden = () => { for (const f of st) if (f.hide) return true; return false }
  const inactive = () => st.some(f => f.inactive)
  // Literal conditions can rule out drawings, but keep both arms for text ambiguity checks.
  const condition = at => srcMask(raw).slice(at).match(/^\s*if\s+(true|false)\s*[[{]/)?.[1]
  const codeWord = /[\p{L}_][\p{L}\p{N}_-]*/uy
  const literalInclude = /(?:include|import)\s*(?:"([^"\\]+)"|\(\s*"([^"\\]+)"\s*\))/y
  const argEnd = /\s*[,;)}]/y, statementEnd = /[ \t\r]*(?:[;}\]\n]|$)/y
  const trackCode = (f, name, at, args) => {
    const qualified = raw[at - 1] === '.'
    const standard = qualified && raw.endsWith('std.', at) && !/[\p{L}\p{N}_.-]/u.test(raw[at - 5] || '') && !lookup('std')
    const local = !qualified && lookup(name), alias = local?.image
    if ((name === 'image' && (standard || !qualified && !local) || alias) && !hidden() && !inactive()) {
      const tail = raw.slice(at + name.length)
      const call = alias === 'value' ? !/^[.:(]/.test(tail) : /^(?:\.decode)?\(/.test(tail)
      if (call && !/^(?:\.decode)?\(\s*"[^"]*\.svg"/i.test(tail)) {
        const rule = st.find(p => p.name === 'set' || p.name === 'show')
        if (rule?.margin) margins.add(rule.margin)
        else if (!rule) images.push({ raw: at, line: out.length + 1, col: at - base, footnote: inNote() })
      }
    }
    const bound = local?.path
    if (bound && !hidden() && !inactive() && !inNote() && !/^[.:(]/.test(raw[at + name.length] || '')) {
      // A bound include draws at #chapter or align(center, chapter), not at the declaration.
      includeSites.push({ at, line: out.length + 1, path: bound, bound: true, direct: bareBlock(f, at) })
    }
    if ((name === 'include' || name === 'import') && !st.some(p => p.name === 'metadata')) {
      // Only a complete literal path, never the first string of a computed expression.
      const mask = srcMask(raw), block = f.cl.at(-1) === '}'
      const end = args && !block ? argEnd : statementEnd
      literalInclude.lastIndex = at
      const path = literalInclude.exec(mask)
      end.lastIndex = literalInclude.lastIndex
      if (path && (name === 'import' || end.test(mask))) {
        const site = { at, line: out.length + 1, path: path[1] || path[2], note: inNote(), outOfFlow: name === 'import' || inNote() || hidden() }
        // A bare first statement in #{...} prints directly. Nested branches stay uncertain.
        if (bareBlock(f, at)) site.direct = true
        if (inactive()) site.inactive = true
        if (name === 'import') {
          // Named and wildcard imports can shadow layout built-ins just like #let.
          const tail = mask.slice(end.lastIndex), names = tail.match(/^\s*:\s*(?:\(([^)]*)\)|([^;\n}]+))/)
          const moduleName = tail.match(/^\s*as\s+([\p{L}_][\p{L}\p{N}_-]*)/u)?.[1] || site.path.split('/').at(-1).replace(/\.typ$/, '')
          if (!names) scopes.at(-1).set(moduleName, {})
          if (names) for (const part of (names[1] ?? names[2]).split(',')) {
            const imported = part.trim().split(/\s+as\s+|\./).at(-1)
            if (imported) scopes.at(-1).set(imported, {})
          }
        } else {
          const binding = st.findLast(p => p.binding)
          if (binding?.valueAt != null) {
            const wrapper = mask.slice(binding.valueAt, at)
            if (/^(?:\{\s*|(?:block|box|align)\((?:[^()]*,)?\s*|(?:(?:block|box|align)(?:\([^)]*\))?\s*)?\[\s*#)?$/.test(wrapper)) binding.binding.path = site.path
          }
        }
        includeSites.push(site)
      }
    }
    // Computed content can guide navigation but cannot prove a literal comment target.
    const call = raw[at + name.length] === '(' || raw[at + name.length] === '['
    const unknown = call && (!SRC_FLOW.has(name) || (qualified ? !standard : local || lookup('*')))
    const computed = !name || unknown || SRC_DYNAMIC.has(name) || (args && name === 'page')
    if (!computed || st.some(p => p.range)) return
    f.range = { from: at, to: raw.length, depth: args ? f.cl.length : null }
    dynamic.push(f.range)
  }
  const bareBlock = (f, at) => !f.name && f.cl.length === 1 && f.cl[0] === '}' && f.range && !srcMask(raw).slice(f.range.from + 1, at).trim()
  const inNote = () => st.some(f => f.fn || f.attributionDepth) // printed after the body, regardless of argument order
  const wordChar = c => !!c && /[\p{L}\p{N}]/u.test(c) // emphasis between two word chars is literal text
  const mathComments = new Map() // raw offsets to skip when collecting the formula's visible glyphs
  const mathEnd = from => {
    let depth = 0, quote = false, start = 0
    for (let j = from; j < raw.length; j++) {
      const c = raw[j]
      if (depth) {
        if (raw.startsWith('/*', j)) { depth++; j++ }
        else if (raw.startsWith('*/', j)) { j++; if (!--depth) mathComments.set(start, j + 1) }
        continue
      }
      if (c === '\\') { j++; continue }
      if (c === '"') { quote = !quote; continue }
      if (quote) continue
      if (c === '`') {
        let width = 1
        while (raw[j + width] === '`') width++
        if (width === 2) { j++; continue } // empty raw text
        const end = raw.indexOf('`'.repeat(width), j + width)
        if (end < 0) return -1
        j = end + width - 1
        continue
      }
      if (c === '$') return j
      if (raw.startsWith('/*', j)) { start = j++; depth = 1 }
      else if (raw.startsWith('//', j)) {
        const end = raw.indexOf('\n', j)
        if (end < 0) return -1
        mathComments.set(j, end); j = end
      }
    }
    return -1
  }
  for (let li = 0; li < lines.length; li++) {
    if (li) base += lines[li - 1].length + 1
    const line = lines[li], n = line.length, body = { s: '', map: [] }, note = { s: '', map: [], credit: st.some(f => f.attributionDepth) }
    const emit = (ch, at) => {
      if (!ch || ch === '\n' || hidden()) return
      const o = inNote() ? note : body
      if (/\s/.test(ch)) { if (o.s && !o.s.endsWith(' ')) { o.s += ' '; o.map.push(at) } return }
      o.s += ch
      for (let k = 0; k < ch.length; k++) o.map.push(at) // a symbol outside the BMP keeps one raw spot per code unit
    }
    const word = (w, at) => { if (hidden()) return; const o = inNote() ? note : body; for (let k = 0; k < w.length; k++) { o.s += w[k]; o.map.push(at + k) } }
    const literalMark = k => wordChar(line[k - 1]) && wordChar(line[k + 1])
    const closeMath = (span, to) => {
      if (hidden()) return
      // Newlines count as whitespace, including when a delimiter occupies its own line.
      const display = /\s/.test(lines[span.line - 1][span.from] ?? '\n') && /\s/.test(line[to - 1] ?? '\n')
      mathSpans.push({ line: span.line, from: span.from, end: li + 1, to, display, equation: st.find(f => f.name === 'equation') })
    }
    const strEnd = from => { // from the opening quote: index of the closing quote (n: unclosed)
      let j = from + 1
      while (j < n && line[j] !== '"') { if (line[j] === '\\') j++; j++ }
      return Math.min(j, n)
    }
    const urlEnd = (from, content) => { // lowercase http(s) links are one literal token, Typst parses no markup inside
      if (line.slice(from, from + 8) !== 'https://' && line.slice(from, from + 7) !== 'http://') return 0
      let j = from, depth = 0
      while (j < n) {
        const c = line[j]
        if (/\s/.test(c) || c === '`' || c === '<') break
        if (c === '[') depth++
        else if (c === ']') {
          if (depth) depth--
          else if (content) break // inside [...], an unmatched ] closes the block before the link does
        }
        j++
      }
      return j
    }
    const escape = at => { // \# \$ \u{1F600}; a backslash at the line end is a line break
      const u = line.slice(at).match(/^\\u\{([0-9a-fA-F]{1,6})\}/)
      if (u) { try { emit(String.fromCodePoint(parseInt(u[1], 16)), at) } catch (e) {} return at + u[0].length }
      if (at + 1 < n) { emit(line[at + 1], at + 1); return at + 2 }
      emit(' ', at); return n
    }
    const rawInline = at => { // `raw`, ``(empty), ```lang code```: the text is visible, the language tag is not
      let r = 1; while (line[at + r] === '`') r++
      if (r === 2) return at + 2
      const close = line.indexOf('`'.repeat(r), at + r), end = close < 0 ? n : close
      if (r >= 3 && close < 0) { // a fence that continues on the next lines, also as a call argument (#figure(```py … ```, caption: [..]))
        fence = r
        const rest = line.slice(at + r), tag = rest.match(/^[A-Za-z][\w+#.-]*(?=\s|$)/)
        const from = at + r + (tag ? tag[0].length + (rest.length > tag[0].length ? 1 : 0) : 0)
        word(line.slice(from), from)
        return n
      }
      let from = at + r
      if (r >= 3) { const tag = line.slice(from, end).match(/^[A-Za-z][\w+#.-]*(?=\s)/); if (tag) from += tag[0].length + 1 }
      word(line.slice(from, end), from)
      return close < 0 ? n : close + r
    }
    const math = (from, to, span) => { // math source -> the glyphs the PDF shows; commands and shorthands map to their Unicode symbol
      if (span.skip > base) from = Math.max(from, span.skip - base)
      for (let j = from; j < to;) {
        const c = line[j]
        if (c === '/' && mathComments.has(base + j)) {
          span.skip = mathComments.get(base + j)
          j = span.skip - base
          continue
        }
        if (c === '\\') { if (j + 1 < to) emit(line[j + 1], j + 1); j += 2; continue } // \$ escape, "\ " line break
        if (c === '"') { const e = Math.min(strEnd(j), to); word(line.slice(j + 1, e), j + 1); j = e + 1; continue } // "text" in math: upright letters
        if (/\p{L}/u.test(c)) {
          let k = j + 1
          while (k < to && /[\p{L}\p{N}.]/u.test(line[k])) k++
          while (k > j + 1 && line[k - 1] === '.') k-- // "b." at the end of a sentence: the dot is punctuation
          const tok = line.slice(j, k)
          if (line[k] === '(' && SRC_MATH_FN.has(tok)) { if (tok === 'sqrt' || tok === 'root') emit('√', j); j = k; continue } // frac(a, b): only a and b are glyphs
          const g = SRC_MATH[tok] || (tok.includes('.') ? SRC_MATH[tok.slice(0, tok.indexOf('.'))] : '')
          if (g) emit(g, j)
          else word(tok, j)
          j = k; continue
        }
        if (c === '#') { // code inside a formula (#h(1em), #f(x)): layout or computed, never the glyphs of its own source
          j++
          while (j < to && /[\p{L}\p{N}_.-]/u.test(line[j])) j++
          if (line[j] === '(' || line[j] === '[') { const open = line[j], close = open === '(' ? ')' : ']'; let d = 0; while (j < to) { if (line[j] === open) d++; else if (line[j] === close && !--d) { j++; break } j++ } }
          continue
        }
        if (c === '_' || c === '^' || c === '&') { emit(' ', j); j++; continue } // scripts keep their own tokens, & only aligns
        const op = SRC_MATH_OPS.find(([s]) => j + s.length <= to && line.startsWith(s, j))
        if (op) { emit(op[1], j); j += op[0].length; continue }
        emit(c, j); j++
      }
    }
    const openMath = at => { // at the opening $: inline on this line, or a display formula that runs over several lines
      const end = mathEnd(base + at + 1)
      if (end < 0) return at + 1 // a $ typed alone: the text below stays text
      // A heading can also be an equation row. Only recover a stray opener if pairing it would leave an odd delimiter.
      if (end >= base + n && /\n[ \t\r]*\n[ \t]*=+[ \t]/.test(raw.slice(base + at, end))) {
        let odd = false
        for (let next = mathEnd(end + 1); next >= 0; next = mathEnd(next + 1)) odd = !odd
        if (odd) return at + 1
      }
      const span = { k: 'x', line: li + 1, from: at + 1, end }
      emit(' ', at); math(at + 1, Math.min(end - base, n), span)
      if (end < base + n) { closeMath(span, end - base); emit(' ', end - base); return end - base + 1 }
      st.push(span)
      return n
    }
    const expression = j => { // after # in markup, or a declaration inside a code block
      const at = j - 1, m = line.slice(j).match(/^[\p{L}_][\p{L}\p{N}_-]*/u), name = m ? m[0] : ''
      if (!name && !'([{'.includes(line[j] || '-')) return j // stray #: nothing visible
      if (name === 'sym') { // #sym.arrow.r: one visible glyph
        const t = line.slice(j).match(/^sym((?:\.[\p{L}\p{N}]+)+)/u)
        if (t) {
          const path = t[1].slice(1), g = SRC_MATH[path] || SRC_MATH[path.split('.')[0]]
          if (g) emit(g, at)
          return j + t[0].length
        }
      }
      const f = { k: 'e', cl: [], kw: SRC_KW.has(name), hide: SRC_HIDE.has(name), fn: name === 'footnote', name, url: null }
      if (name === 'figure') { f.figure = images.length; f.start = base + j }
      if (name === 'if') {
        f.branch = condition(base + j)
        f.inactive = f.branch === 'false'
      }
      if (name === 'let') {
        const mask = srcMask(raw)
        const bind = mask.slice(base + j).match(/^let\s+([\p{L}_][\p{L}\p{N}_-]*)(\s*=\s*)?/u)
        if (bind) {
          f.binding = {}
          scopes.at(-1).set(bind[1], f.binding)
          if (bind[2]) {
            f.valueAt = base + j + bind[0].length
            const value = mask.slice(f.valueAt)
            f.binding.plain = value.match(/^\[([\p{L}\p{N} ]+)\][ \t]*(?:\r?\n|$)/u)?.[1]
            if (/^(?:std\.)?image(?:\.with\(|[ \t]*(?:[;}\n]|$))/.test(value)) f.binding.image = 'call'
            else if (/^(?:std\.)?image\(/.test(value) && !/^(?:std\.)?image\(\s*"[^"]*\.svg"/i.test(value)) f.binding.image = 'value'
          }
        }
      }
      if (st.length === 1 && line.trim() === '#' + name) body.expansion = lookup(name)?.plain
      if (name || line[j] !== '[') trackCode(f, name, base + j, false)
      if (line.startsWith('#math.equation(', at)) f.bounds = { line: li + 1, from: line.slice(0, at).trim() ? at : 0 }
      if (f.fn) emit(' ', at) // the marker is a gap in the paragraph: a click on it or its back-link lands on the call
      st.push(f)
      if (name) return j + name.length
      if (line[j] === '(') { f.cl.push(')'); return j + 1 } // #(expr)
      if (line[j] === '{') { scopes.push(new Map()); f.cl.push('}'); return j + 1 } // #{ code block }
      return j // #[content]: the expression loop opens it
    }
    let i = 0
    if (fence) { // raw block content: every character is visible, indentation included
      const close = line.indexOf('`'.repeat(fence))
      if (close < 0) {
        const h = hidden(), vis = line.replace(/\r$/, '') // CRLF: the carriage return is not text
        out.push({ line: li + 1, s: h ? '' : vis, map: h ? [] : vis.split('').map((_, k) => k), raw: line }); continue
      }
      word(line.slice(0, close), 0) // closing fence: code before it is still raw text
      fence = 0; i = close
      while (line[i] === '`') i++
    } else if (!block) {
      if (top().k === 'e' && /^\s*=+\s/.test(line)) { // recover at the next heading after an unclosed call
        while (st.length > 1) endCode(0)
        scopes.length = 1
      }
      if (top().k === 'm') {
        const open = line.match(/^\s*(`{3,})/)
        if (open && line.indexOf(open[1], open[0].length) < 0) { fence = open[1].length; out.push({ line: li + 1, s: '', map: [], raw: line }); continue }
        const head = line.match(/^(\s*)(=+)\s+/)
        if (head) i = head[0].length
      }
    }
    while (i < n) {
      const c = line[i], c2 = line[i + 1], f = top()
      if (block) { // /* nested */ comments: everything inside is invisible
        if (c === '*' && c2 === '/') { block--; i += 2 } else if (c === '/' && c2 === '*') { block++; i += 2 } else i++
        continue
      }
      if (f.k === 'x') { // display math continued from a line above
        const close = f.end - base
        math(i, Math.min(close, n), f)
        if (close >= n) { i = n; continue }
        closeMath(f, close)
        emit(' ', close); st.pop(); i = close + 1; continue
      }
      if (f.k === 'e') {
        if (f.kw && f.after && !f.cl.length) { // #if/#for ended with a block: only "else" continues it, anything else is markup again
          const m = line.slice(i).match(/^\s*else\b/)
          if (m) {
            f.after = false; i += m[0].length
            if (f.branch === 'true') f.inactive = true
            else {
              f.branch = condition(base + i)
              f.inactive = f.branch === 'false'
            }
            continue
          }
          endCode(i); continue
        }
        if ((c === ']' || c === ')' || c === '}') && !f.cl.length && st.length > 1) { endCode(i); continue } // a closer for the enclosing content block or call, not for this statement
        if (!f.cl.length && !f.kw) { // between the parts of one expression: name, .field, (args), [content]
          if (f.fn && (c === '[' || c === '(')) {
            f.note = { from: base + i + 1, to: raw.length }
            notes.push(f.note)
          }
          if (c === '(') {
            // Check the resolved field too: #std.page has the same footer as #page.
            if (f.name === 'page') trackCode(f, f.name, base + i, true)
            f.cl.push(')'); i++; continue
          }
          if (c === '[') { scopes.push(new Map()); st.push({ k: 'm', c: true, d: 0, inl: SRC_INLINE.has(f.name) }); if (!SRC_INLINE.has(f.name)) emit(' ', i); i++; continue }
          if (c === '.' && /[\p{L}_]/u.test(c2 || '')) {
            codeWord.lastIndex = i + 1
            f.name = codeWord.exec(line)[0]
            if (f.name === 'footnote') { emit(' ', i); f.fn = true }
            if (f.name === 'metadata') f.hide = true
            if (f.name !== 'include' && f.name !== 'import') trackCode(f, f.name, base + i + 1, false)
            i = codeWord.lastIndex
            continue
          }
          endCode(i); continue // the expression ended: the same character is markup again
        }
        if (c === '"') {
          const e = strEnd(i)
          if (f.includeDepth) { i = e + 1; continue } // path, not a positional string of the enclosing call
          const key = (line.slice(Math.max(0, i - 40), i).match(/([\p{L}\p{N}_-]+)\s*:\s*$/u) || [])[1] // "caption: " in front of the string
          const pos = f.cl.length === 1 && f.cl[0] === ')' && !key // positional, not "fill: …"
          if (f.name === 'link' && pos && !f.url) f.url = { from: i + 1, to: e, li } // #link("https://…") without body shows the address
          else if ((pos && SRC_STR_SHOW.has(f.name)) || (key && f.cl.length && SRC_STR_KEYS.has(key) && (!f.kw || key === 'header' || key === 'footer'))) { emit(' ', i); word(line.slice(i + 1, e).replace(/\\(.)/g, ' $1'), i + 1); emit(' ', e) } // #text(red, "body"), #strong("x"), caption: "Plot", header: "Draft"
          i = e + 1; continue
        }
        if (c === '/' && c2 === '/') break
        if (c === '/' && c2 === '*') { block = 1; i += 2; continue }
        if (c === '`') { i = rawInline(i); continue }
        if (c === '[') { scopes.push(new Map()); st.push({ k: 'm', c: true, d: 0, inl: SRC_INLINE.has(f.name) }); if (!SRC_INLINE.has(f.name)) emit(' ', i); i++; continue }
        if (f.name === 'equation' && f.cl.length === 1) {
          // The scanner already skips nested comments and tracks parentheses across lines.
          if (c === 'b' && /^block\b/.test(line.slice(i))) f.blockAt = base + i
          if ((c === ',' || c === ')') && f.blockAt != null) {
            const arg = srcMask(raw.slice(f.blockAt, base + i))
            f.display = /^block\s*:\s*(?:\(\s*)*true(?:\s*\))*\s*$/.test(arg)
            f.blockAt = null
          }
        }
        // Within call arguments Typst is already in code mode: no leading #.
        if ((f.cl.length || f.name === 'let') && /[\p{L}_]/u.test(c)) {
          codeWord.lastIndex = i
          const name = codeWord.exec(line)[0]
          if (f.name === 'set' && f.cl.length === 1 && /^(header|footer|background|foreground)$/.test(name) && /^\s*:/.test(line.slice(codeWord.lastIndex))) f.margin = name
          if (name === 'if' && line[i - 1] !== '.') { i = expression(i); continue }
          if (f.cl.at(-1) === '}' && (name === 'let' || name === 'set' || name === 'show')) { i = expression(i); continue }
          if (line[i - 1] !== '.' || name !== 'include') trackCode(f, name, base + i, !!f.cl.length)
          i = codeWord.lastIndex
          if (name === 'include' || name === 'import') f.includeDepth = f.cl.length
          if (name === 'attribution' && /^\s*:/.test(line.slice(i))) { f.attributionDepth = f.cl.length; note.credit = true }
          if (name === 'footnote' && (line[i] === '[' || line[i] === '(')) {
            emit(' ', i)
            st.push({ k: 'e', cl: [], name, fn: true })
          }
          continue
        }
        if (c === '$') { i = openMath(i); continue }
        if (c === '(' || c === '{') {
          if (c === '{') scopes.push(new Map())
          f.cl.push(c === '(' ? ')' : '}'); i++; continue
        }
        // A branch in a call affects its own argument, not the next table cell.
        if (c === ')' || c === '}' || c === ',' && f.cl.at(-1) === ')' || c === ';') {
          if (f.cl.length === 1) f.margin = null
          if (f.includeDepth === f.cl.length) f.includeDepth = null
          if (f.attributionDepth === f.cl.length) f.attributionDepth = null
          if (f.range?.depth === f.cl.length && c !== ';') { f.range.to = base + i; f.range = null }
        }
        if (c === ')' || c === '}') {
          if (f.cl.pop() === '}') scopes.pop()
          if (!f.cl.length && f.range?.depth === 0) { f.range.to = base + i + 1; f.range = null }
          if (!f.cl.length && f.note) f.note.to = base + i
          if (!f.cl.length && f.bounds) { f.bounds.end = li + 1; f.bounds.to = i + 1 }
          i++
          if (!f.cl.length && f.url) {
            if (line[i] !== '[' && f.url.li === li) { const u = line.slice(f.url.from, f.url.to), cut = (u.match(/^(?:mailto|tel):/) || [''])[0].length; emit(' ', f.url.from); word(u.slice(cut), f.url.from + cut); emit(' ', i) } // a link whose address sits on another line has no honest offset here
            f.url = null
          }
          if (!f.cl.length && f.kw && SRC_BLOCKS.has(f.name) && c === '}') f.after = true // #if x { … }: an else may follow
          continue
        }
        if (c === ';' && !f.cl.length) { endCode(i); i++; continue }
        i++; continue // code tokens never reach the page
      }
      // markup, at the top or inside [content]
      if (c === 'h') { // lowercase http(s) is a link: slashes, stars and brackets inside stay literal text
        const u = urlEnd(i, !!f.c)
        if (u) { word(line.slice(i, u), i); i = u; continue }
      }
      if (c === '/' && c2 === '/') break // a URL was consumed above, so this is always a comment
      if (c === '/' && c2 === '*') { block = 1; i += 2; continue }
      if (c === '\\') { i = escape(i); continue }
      if (c === '-' && c2 === '?') { i += 2; continue } // soft hyphen shorthand: invisible unless the word breaks there
      if (c === '<') {
        const m = line.slice(i).match(/^<[A-Za-z_][\w:.-]*>/)
        if (m) { i += m[0].length; continue }
        emit(c, i); i++; continue
      }
      if (c === '@' && !wordChar(line[i - 1])) { // @label / @citekey: the PDF shows "Figure 1" or "[1]", never the key
        const m = line.slice(i).match(/^@[\p{L}\p{N}_][\p{L}\p{N}_:.-]*/u)
        if (m) { i += m[0].replace(/[.:-]+$/, '').length; continue }
      }
      if (c === '`') { i = rawInline(i); continue }
      if (c === '$') { i = openMath(i); continue }
      if (c === '#') { i = expression(i + 1); continue }
      if (c === '[') { if (f.c) f.d++; emit(' ', i); i++; continue }
      if (c === ']') {
        if (!(f.c && f.inl && !f.d)) emit(' ', i) // #underline[H]ello: the bracket of a styling call is no word gap
        i++
        if (f.c) {
          if (f.d) f.d--
          else {
            st.pop(); scopes.pop()
            const up = top()
            if (up.note && !up.cl.length) up.note.to = base + i - 1
            if (up.k === 'e' && up.kw && !up.cl.length && SRC_BLOCKS.has(up.name)) up.after = true
          }
        }
        continue
      }
      if (c === '*' || c === '_') { if (literalMark(i)) emit(c, i); i++; continue }
      emit(c, i); i++
    }
    while (st.length > 1 && top().k === 'e' && !top().cl.length) {
      if (top().name === 'let' && /=\s*$/.test(srcMask(raw).slice(base, base + n))) break
      endCode(n)
    }
    const trim = o => ({ s: o.s.trim(), map: o.map.slice(o.s.length - o.s.trimStart().length, o.s.length - (o.s.length - o.s.trimEnd().length)) })
    const L = { line: li + 1, ...trim(body), raw: line }
    if (body.expansion) L.expansion = body.expansion
    if (note.s.trim()) L.note = { ...trim(note), credit: note.credit } // srcViewNorm places it after the paragraph, where the PDF has it too
    out.push(L)
  }
  return { lines: out, math: mathSpans, notes, includeSites, dynamic, images, margins }
}
function srcObjs(text) { // Use the markup scanner's real calls, never raw matches in prose or definitions.
  const { images = [], includeSites = [], dynamic = [], margins = [] } = srcViewOf(text)
  return { images, includeSites, dynamic, margins }
}
const SRC_CJK = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u // scripts without spaces: matching needs one word per character
function pvNormCaret(text) { // syncText words with the raw offset of every character (click -> exact letter)
  const { s, map } = syncNormMap(String(text))
  let out = '', om = [], gap = true
  for (let i = 0; i < s.length;) {
    const cp = s.codePointAt(i), ch = String.fromCodePoint(cp), step = ch.length
    if (/[\p{L}\p{N}]/u.test(ch)) {
      out += ch
      for (let k = 0; k < step; k++) om.push(map[i + k])
      gap = false
      if (SRC_CJK.test(ch)) { out += ' '; om.push(map[i]); gap = true } // Han/kana: one word per character, like the source view
    } else if (!gap) { out += ' '; om.push(map[i]); gap = true }
    i += step
  }
  if (out.endsWith(' ')) { out = out.slice(0, -1); om.pop() }
  return { s: out, map: om }
}
function srcViewNorm(view) { // visible document -> normalized words, single spaced, absolute raw offset per character
  if (view.norm) return view.norm
  const parts = [], map = [], notes = []
  let base = 0, gap = true
  const put = (seg, at) => { // one visible segment, normalized, every character with its absolute raw offset
    const nm = syncNormMap(seg.s)
    for (let i = 0; i < nm.s.length;) {
      const cp = nm.s.codePointAt(i), ch = String.fromCodePoint(cp), step = ch.length
      if (/[\p{L}\p{N}]/u.test(ch)) {
        parts.push(ch)
        for (let k = 0; k < step; k++) map.push(at + (seg.map[nm.map[i + k]] ?? 0))
        gap = false
        if (SRC_CJK.test(ch)) { parts.push(' '); map.push(at + (seg.map[nm.map[i]] ?? 0)); gap = true } // Han/kana: one word per character, like the PDF needle
      } else if (!gap) { parts.push(' '); map.push(at + (seg.map[nm.map[i]] ?? 0)); gap = true }
      i += step
    }
  }
  const sep = at => { if (parts.length && parts[parts.length - 1] !== ' ') { parts.push(' '); map.push(at) } gap = true } // line break keeps words apart
  const flush = () => { for (const n of notes) { put(n.seg, n.at); sep(n.at + n.len) } notes.length = 0 } // footnotes follow their paragraph, as on paper
  for (const L of view.lines) {
    const raw = L.raw || ''
    if (!raw.trim() || /^\s*=+\s/.test(raw)) flush()
    put(L, base)
    if (L.note) notes.push({ seg: L.note, at: base, len: raw.length })
    base += raw.length + 1
    sep(base - 1)
  }
  flush()
  while (parts.length && parts[parts.length - 1] === ' ') { parts.pop(); map.pop() }
  view.norm = { s: parts.join(''), map }
  return view.norm
}
function srcViewWords(view) { // visible document -> words with raw span and a raw offset for every letter
  if (view.words) return view.words
  const doc = srcViewNorm(view), out = []
  for (const m of doc.s.matchAll(/[\p{L}\p{N}]+/gu)) {
    const at = m.index
    out.push({ w: m[0], at, raw: doc.map[at], map: doc.map.slice(at, at + m[0].length) })
  }
  view.words = out
  return out
}
function pvCaretIndex(nw, off) { // click column in the PDF text -> index in the normalized needle
  let k = 0
  while (k < nw.s.length && nw.map[k] < (off || 0)) k++
  return k
}
function pvViewPos(txt, s, off, hint) { // clicked visible text -> source letter (markup, URLs, raw and math stay out of the way)
  const view = srcViewOf(txt), doc = srcViewNorm(view), nw = pvNormCaret(s)
  if (nw.s.length < 2 || !doc.s) return -1
  const hp = posOfLine(txt, hint)
  const land = at => { // matched run -> the character under the click
    const k = pvCaretIndex(nw, off)
    if (k >= nw.s.length) return srcAfter(txt, doc.map[Math.min(doc.s.length - 1, at + nw.s.length - 1)]) // right half of the last letter: caret behind it
    return doc.map[Math.max(0, Math.min(doc.s.length - 1, at + k))] // a space/boundary click keeps its own source spot
  }
  let best = -1, bd = Infinity, p = -1
  while ((p = doc.s.indexOf(nw.s, p + 1)) >= 0) {
    if ((p && doc.s[p - 1] !== ' ') || (p + nw.s.length < doc.s.length && doc.s[p + nw.s.length] !== ' ')) continue
    const d = Math.abs(doc.map[p] - hp)
    if (d < bd) { bd = d; best = p }
  }
  if (best >= 0) return land(best)
  const cn = nw.s.replace(/ /g, '')
  if (!nw.s.includes(' ') || cn.length < 12) return -1
  const cd = srcViewCompact(doc) // the PDF text layer drops a line-break hyphen ("Arbeitsunfä" + "higkeits…"): compare the letters without word gaps
  let q = -1
  while ((q = cd.s.indexOf(cn, q + 1)) >= 0) {
    const a = cd.at[q], z = cd.at[q + cn.length - 1]
    if ((a && doc.s[a - 1] !== ' ') || (z + 1 < doc.s.length && doc.s[z + 1] !== ' ')) continue // still whole words at both ends
    const d = Math.abs(doc.map[a] - hp)
    if (d < bd) { bd = d; best = q }
  }
  if (best < 0) return -1
  const k = pvCaretIndex(nw, off), c = nw.s.slice(0, k).replace(/ /g, '').length
  if (c >= cn.length || (c > 0 && nw.s[k] === ' ')) return srcAfter(txt, doc.map[cd.at[best + c - 1]]) // a click in a word gap: the caret stays behind the word before it
  return doc.map[cd.at[best + c]]
}
function srcViewCompact(doc) { // normalized document without word gaps, with the index of every letter in doc.s
  if (doc.compact) return doc.compact
  let s = ''
  const at = []
  for (let i = 0; i < doc.s.length; i++) if (doc.s[i] !== ' ') { s += doc.s[i]; at.push(i) }
  doc.compact = { s, at }
  return doc.compact
}
function srcAfter(txt, p) { // raw offset just behind the character at p (surrogate pairs and combining marks included)
  if (p == null || p < 0) return p
  let q = p + (txt.codePointAt(p) > 0xffff ? 2 : 1)
  while (q < txt.length && /\p{M}/u.test(String.fromCodePoint(txt.codePointAt(q)))) q += txt.codePointAt(q) > 0xffff ? 2 : 1
  return Math.min(q, txt.length)
}
function pvViewWords(txt, s, off, hint, minCtx) { // fallback: the clicked word, context first, then the nearest hint line; minCtx: neighbours that must agree
  const view = srcViewOf(txt), words = srcViewWords(view), nw = pvNormCaret(s)
  if (!words.length || !nw.s) return -1
  const want = []
  for (const m of nw.s.matchAll(/[\p{L}\p{N}]+/gu)) want.push({ w: m[0], at: m.index })
  if (!want.length) return -1
  const k = pvCaretIndex(nw, off)
  let wi = want.findIndex(w => k <= w.at + w.w.length)
  if (wi < 0) wi = want.length - 1
  const cw = Math.max(0, Math.min(want[wi].w.length - 1, k - want[wi].at))
  const hp = posOfLine(txt, hint)
  let best = -1, bd = Infinity, bc = 0
  for (let i = 0; i < words.length; i++) {
    if (words[i].w !== want[wi].w) continue
    let ctx = 0
    for (let d = 1; d <= 3; d++) {
      const a = want[wi - d], b = want[wi + d]
      if (a && i - d >= 0 && words[i - d].w === a.w) ctx++
      if (b && i + d < words.length && words[i + d].w === b.w) ctx++
    }
    const d = Math.abs(words[i].raw - hp) - ctx * 1e6 // context beats a far-away coincidence
    if (d < bd) { bd = d; best = i; bc = ctx }
  }
  if (best < 0 || bc < Math.min(minCtx || 0, want.length - 1)) return -1 // a lone common word ("the") in this file proves nothing about the clicked text
  const w = words[best]
  if (k >= want[wi].at + want[wi].w.length && wi === want.length - 1 && !(minCtx > 0)) return srcAfter(txt, w.map[w.map.length - 1]) // caret behind the last letter of the clicked run
  return w.map[Math.min(cw, w.map.length - 1)]
}
function syncText(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/gu, ' $& ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() // NFKC first: 𝐸 -> E -> e; Han/kana have no spaces: every character is its own word
}
function syncPlain(text) { // source markup -> the words the PDF actually shows (best effort, no parser)
  return syncText(String(text)
    .replace(/<[A-Za-z_][\w:.-]*>/g, ' ') // labels only: "a < b" stays readable
    .replace(/#[a-zA-Z]\w*(?:\([^()]*(?:\([^()]*\)[^()]*)*\))?\[([^\]]*)\]/g, ' $1 ') // #link(..)[text], #emph[..], #grid(columns: (1fr, 1fr))[..]: keep the visible text
    .replace(/[`*_]/g, ' '))
}
function syncShow(text) { // source markup -> display text: casing kept, labels/markup dropped
  return String(text)
    .replace(/<[A-Za-z_][\w:.-]*>/g, ' ')
    .replace(/#[a-zA-Z]\w*(?:\([^()]*(?:\([^()]*\)[^()]*)*\))?\[([^\]]*)\]/g, ' $1 ')
    .replace(/[`*_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
function syncNormMap(line) { // normalized text + raw offset of every normalized char (math/ligatures keep their position)
  let s = '', map = []
  for (let i = 0; i < line.length;) {
    const c = line.charCodeAt(i)
    if (c < 128 && !(line.charCodeAt(i + 1) >= 0x300)) { s += c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : line[i]; map.push(i); i++; continue } // plain ASCII: nothing to normalize (fast path, the sync map scans whole documents)
    let j = i + (line.codePointAt(i) > 0xffff ? 2 : 1) // one code point …
    while (j < line.length && /\p{M}/u.test(String.fromCodePoint(line.codePointAt(j)))) j += line.codePointAt(j) > 0xffff ? 2 : 1 // … plus its marks: a+¨ -> ä
    const n = line.slice(i, j).normalize('NFKC').toLowerCase().replace(/[­​⁠﻿]/g, '') // soft hyphen / zero-width: no word gap, no letter
    for (let k = 0; k < n.length; k++) map.push(i)
    s += n
    i = j
  }
  return { s, map }
}
function syncWords(t) { // source words in document order with their raw line/offset (markup and reflow safe)
  const out = []
  t.split('\n').forEach((line, i) => {
    const plain = syncPlain(line)
    if (!plain) return
    const { s, map } = syncNormMap(line)
    let from = 0
    for (const w of plain.split(' ')) {
      if (!w) continue
      const at = s.indexOf(w, from)
      out.push({ w, ln: i + 1, at: at >= 0 && map[at] != null ? map[at] : from })
      if (at >= 0) from = at + w.length
    }
  })
  return out
}
function syncNeedleAt(t, needle, hint, wi) { // PDF text -> source pos of its wi-th word, across line breaks and markup
  const words = syncWords(t), want = syncText(needle).split(' ')
  const w0 = Math.max(0, wi || 0)
  if (!want[0]) return -1
  const soft = /[-\u2010\u00ad]$/.test(String(needle).trim()) // line-break hyphen: the source has the whole word
  let best = -1, bd = Infinity
  for (let i = 0; i < words.length; i++) {
    if (!(want.length === 1 && soft ? words[i].w.startsWith(want[0]) : words[i].w === want[0])) continue
    let n = 0
    while (n < want.length && i + n < words.length) {
      const last = n === want.length - 1
      if (!(last && soft ? words[i + n].w.startsWith(want[n]) : words[i + n].w === want[n])) break
      n++
    }
    if (n < Math.min(3, want.length) || w0 >= n) continue // the clicked word must be inside the matched run
    const d = Math.abs(words[i].ln - hint)
    if (d < bd) { bd = d; best = i }
  }
  if (best < 0) return -1
  const w = words[Math.min(words.length - 1, best + w0)]
  return posOfLine(t, w.ln) + w.at
}
function syncAnchor(lines, line) { // source line of the open tab -> its first word on paper (null: nothing on paper belongs to it)
  if (!(lines[line - 1] || '').trim()) return null
  return smHitAt(posOfLine(lines.join('\n'), line))
}
const srcViewLines = new WeakMap() // one scan per lines array: syncNearPair and pvSecAtY ask line after line
function srcViewLine(lines, line) { // visible text of one source line in its document context (null: no scanner loaded)
  if (typeof srcViewOf !== 'function' || !Array.isArray(lines)) return null
  let view = srcViewLines.get(lines)
  if (!view) { view = srcViewOf(lines.join('\n')); srcViewLines.set(lines, view) }
  const L = view.lines[line - 1]
  return L ? (L.s || (L.note ? L.note.s : '')) : null // a line inside a footnote body has only its note text
}
function pvViewPage(pv, off) { // page at the reading point: viewport center, shifted to the last preview click
  const pr = pv.getBoundingClientRect(), mid = pr.top + pv.clientHeight / 2 + (off || 0)
  const slots = pv.querySelectorAll('.pvPage')
  for (let k = 0; k < slots.length; k++) if (slots[k].getBoundingClientRect().bottom > mid) return k
  return -1
}
function pvCallEnd(lines, from) { // line with the closing bracket of a call opened at `from` (best effort)
  let d = 0, block = 0, str = false, raw = 0
  for (let ln = from; ln <= lines.length; ln++) {
    const s = lines[ln - 1] || ''
    if (ln > from && !block && !str && !raw && /^=+\s/.test(s.trim())) return ln - 1 // an open call never swallows the next section
    for (let i = 0; i < s.length; i++) {
      const c = s[i], n = s[i + 1]
      if (block) { // /* … */ (nested): parens inside are prose
        if (c === '/' && n === '*') { block++; i++ } else if (c === '*' && n === '/') { block--; i++ }
        continue
      }
      if (str) { if (c === '\\') i++; else if (c === '"') str = false; continue } // strings may span lines
      if (raw) { // `raw` and ```blocks```: brackets are text
        if (c === '`') {
          let r = 1
          while (s[i + r] === '`') r++
          if (r >= raw) raw = 0
          i += r - 1
        }
        continue
      }
      if (c === '\\') { i++; continue } // escaped bracket in markup: \) does not close
      if (c === '`') {
        let r = 1
        while (s[i + r] === '`') r++
        raw = r
        i += r - 1
        continue
      }
      if (c === '/' && (n === '/' || n === '*')) { // bare URLs (https://…) are not comments
        const before = s.slice(0, i)
        const url = /(?:^|\s)[a-z][a-z0-9+.-]*:$/i.test(before) || /(?:^|\s)[a-z][a-z0-9+.-]*:\/\/\S*$/i.test(before)
        if (url) { i++; continue }
        if (n === '/') break
        block = 1; i++
        continue
      }
      if (c === '"') { str = true; continue }
      d += c === '(' || c === '[' ? 1 : c === ')' || c === ']' ? -1 : 0
    }
    if (d <= 0) return ln
  }
  return lines.length
}
function pvFigureStart(lines, line) { // outermost figure/table/image call that contains `line` (0: none)
  const cand = []
  for (let ln = line; ln >= 1; ln--) {
    const s = (lines[ln - 1] || '').trim()
    if (/^=+\s/.test(s)) break
    if (/^#(?:figure|table|image)\s*\(/.test(s)) cand.push(ln)
  }
  for (let k = cand.length - 1; k >= 0; k--) if (line <= pvCallEnd(lines, cand[k])) return cand[k] // farthest open call wins
  return 0
}
function pvFigureHint(lines, line) { // cursor inside a figure call: its own caption names the page
  const from = pvFigureStart(lines, line)
  if (!from) return null
  const to = pvCallEnd(lines, from)
  if (line > to) return null
  let cap = 0 // inside caption: [ … ] spanning lines: its text lines are the anchor
  for (let ln = from; ln <= to; ln++) {
    const s = (lines[ln - 1] || '').trim()
    if (cap) {
      const hit = syncAnchor(lines, ln)
      if (hit) return hit
      if (s.includes(']')) cap = 0
      continue
    }
    if (!/(?:^|[\s,])caption\s*:/.test(s)) continue // same-line captions start on the opener itself
    if (!s.includes(']')) cap = 1
    const hit = syncAnchor(lines, ln)
    if (hit) return hit
  }
  return null
}
function syncNearPair(lines, line) { // nearest anchored content above and below (blank/command lines)
  const mask = srcMask(lines.join('\n')).split('\n') // a fenced example is text, never a real page/column break
  const scan = (from, to, dir) => {
    for (let ln = from; dir > 0 ? ln <= to : ln >= to; ln += dir) {
      const s = (lines[ln - 1] || '').trim()
      if (!s) continue
      if (/^#(?:pagebreak|colbreak)\b/.test((mask[ln - 1] || '').trim())) return null // text on one side of the break belongs to the other page/column
      const hit = syncAnchor(lines, ln)
      if (hit) return hit
    }
    return null
  }
  const from = pvFigureStart(lines, line)
  const end = from ? pvCallEnd(lines, from) : 0
  const inFig = from > 0 && line <= end
  return {
    back: scan(line - 1, Math.max(1, line - 12), -1),
    fwd: scan(line + 1, inFig ? end : Math.min(lines.length, line + 12), 1) // inside a figure: its own span only
  }
}
function pvGuessBetween(pair) { // no anchor on this line: the paper space between the text above and below
  if (!pair || (!pair.back && !pair.fwd)) return null
  const b = pair.back, f = pair.fwd
  const box = (it, pi, y) => ({ page: pi, x0: it.x0 || 0, x1: (it.x0 || 0) + (it.w || 0), y0: y, y1: y, h: it.h || 10, vw: it.vw || 1, vh: it.vh || 1 })
  if (!f) return box(b.it, b.pi, b.it.y + (b.it.h || 10) / 2 + (b.it.h || 10) / 2)
  if (!b) return box(f.it, f.pi, f.it.y - (f.it.h || 10) / 2 - (f.it.h || 10) / 2)
  if (b.pi === f.pi) return box(b.it, b.pi, (b.it.y + (b.it.h || 10) / 2 + f.it.y - (f.it.h || 10) / 2) / 2)
  return box(b.it, b.pi, b.it.y + (b.it.h || 10)) // other page: just below the text above
}
function pvGuessLine(line, sec) { // no text anchor at all: proportional inside the section window, else the document
  const lines = cm.state.doc.lines || 1, n = pvTexts.length
  if (!n) return null
  let p0 = 0, p1 = n - 1, l0 = 1, l1 = lines
  if (sec) {
    p0 = Math.max(0, sec.page)
    p1 = Math.max(p0, Math.min(n - 1, sec.endPage))
    l0 = sec.line
    l1 = Math.max(l0 + 1, Math.min(lines, sec.endLine || lines))
  }
  const f = Math.max(0, Math.min(1, (line - l0) / Math.max(1, l1 - l0)))
  const page = Math.max(0, Math.min(n - 1, Math.floor(p0 + f * (p1 - p0 + 1) - 1e-9)))
  const slot = pvSlots && pvSlots[page], h = slot ? (+slot.dataset.w || 0) * (+slot.dataset.r || 0) : (pvPageSize ? pvPageSize.height : 842)
  const span = p1 - p0 + 1, within = span > 1 ? (p0 + f * span - page) : f
  return { page, x0: 0, x1: 0, y0: within * h, y1: within * h, h: 1, vw: slot ? +slot.dataset.w || h : h, vh: h }
}
function syncToPv(force, typing) { // force: explicit navigation (outline/find), works even with follow off
  const edge = force ? 0 : syncEdge // read once: a stale end from an earlier editor scroll never steers a later sync
  syncEdge = 0
  const fileTab = !!activeFile && !window.changeSession && /\.typ$/i.test(activeFile) // an included chapter is on the page too: its text and its own headings (also in the PDF outline) anchor it
  if ((!followAll && !force) || !docId || tplName || (activeFile && !window.changeSession && !fileTab)) return
  if (scrollRestore && !scrollRestore.pv) return // reopened doc: saved preview spot wins over the first follow
  const pv = $('preview')
  if (!pv.scrollHeight || document.body.classList.contains('editonly')) return
  if (edge && !fileTab) { syncView = -1; syncMiss = false; smoothFollow(pv, edge < 0 ? 0 : pv.scrollHeight - pv.clientHeight); return } // the first or last line of the document is on screen: so is the first or last page
  const at = syncView >= 0 ? syncView : cm.state.selection.main.head
  const { number: line, from } = cm.state.doc.lineAt(Math.max(0, Math.min(cm.state.doc.length, at)))
  // A partial index can match the wrong copy of repeated text, even on a successful hit.
  syncMiss = !typing && syncView < 0 && pvTextDone.includes(false) && { doc: cm.state.doc, at, index: pvTextDone, force }
  syncView = -1
  const sec = pvSecAtLine(line)
  let hit = smHitAt(at, typing)
  const obj = typing && hit ? null : pvImgLineHit(line) || pvMathLineHit(line, at - from)
  if (obj && (!sec || (obj.page >= sec.page && obj.page <= sec.endPage))) {
    pvScrollBox(obj, force, typing); return
  }
  if (hit && sec && (hit.pi < sec.page || hit.pi > sec.endPage)) hit = null // never let an #outline() entry or header on another page hijack this section
  if (typing && (!hit || (sec && sec.line === line && hit.pi !== sec.page))) return
  if (sec && sec.line === line && (!hit || hit.pi !== sec.page)) { // heading line: PDF outline owns its exact page and Y even before text indexing finishes
    syncEdOff = 0; syncEdX = -1
    pvGotoTarget({ page: sec.page, top: sec.top != null ? sec.top : null })
    return
  }
  if (!hit) {
    const lines = getT().split('\n')
    hit = pvFigureHint(lines, line)
    if (hit && sec && (hit.pi < sec.page || hit.pi > sec.endPage)) hit = null
    if (!hit) { // blank/command line: the spot between its neighbours, else a proportional estimate
      const win0 = sec ? Math.max(0, sec.page) : 0, win1 = sec ? Math.min(pvTexts.length - 1, sec.endPage) : pvTexts.length - 1
      let pending = false // a render is still indexing its pages: no proportional jump now, the retry in pvTextAll follows with real text
      for (let k = win0; k <= win1; k++) if (!pvTextDone[k]) { pending = true; break }
      if (force && sec && pending) { syncEdOff = 0; syncEdX = -1; pvGotoTarget({ page: sec.page, top: sec.top != null ? sec.top : null }); return }
      const near = pvGuessBetween(syncNearPair(lines, line))
      const guess = near || (pending ? null : (fileTab && !sec ? null : pvGuessLine(line, sec))) // a file line has no ratio on the main document
      if (guess) { pvScrollBox(guess, force); return }
      if (pending) return
    }
  }
  if (!hit) { // no matching words: still show the section page, but never yank the preview out of it
    const at = pvViewPage(pv)
    if (sec && at >= 0 && (at < sec.page || at > sec.endPage)) pvGotoTarget({ page: sec.page, top: null })
    return
  }
  const cv = pvCanvasList()[hit.pi]
  if (!cv) return
  const pr = pv.getBoundingClientRect(), cr = cv.getBoundingClientRect()
  const want = pv.scrollTop + cr.top - pr.top + hit.it.y * cr.height / (hit.it.vh || cv.height || 1) - pv.clientHeight / 2
  pvFollowTarget(pv, want, force, typing)
}
async function pvSyncDest(dest) { // internal PDF link: the editor cursor follows the same destination
  if (!syncOn || !docId || tplName || !dest) return // a link click is a click: the eye does not gate it
  const items = pvTexts[dest.page] || [], slot = pvSlots[dest.page]
  if (!items.length || !slot) return
  const hPt = (+slot.dataset.w || 0) * (+slot.dataset.r || 0)
  const vh = items[0].vh || hPt
  const y = dest.top != null ? Math.max(0, Math.min(vh, vh - dest.top * pvScale)) : 0 // dest.top is PDF points, vh viewport units
  const lx = dest.left != null ? dest.left * pvScale : null // XYZ left: on a two-column page the column decides, not only the height
  const rank = it => { // text that starts at or below the destination first: a location marks the top of its element
    const top = it.y - (it.h || 10) / 2, d = top >= y - 2 ? top - y : (y - top) * 3
    return d + (lx != null ? Math.abs((it.x0 || 0) - lx) * 0.1 : 0) + (it.y + (it.h || 10) / 2 < y ? (it.h || 10) * 2 : 0)
  }
  const anchor = items.filter(it => /[\p{L}\p{N}]/u.test(it.s || '')).sort((a, b) => rank(a) - rank(b))[0]
  try { // a figure or equation destination: the picture/formula box at that height owns the jump, not the paragraph above it
    const gap = b => !items.some(it => it.s.trim() && it.y > y && it.y < b.y0 && (lx == null || it.x0 + it.w >= b.x0 - 8)) // nothing printed between the destination and the box
    const vw = (items[0] && items[0].vw) || hPt * 0.7
    const box = pvImgMatch().filter(b => b.page === dest.page && b.y1 >= y - 4 && (b.y0 <= y + 12 || (b.y0 <= y + 60 * pvScale && gap(b))) && (lx == null || (lx >= b.x0 - vw * 0.45 && lx <= b.x1 + 8))) // a figure's location sits at its block top and left edge, the picture is centered one block gap lower
      .sort((a, b) => Math.abs(a.y0 - y) - Math.abs(b.y0 - y) || (lx == null ? 0 : Math.abs(a.x0 - lx) - Math.abs(b.x0 - lx)))[0]
    if (box) return await pvJumpSrc(box.src, box.src.col || 0)
    const eq = pvMathMatch().filter(m => m.page === dest.page && m.line.y1 >= y - 4 && m.line.y0 <= y + 60 * pvScale && gap(m.line)) // an equation destination: the formula right below it, not the paragraph after it
      .sort((a, b) => a.line.y0 - b.line.y0)[0]
    if (eq && (!anchor || anchor.y >= eq.line.y0 - 2)) {
      const at = eq.src.own && eq.src.own[0]
      return await pvJumpSrc({ ...eq.src, line: at ? at.line : eq.src.line }, at ? at.at : 0)
    }
  } catch (e) {}
  if (!anchor) return
  const M = smMap(), tk = smTokenAt(M, dest.page, items.indexOf(anchor), 0), res = tk ? smResolve(M, tk.ti, 0) : null // the text at the destination; a bibliography entry lives in its .bib file
  return res && smGo(res)
}
function pvWordChar(c) { return !!c && /[\p{L}\p{N}]/u.test(c) } // whole words only: "pi" must never match inside "Typst"
function locateNear(t, s, hint) { // nearest whole-word hit to the hint line (short cell texts too)
  s = (s || '').trim()
  if (s.length < 2) return -1
  const hp = posOfLine(t, hint)
  let best = -1, bd = Infinity, p = -1
  while ((p = t.indexOf(s, p + 1)) >= 0) {
    if ((p && pvWordChar(t[p - 1])) || (p + s.length < t.length && pvWordChar(t[p + s.length]))) continue
    const dd = Math.abs(p - hp)
    if (dd < bd) { bd = dd; best = p }
  }
  return best
}
let syncFlashT = 0
function cmTop(pos) { // scrollTop matching smScrollEd's exact content-space bijection (centered in interior, smooth at ends)
  const sc = cm.scrollDOM, y = typeof smEdY === 'function' ? smEdY(pos) : (cm.lineBlockAt(pos).top + cm.lineBlockAt(pos).height / 2)
  const max = Math.max(0, sc.scrollHeight - sc.clientHeight)
  return typeof smPhiInv === 'function' && (!activeFile || !syncEdTab()) ? smPhiInv(y, sc.clientHeight, max) : y - sc.clientHeight / 2
}
function cmGlide(pos) { // same rule as the preview: live target tracks CodeMirror height-map measurement
  try {
    const sc = cm.scrollDOM, at = Math.max(0, Math.min(cm.state.doc.length, pos)), fn = () => cmTop(at)
    if (Math.abs(fn() - sc.scrollTop) > 300) smoothScroll(sc, fn)
    else smoothFollow(sc, fn)
  } catch (e) {}
}
function cmJump(pos, holdPv, forcePv) { // smooth editor jump + brief line flash; holdPv: a preview click keeps the preview where it is; forcePv: explicit navigation
  cancelSyncPv() // the jump owns the next sync, no stale cursor/scroll target
  if (holdPv) leadBy('pv') // preview click: CM settling during the editor glide must never pull the preview away
  else { cancelSyncEd(); leadBy('ed') }
  const line = cm.state.doc.lineAt(Math.max(0, Math.min(cm.state.doc.length, pos)))
  const deco = Decoration.set([Decoration.line({ class: 'cm-syncLine' }).range(line.from)])
  const anchor = Math.max(line.from, Math.min(line.to, pos))
  const repeat = holdPv && cm.state.selection.main.empty && cm.state.selection.main.head === anchor
  syncSkip = true // this selection is the jump, not a reader cursor move
  try { cm.dispatch({ selection: { anchor }, effects: [setSyncLine.of(deco)] }) } finally { syncSkip = false }
  cm.focus()
  // A second click on the same source position can move the browser caret
  // into the paper before CM observes it. CM skips writing an unchanged caret.
  if (repeat && cm.hasFocus && anchor >= cm.viewport.from && anchor <= cm.viewport.to) {
    const { node, offset } = cm.domAtPos(anchor)
    getSelection().collapse(node, offset)
  }
  cmGlide(pos)
  if (!holdPv) { syncView = -1; syncToPv(forcePv) } // outline/find jump: both panes start their glide in the same frame
  clearTimeout(syncFlashT)
  syncFlashT = setTimeout(() => { try { cm.dispatch({ effects: setSyncLine.of(Decoration.none) }) } catch (e) {} }, 850)
}
function jumpPos(pos) { cmJump(pos, true) } // preview click: editor glides, the preview stays put

function pvCharW(c) { // rough proportional widths: a straight character count picks the neighbour word
  if (c === ' ') return 0.25
  if ('iljtf'.includes(c)) return 0.3
  if ('mwMW'.includes(c)) return 0.8
  if (c >= 'A' && c <= 'Z') return 0.65
  if (c >= '0' && c <= '9') return 0.5
  if (".,;:!|'’".includes(c)) return 0.25
  if ('()[]'.includes(c)) return 0.33
  return 0.5
}
function pvTextW(s) { let w = 0; for (const c of s) w += pvCharW(c); return w }
function pvPxWords(cv, it, words) { // per-character boxes from rendered ink: justified spaces and real letter edges
  try {
    const n = words.length, ctx = n && cv.getContext ? cv.getContext('2d') : null
    if (!ctx) return null
    const px = cv.width / (it.vw || cv.width), py = cv.height / (it.vh || cv.height)
    const x0 = Math.max(0, Math.floor(it.x0 * px)), x1 = Math.min(cv.width, Math.ceil((it.x0 + it.w) * px))
    const y0 = Math.max(0, Math.floor((it.y - (it.h || 10) / 2) * py)), y1 = Math.min(cv.height, Math.ceil((it.y + (it.h || 10) / 2) * py))
    if (x1 - x0 < 2 || y1 - y0 < 2) return null
    const img = ctx.getImageData(x0, y0, x1 - x0, y1 - y0), W = img.width, H = img.height, d = img.data, ink = new Uint8Array(W)
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
      const i = (y * W + x) * 4
      if (d[i + 3] > 24 && 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] < 190) { ink[x] = 1; break }
    }
    const runs = []
    for (let x = 0; x < W; x++) {
      const last = runs[runs.length - 1]
      if (!ink[x]) continue
      if (last && last[1] === x - 1) last[1] = x
      else runs.push([x, x])
    }
    if (runs.length < n) return null // touching letters: no honest word boxes left
    const groups = runs.map(r => [r])
    const narrowest = () => {
      let g = 1, best = Infinity
      for (let i = 1; i < groups.length; i++) {
        const a = groups[i - 1][groups[i - 1].length - 1][1], b = groups[i][0][0]
        if (b - a < best) { best = b - a; g = i }
      }
      return g
    }
    while (groups.length > n) { // merge the narrowest gap: a letter gap, never a word space
      const g = narrowest()
      groups[g - 1] = groups[g - 1].concat(groups[g])
      groups.splice(g, 1)
    }
    return groups.map((g, wi) => pvCharBoxes(g, words[wi][0], x0))
  } catch (e) { return null }
}
function pvCharBoxes(runs, word, base) { // glyph runs -> one box per character (ligatures keep their letter count)
  const chars = [...word]
  let rs = runs.map(r => [r[0] + base, r[1] + base])
  while (rs.length > chars.length) { // i-dot, accents: merge the narrowest gap inside the glyph
    let g = 1, best = Infinity
    for (let i = 1; i < rs.length; i++) if (rs[i][0] - rs[i - 1][1] < best) { best = rs[i][0] - rs[i - 1][1]; g = i }
    rs[g - 1][1] = rs[g][1]
    rs.splice(g, 1)
  }
  if (rs.length === chars.length) return rs
  const start = rs.length ? rs[0][0] : base, end = rs.length ? rs[rs.length - 1][1] : base
  const total = chars.reduce((a, c) => a + pvCharW(c), 0) || 1
  let cum = 0
  return chars.map(c => {
    const a = start + (end - start) * cum / total
    cum += pvCharW(c)
    return [a, start + (end - start) * cum / total]
  })
}
function pvCharUnits(word, k) { // character index -> code units (never stop inside a surrogate pair)
  let i = 0
  for (const c of word) { if (!k--) break; i += c.length }
  return i
}
function pvClickChar(word, frac) { // proportional fallback when no canvas pixels are available
  let total = 0
  for (const c of word) total += pvCharW(c)
  const at = Math.max(0, Math.min(1, frac)) * total
  let cum = 0, k = 0
  for (const c of word) {
    if (at < cum + pvCharW(c) / 2) break
    cum += pvCharW(c)
    k++
  }
  return pvCharUnits(word, k)
}
function pvClickEstimate(raw, at) { // proportional column for an offset inside a run
  const lead = raw.length - raw.trimStart().length
  let cum = 0, best = 0, bd = Infinity, inside = 0
  for (let i = 0; i < raw.length;) {
    if (/\s/.test(raw[i])) { cum += pvCharW(raw[i]); i++; continue }
    const from = i, begin = cum
    while (i < raw.length && !/\s/.test(raw[i])) { cum += pvCharW(raw[i]); i++ }
    const d = at < begin ? begin - at : at > cum ? at - cum : 0
    if (d < bd) { bd = d; best = from - lead; inside = pvClickChar(raw.slice(from, i), (at - begin) / Math.max(0.01, cum - begin)) }
  }
  return best + inside
}
function pvClickCol(it, x, y, cssW, cssH, baseW, cv) { // click x -> the clicked letter, not the word start
  const raw = it.s || '', body = raw.trim()
  if (!body) return 0
  if (it.rot) { // rotated run: project the click onto its own baseline, then estimate the letter
    const sx = cssW / (it.vw || baseW || 1), sy = cssH / (it.vh || 1)
    const c = Math.cos(it.ang || 0), s = Math.sin(it.ang || 0)
    const u = (x / sx - (it.x0 || 0)) * c + (y / sy - (it.y0 || it.y || 0)) * s
    if ((it.w || 0) <= 0) return 0
    return pvClickEstimate(raw, Math.max(0, Math.min(1, u / it.w)) * pvTextW(raw))
  }
  const words = [...body.matchAll(/\S+/g)]
  const boxes = cv && !/[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(body) ? pvPxWords(cv, it, words) : null
  if (boxes) { // rendered pixels: real word edges and real letter boundaries, even across justified spaces
    const at = x * (cv.width / cssW), span = b => [b[0][0], b[b.length - 1][1]]
    let best = 0, bd = Infinity
    for (let i = 0; i < boxes.length; i++) {
      const b = span(boxes[i]), d = at < b[0] ? b[0] - at : at > b[1] ? at - b[1] : 0
      if (d < bd) { bd = d; best = i } // ties go left: the end of a word belongs to it
    }
    const b = boxes[best]
    let k = 0, kb = Infinity
    for (let i = 0; i <= b.length; i++) { // caret boundaries: every letter start plus the word end
      const bx = i < b.length ? b[i][0] : b[b.length - 1][1]
      const d = Math.abs(at - bx)
      if (d <= kb) { kb = d; k = i } // ties go right: the right half of a letter puts the caret behind it
    }
    return words[best].index + pvCharUnits(words[best][0], k)
  }
  const scale = cssW / (it.vw || baseW || 1), w = (it.w || 0) * scale
  if (w <= 0) return 0
  let frac = (x - (it.x0 || 0) * scale) / w
  if (/[֐-ࣿיִ-﷿ﹰ-﻿]/.test(body)) frac = 1 - frac // right-to-left run: the logical start sits on the right edge
  return pvClickEstimate(raw, frac * pvTextW(raw)) // estimate when the canvas was evicted
}
function pvItemDist(it, x, y, sx, sy) { // CSS distance to the text box, never to its center: long lines stay clickable everywhere
  if (it.rot) { // rotated run: distance in its own baseline frame, not to the axis-aligned shadow
    const c = Math.cos(it.ang || 0), s = Math.sin(it.ang || 0)
    const u = (x / sx - (it.x0 || 0)) * c + (y / sy - (it.y0 || it.y || 0)) * s
    const v = (x / sx - (it.x0 || 0)) * s - (y / sy - (it.y0 || it.y || 0)) * c
    const du = u < 0 ? -u : u > (it.w || 0) ? u - it.w : 0
    const dv = v < 0 ? -v : v > (it.h || 10) ? v - it.h : 0
    return (du * sx) * (du * sx) + (dv * sy) * (dv * sy)
  }
  const x0 = (it.x0 || 0) * sx, x1 = x0 + (it.w || 0) * sx
  const yc = (it.y || 0) * sy, hh = Math.max(4, (it.h || 10) * sy / 2)
  const dx = x < x0 ? x0 - x : x > x1 ? x - x1 : 0
  const dy = y < yc - hh ? yc - hh - y : y > yc + hh ? y - yc - hh : 0
  return dx * dx + dy * dy
}
