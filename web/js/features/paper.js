// --- Paper: the printed document as text ---
// The compiler reports every printed letter with its place on the page, its place in the source and the structure
// around it (compiler/glyph_map.rs). Selecting, copying and commenting on the preview all work on this one model.
// Nothing here compares words or guesses: no origin means the letter was generated (a number, a bullet).
//
// A "unit" is one printed character (grapheme). A position p is the gap before unit p, a range is [from, to).
const PAPER_RUN = 18, PAPER_GLYPH = 6, PAPER_NONE = 0xffffffff
const PAPER_KIND = { par: 1, heading: 2, item: 3, cell: 4, caption: 5, note: 6, outline: 7, raw: 8, equation: 9, margin: 10, fill: 11 }
const PAPER_RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/
const PAPER_CJK = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/

function paperBytes(text) { // UTF-8 offset -> UTF-16 offset
  const map = new Uint32Array(new TextEncoder().encode(text).length + 1)
  let b = 0, i = 0
  for (const ch of text) {
    const c = ch.codePointAt(0), n = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4
    for (let k = 0; k < n; k++) map[b + k] = i
    b += n; i += ch.length
  }
  map[b] = i
  return map
}
const paperGraphemes = globalThis.Intl?.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null
const paperSplit = s => s.length < 2 ? [s] : paperGraphemes ? Array.from(paperGraphemes.segment(s), g => g.segment) : Array.from(s)

function paperParse(bytes, sources, mainPath) { // sources: path -> the text this render was compiled from, '' = the document
  const buf = bytes.slice().buffer, [nr, ng, nt, nf] = new Uint32Array(buf, 0, 4)
  const R = new Uint32Array(buf, 16, nr), Rf = new Float32Array(buf, 16, nr)
  const G = new Uint32Array(buf, 16 + nr * 4, ng), Gf = new Float32Array(buf, 16 + nr * 4, ng)
  const at = 16 + (nr + ng) * 4, dec = new TextDecoder()
  const files = dec.decode(new Uint8Array(buf, at + nt, nf)).split('\n').map(id => { // @ws/…"/path": the project, anything else is a package
    const path = id.startsWith('@ws/') ? id.match(/"\/(.*)"/)?.[1] : null
    const key = path == null ? null : '/' + path === mainPath ? '' : path
    const text = key == null ? null : sources.get(key)
    return text == null ? null : { key, text, map: paperBytes(text) }
  })
  const runs = []
  for (let r = 0; r < nr; r += PAPER_RUN) {
    const raw = new Uint8Array(buf, at + R[r + 3], R[r + 4]), text = dec.decode(raw), same = text.length === raw.length
    const units = []
    let prev = -1
    for (let k = 0; k < R[r + 2]; k++) {
      const q = (R[r + 1] + k) * PAPER_GLYPH, lo = G[q + 2] >>> 16, hi = G[q + 2] & 0xffff, x = Gf[q], w = Gf[q + 1]
      if (G[q + 2] === prev && units.length) { const u = units.at(-1); u.x1 = Math.max(u.x1, x + w); continue } // several glyphs draw one character
      prev = G[q + 2]
      const f = G[q + 3], file = f === PAPER_NONE ? null : files[f >> 1]
      const s = same ? text.slice(lo, hi) : dec.decode(raw.subarray(lo, hi))
      const a = file ? file.map[G[q + 4]] : 0, b = file ? file.map[G[q + 5]] : 0
      const parts = paperSplit(s), exact = !!(f & 1), each = exact && b - a === s.length
      let o = 0
      parts.forEach((p, i) => { // a ligature is as many characters as it prints
        units.push({ s: p, lo: lo + o, x0: x + w * i / parts.length, x1: x + w * (i + 1) / parts.length, file,
          a: each ? a + o : a, b: each ? a + o + p.length : b, exact })
        o += p.length
      })
    }
    if (!units.length) continue
    const rtl = PAPER_RTL.test(text)
    if (rtl) units.sort((p, q) => p.lo - q.lo) // reading order, the boxes keep their place
    const m = Array.from(Rf.subarray(r + 9, r + 15)), size = Rf[r + 15]
    const run = { page: R[r], block: R[r + 5], kind: R[r + 6], inside: R[r + 7], cell: R[r + 8], m, size, asc: Rf[r + 16], desc: Rf[r + 17], units, rtl, text }
    run.stream = run.inside & 1 << PAPER_KIND.margin ? 1 : run.inside & 1 << PAPER_KIND.note ? 2 : 0
    let x0 = Infinity, x1 = -Infinity
    for (const u of units) { if (u.x0 < x0) x0 = u.x0; if (u.x1 > x1) x1 = u.x1 }
    run.lx0 = x0; run.lx1 = x1
    const xs = [], ys = []
    for (const x of [x0, x1]) for (const y of [-run.asc, -run.desc]) { xs.push(m[0] * x + m[2] * y + m[4]); ys.push(m[1] * x + m[3] * y + m[5]) }
    run.x0 = Math.min(...xs); run.x1 = Math.max(...xs); run.y0 = Math.min(...ys); run.y1 = Math.max(...ys)
    run.flat = Math.abs(m[1]) < 1e-3 && Math.abs(m[2]) < 1e-3
    run.em = size * Math.hypot(m[0], m[1])
    runs.push(run)
  }
  return paperBuild(runs)
}

function paperSameLine(a, b) { // printed side by side on one baseline (a raised number too)
  const em = Math.max(a.em, b.em), gap = Math.max(b.x0 - a.x1, a.x0 - b.x1)
  const over = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0), low = Math.min(a.y1 - a.y0, b.y1 - b.y0)
  return a.page === b.page && a.flat && b.flat && a.cell === b.cell && over > low * .4 && gap < em * 3
}
function paperBuild(runs) {
  for (let i = 0; i < runs.length; i++) { // right-to-left words of one line are drawn from the right: back into reading order
    if (!runs[i].rtl) continue
    let j = i
    for (let k = i + 1; k < runs.length && paperSameLine(runs[k - 1], runs[k]) && (runs[k].rtl || !/[\p{L}\p{N}]/u.test(runs[k].text)); k++) if (runs[k].rtl) j = k
    if (j > i) runs.splice(i, j - i + 1, ...runs.slice(i, j + 1).reverse())
    i = j
  }
  const lines = [], groups = [], pages = [], units = [], runOf = []
  let line = null, group = null
  const grow = (box, r) => { box.x0 = Math.min(box.x0, r.x0); box.x1 = Math.max(box.x1, r.x1); box.y0 = Math.min(box.y0, r.y0); box.y1 = Math.max(box.y1, r.y1) }
  runs.forEach((r, ri) => {
    r.at = units.length
    for (const u of r.units) { units.push(u); runOf.push(ri) }
    r.end = units.length
    delete r.units
    const last = runs[ri - 1]
    if (!line || !paperSameLine(last, r) || last.stream !== r.stream) {
      line = { page: r.page, x0: r.x0, x1: r.x1, y0: r.y0, y1: r.y1, runs: [] }
      lines.push(line)
      const g = group, near = g && g.page === r.page && g.block === r.block && g.cell === r.cell && r.block
        && r.y0 - g.y1 < r.em * 1.5 && r.y0 > g.y0 - 1 && r.x0 < g.x1 && r.x1 > g.x0
      if (!near) { // one column's share of a paragraph, one cell, one heading …
        group = { page: r.page, block: r.block, cell: r.cell, x0: r.x0, x1: r.x1, y0: r.y0, y1: r.y1, lines: [], margin: r.stream === 1 }
        groups.push(group)
        ;(pages[r.page] ||= []).push(group)
      }
      group.lines.push(line)
    }
    line.runs.push(r)
    r.line = line
    grow(line, r); grow(group, r)
  })
  const cells = new Map() // cell -> printed box, for "beside" and "below" in tables
  for (const r of runs) if (r.cell) {
    const c = cells.get(r.cell)
    if (c) { if (c.page === r.page) grow(c, r) } else cells.set(r.cell, { page: r.page, x0: r.x0, x1: r.x1, y0: r.y0, y1: r.y1 })
  }
  for (const list of pages) for (const g of list || []) if (g.margin) { // printed behind or over the text: a watermark, not a header or footer
    g.back = !g.lines[0].runs[0].flat || list.some(o => !o.margin && Math.min(o.x1, g.x1) - Math.max(o.x0, g.x0) > 1 && Math.min(o.y1, g.y1) - Math.max(o.y0, g.y0) > Math.min(o.y1 - o.y0, g.y1 - g.y0) * .5)
  }
  return { units, runs, runOf, lines, groups, pages, cells, n: units.length }
}

// --- Reading: what lies between two printed characters ---
const PAPER_DENSE = 1 << PAPER_KIND.item | 1 << PAPER_KIND.outline | 1 << PAPER_KIND.raw // lines without a blank line between them
const paperSoft = s => s === '\u00ad'
function paperGap(P, p, q) { // the text between unit p and the next read unit q: nothing, a space, a tab or a break
  const A = P.runs[P.runOf[p]], B = P.runs[P.runOf[q]]
  if (A === B) return ''
  const u = P.units[p], v = P.units[q], space = /\s$/.test(u.s) || /^\s/.test(v.s)
  if (B.kind === PAPER_KIND.fill || A.kind === PAPER_KIND.fill) return ''
  const between = u.file && u.file === v.file && u.b <= v.a ? u.file.text.slice(u.b, v.a) : null
  if (A.block && A.block === B.block && (paperSoft(u.s) || between === '')) return '' // one word over a line, column or page end
  if (paperSameLine(A, B)) return space || Math.max(B.x0 - A.x1, A.x0 - B.x1) < Math.max(A.em, B.em) * .15 ? '' : ' '
  if (A.cell !== B.cell) {
    const a = P.cells.get(A.cell), b = P.cells.get(B.cell)
    if (!a || !b) return '\n\n'
    return a.page === b.page && b.x0 >= a.x1 - 1 && b.y0 < a.y1 && b.y1 > a.y0 ? '\t' : '\n'
  }
  if (A.block === B.block) { // one paragraph, wrapped; without a block (loose text in a box) lines at normal distance belong together
    const close = A.page === B.page && B.y0 > A.y0 && B.y0 - A.y1 < Math.max(A.em, B.em) * .7
    const one = u.file && !u.exact && !v.exact && u.file === v.file && u.a === v.a && u.b === v.b // printed by one call, like #lorem
    if (between != null && /\\\s/.test(between)) return '\n'
    if (A.block || one || close && between != null && /^[ \t]*\n?[ \t]*$/.test(between)) {
      return space || paperSoft(u.s) || between === '' || PAPER_CJK.test(u.s) && PAPER_CJK.test(v.s) ? '' : ' '
    }
    return close ? '\n' : '\n\n'
  }
  return A.inside & B.inside & PAPER_DENSE ? '\n' : '\n\n'
}
function* paperUnits(P, from, to, all) { // the units a range reads: running headers and footnotes on the way stay out
  if (from >= to) return
  const first = P.runs[P.runOf[from]], last = P.runs[P.runOf[to - 1]]
  const reads = r => !r.stream || (all ? r.stream === 2 : r.stream === first.stream && r.page === first.page || r.stream === last.stream && r.page === last.page)
  for (const notes of [false, true]) for (let i = from; i < to;) { // footnotes read after the text they interrupt
    const r = P.runs[P.runOf[i]], end = Math.min(to, r.end)
    if (reads(r) && (r.stream === 2) === notes) while (i < end) yield i++
    else i = end
  }
}
const paperPlain = s => s === '\u00a0' ? ' ' : /[\u{1d400}-\u{1d7ff}\u210e]/u.test(s) ? s.normalize('NFKC') : s.replace(/[\u2060\u200b\u202a-\u202e\u2066-\u2069]/g, '')
function paperText(P, from, to, all) {
  const out = []
  let prev = -1, fill = false
  for (const i of paperUnits(P, from, to, all)) {
    if (P.runs[P.runOf[i]].kind === PAPER_KIND.fill) { fill = true; continue } // dotted leaders
    if (prev >= 0) out.push(fill ? '\t' : paperGap(P, prev, i))
    fill = false
    const s = P.units[i].s
    if (!paperSoft(s)) out.push(paperPlain(s))
    prev = i
  }
  return out.join('').replace(/ +(?=\n|\t|$)/g, '').replace(/\t +/g, '\t').replace(/^\n+|\n+$/g, '')
}
function paperWord(P, i) { // the word around unit i, across a hyphenated line end
  const glued = (p, q) => q < P.n && p >= 0 && P.runs[P.runOf[p]].stream === P.runs[P.runOf[q]].stream && paperGap(P, p, q) === '' && !/\s/.test(P.units[p].s + P.units[q].s)
  let a = i, b = i + 1
  while (a > 0 && i - a < 200 && glued(a - 1, a)) a--
  while (b < P.n && b - i < 200 && glued(b - 1, b)) b++
  if (!globalThis.Intl?.Segmenter) return [a, b]
  const start = [], end = []
  let text = ''
  for (let k = a; k < b; k++) { start.push(text.length); if (!paperSoft(P.units[k].s)) text += P.units[k].s; end.push(text.length) }
  const seg = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text).containing(Math.min(start[i - a], Math.max(0, text.length - 1)))
  if (!seg) return [a, b]
  const s0 = seg.index, s1 = s0 + seg.segment.length
  let lo = i, hi = i + 1
  while (lo > a && start[lo - 1 - a] >= s0) lo--
  while (hi < b && end[hi - a] <= s1) hi++
  return [lo, hi]
}
function paperBlock(P, i) { // the paragraph, cell, heading … around unit i, over page and column breaks
  const r = P.runs[P.runOf[i]], same = o => r.block ? o.block === r.block : o.line === r.line
  let ri = P.runOf[i], a = ri, b = ri
  for (let k = ri - 1; k >= 0 && (same(P.runs[k]) || P.runs[k].stream !== r.stream || r.block && P.runs[k].line === P.runs[a].line); k--) if (same(P.runs[k])) a = k
  for (let k = ri + 1; k < P.runs.length && (same(P.runs[k]) || P.runs[k].stream !== r.stream); k++) if (same(P.runs[k])) b = k
  return [P.runs[a].at, P.runs[b].end]
}

// --- Pointing: page point (pt) -> position in the text ---
const paperOff = (lo, hi, v) => v < lo ? lo - v : v > hi ? v - hi : 0
function paperReach(P, i) { // what a drag that starts at unit i may reach: only text like it ('back': a watermark), else null for the text and this page's header and footer
  const r = P.runs[P.runOf[Math.max(0, Math.min(P.n - 1, i))]], g = P.pages[r.page].find(o => o.lines.includes(r.line))
  return { page: r.page, edge: g.margin && !g.back, back: g.back }
}
function paperAim(P, page, x, y, d) { // the place a drag points at; d: paperReach of its start
  if (d.back) return paperHit(P, page, x, y, 'back')
  const text = paperHit(P, page, x, y, 'text')
  if (page !== d.page || text?.on) return text
  const edge = paperHit(P, page, x, y, 'edge') // the header or footer of the page it began on
  return edge && (!text || edge.on || d.edge && paperNearer(P, page, y)) ? edge : text
}
function paperPress(P, page, x, y) { // the place a click or press points at: text first, a watermark only on its letters and away from any text
  const text = paperHit(P, page, x, y, 'text')
  if (text?.near) return text
  const any = paperHit(P, page, x, y)
  if (!any || any.on || !paperReach(P, any.i).back) return any
  const edge = paperHit(P, page, x, y, 'edge')
  return edge && (!text || paperNearer(P, page, y)) ? edge : text || any
}
function paperNearer(P, page, y) { // the height is closer to a header or footer than to the text
  const far = want => Math.min(...P.pages[page].filter(g => !g.back && g.margin === want).map(g => paperOff(g.y0, g.y1, y)))
  return far(true) <= far(false)
}
function paperHit(P, page, x, y, only) { // only: 'text', 'edge' (header, footer) or 'back' (behind the text); { p: position, i: nearest unit, on: really over it, near: within its paragraph }
  const list = P.pages[page]
  if (!list) return null
  let g = null, best = Infinity, area = Infinity
  for (const c of list) {
    if (only && only !== (c.back ? 'back' : c.margin ? 'edge' : 'text')) continue
    const d = Math.hypot(paperOff(c.x0, c.x1, x), paperOff(c.y0, c.y1, y)), a = (c.x1 - c.x0) * (c.y1 - c.y0)
    if (d < best - .01 || d < best + .01 && a < area) { g = c; best = d; area = a }
  }
  if (!g) return null
  let line = null
  best = Infinity
  for (const l of g.lines) { // inside a paragraph the height alone decides: right of a short last line is still that line; pieces of one row (a formula) go by the side
    const d = paperOff(l.y0, l.y1, y) * 1e3 + paperOff(l.x0, l.x1, x) * 10 + Math.abs((l.y0 + l.y1) / 2 - y)
    if (d < best) { line = l; best = d }
  }
  let run = null, lx = 0
  best = Infinity
  let over = null // right on a piece: that one, however the row around it is stacked
  for (const l of g.lines) for (const r of l.runs) {
    const d = Math.abs((r.y0 + r.y1) / 2 - y)
    if (r.flat && x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1 && d < best) { over = r; best = d }
  }
  if (over) line = over.line
  best = Infinity
  for (const r of over ? [over] : line.runs) {
    const [a, b, c, d, e, f] = r.m, det = a * d - b * c || 1, px = x - e, py = y - f, u = (d * px - c * py) / det
    const dist = paperOff(r.lx0, r.lx1, u) * Math.hypot(a, b)
    if (dist < best) { run = r; lx = u; best = dist }
  }
  let i = run.at, off = Infinity
  for (let k = run.at; k < run.end; k++) {
    const u = P.units[k], d = Math.abs((u.x0 + u.x1) / 2 - lx) - (u.x1 - u.x0) / 2
    if (d < off) { off = d; i = k }
  }
  const u = P.units[i], after = lx > (u.x0 + u.x1) / 2, near = paperOff(g.x0, g.x1, x) + paperOff(g.y0, g.y1, y) < 1
  return { p: i + Number(after !== run.rtl), i, near, on: best < 1 && off < 1 && paperOff(line.y0, line.y1, y) < 1 }
}
function paperBoxes(P, from, to, all) { // the ink of a range: per page [{ m, x, y, w, h }] in the run's own coordinates
  const out = new Map()
  let run = null, box = null
  const push = () => { if (box) { if (!out.has(run.page)) out.set(run.page, []); out.get(run.page).push(box) } box = null }
  for (const i of paperUnits(P, from, to, all)) {
    const r = P.runs[P.runOf[i]], u = P.units[i]
    if (r !== run) {
      const last = run, tail = box
      push()
      run = r
      const l = r.line // one height per line, no steps at raised or smaller letters
      const scale = Math.hypot(r.m[2], r.m[3]) || 1
      const y = r.flat ? (l.y0 - r.m[5]) / (r.m[3] || 1) : -r.asc, h = r.flat ? (l.y1 - l.y0) / scale : r.asc - r.desc
      box = { m: r.m, x: u.x0, x1: u.x1, y, h }
      if (tail && last.line === l && r.flat && r.x0 > last.x1 && tail.x1 >= last.lx1 - .01) tail.x1 = (r.x0 - last.m[4]) / (last.m[0] || 1) // close the word gap
    } else { box.x = Math.min(box.x, u.x0); box.x1 = Math.max(box.x1, u.x1) }
  }
  push()
  return out
}

// --- Paper <-> source ---
function paperOrigin(P, from, to, key) { // the one source passage a printed range stands for: { key, from, to }, null without any origin; key: its share in this file, else in the first one
  const parts = [], body = i => P.runs[P.runOf[i]].stream !== 1
  let units = [...paperUnits(P, from, to)].filter(i => P.units[i].file)
  if (units.some(body)) units = units.filter(body) // a page header or background the drag began in says nothing about the text
  const exact = new Map() // file -> sorted starts of literal letters
  for (const i of units) { const u = P.units[i]; if (u.exact) { if (!exact.has(u.file)) exact.set(u.file, []); exact.get(u.file).push(u.a) } }
  for (const list of exact.values()) list.sort((a, b) => a - b)
  const wraps = u => { // a node that merely contains selected letters (a heading behind its number) says nothing of its own
    const list = exact.get(u.file)
    if (!list) return false
    let lo = 0, hi = list.length
    while (lo < hi) { const mid = lo + hi >> 1; if (list[mid] < u.a) lo = mid + 1; else hi = mid }
    return lo < list.length && list[lo] < u.b
  }
  for (const i of units) {
    const u = P.units[i], last = parts.at(-1)
    if (!u.exact && wraps(u)) continue
    if (last && last.file === u.file && u.a >= last.a && u.a - last.b <= 40 && u.b >= last.b) { last.b = u.b; last.n++ }
    else if (!(last && last.file === u.file && last.a === u.a && last.b === u.b)) parts.push({ file: u.file, a: u.a, b: u.b, n: 1, side: P.runs[P.runOf[i]].inside & (1 << PAPER_KIND.note | 1 << PAPER_KIND.caption) })
    else last.n++
  }
  if (!parts.length) return null
  // Text can be printed out of source order (a #let, a loop, a caption above its figure). Take the chain of parts that
  // covers the most selected letters while running forward through one file; far jumps must pay for what they swallow.
  const first = key == null ? parts[0].file : parts.find(p => p.file.key === key)?.file
  if (!first) return null
  let best = null
  parts.forEach((p, i) => {
    p.score = p.n; p.from = p.a
    for (let k = Math.max(0, i - 300); k < i; k++) {
      const o = parts[k]
      if (o.file !== p.file || o.a > p.a || o.b > p.b) continue // may overlap: math prints its limits out of order
      const s = o.score + p.n - Math.max(0, p.a - o.b) / 10
      if (s > p.score) { p.score = s; p.from = o.from }
    }
    if (p.file === first && (!best || p.score > best.score)) best = p
  })
  const text = first.text
  let { from: a, b } = best
  for (let pass = 0; pass < 2; pass++) for (const p of parts) { // read elsewhere but written close by: a footnote, a caption
    if (p.file !== first || !p.side) continue
    if (p.a < a && (a - p.b) / 10 < p.n) a = p.a
    if (p.b > b && (p.a - b) / 10 < p.n) b = p.b
  }
  if (text[a - 1] === '#') a--
  while (a < b && /\s/.test(text[a])) a++
  while (b > a && /\s/.test(text[b - 1])) b--
  return a < b ? { key: first.key, from: a, to: b } : null
}
function paperTree(P, sites) { // sites: key -> [{ at, end, key }], where a file includes others; -> key -> the file that includes it
  const up = new Map([['', null]])
  for (const key of up.keys()) for (const s of sites.get(key) || []) if (!up.has(s.key)) up.set(s.key, key)
  return up
}
function paperChain(up, key) { const out = []; for (let k = key; k != null; k = up.get(k)) out.unshift(k); return out } // from the document down to a file
function paperFiles(P, from, to) { // keys of the files whose own letters a range prints
  const own = new Set(), made = new Set()
  let body = false
  for (const i of paperUnits(P, from, to)) {
    const u = P.units[i], r = P.runs[P.runOf[i]], text = r.stream !== 1 && !(r.inside & 1 << PAPER_KIND.outline)
    if (!u.file || !/\S/.test(u.s)) continue
    if (text && !body) { body = true; own.clear(); made.clear() } // headers and the table of contents count only when nothing else is selected
    if (text === body) (u.exact ? own : made).add(u.file.key)
  }
  return own.size ? own : made
}
function paperHome(P, from, to, sites) { // the file to show for a range: the one it is written in, of several the one that includes them all; null without any
  const files = [...paperFiles(P, from, to)]
  if (files.length < 2) return files[0] ?? null
  const up = paperTree(P, sites), chains = files.filter(k => up.has(k)).map(k => paperChain(up, k)) // a template that only lends a word does not count
  if (!chains.length) return ''
  let n = 0
  while (n < chains[0].length && chains.every(c => c[n] === chains[0][n])) n++
  return chains[0][n - 1]
}
function paperShare(P, from, to, key, sites) { // the passage a range stands for in one file, with the #include lines that bring in the rest of it
  const up = paperTree(P, sites)
  let at = paperOrigin(P, from, to, key)
  for (const f of paperFiles(P, from, to)) {
    const c = f !== key && up.has(f) ? paperChain(up, f) : [], k = c.indexOf(key), site = k >= 0 && sites.get(key).find(s => s.key === c[k + 1])
    if (site) at = { key, from: Math.min(at?.from ?? site.at, site.at), to: Math.max(at?.to ?? site.end, site.end) }
  }
  return at
}
function paperAnchor(P, from, to, key) { // key: only this file counts
  // like paperOrigin, but generated text (a bullet, "Table 1") falls back to the nearest text beside it
  const hit = paperOrigin(P, from, to, key)
  if (hit) return hit
  const home = P.runs[P.runOf[from]], line = home.line
  const ok = i => { const r = P.runs[P.runOf[i]]; return P.units[i].file && (key == null || P.units[i].file.key === key) && P.units[i].exact && r.stream === home.stream && /\S/.test(P.units[i].s) }
  let near = -1
  for (const same of [true, false]) {
    for (let d = 0; d < 4000 && near < 0; d++) for (const i of [to + d, from - 1 - d]) {
      if (near < 0 && i >= 0 && i < P.n && ok(i) && (!same || P.runs[P.runOf[i]].line === line)) near = i
    }
    if (near >= 0) break
  }
  if (near < 0) return null
  const r = P.runs[P.runOf[near]]
  return paperOrigin(P, r.at, r.end, key)
}
function paperPlaces(P, key, from, to) { // every printed copy of a source passage: [[from, to), …] in reading order
  P.index ||= new Map()
  let list = P.index.get(key)
  if (!list) {
    list = []
    for (let i = 0; i < P.n; i++) if (P.units[i].file?.key === key) list.push(i)
    list = Uint32Array.from(list).sort((p, q) => P.units[p].a - P.units[q].a || p - q)
    P.index.set(key, list)
  }
  let lo = 0, hi = list.length
  while (lo < hi) { const mid = lo + hi >> 1; if (P.units[list[mid]].a < from) lo = mid + 1; else hi = mid }
  const found = [], node = []
  for (; lo < list.length && P.units[list[lo]].a < to; lo++) {
    const u = P.units[list[lo]]
    if (u.b <= to) (u.exact ? found : node).push(list[lo])
  }
  const hits = Uint32Array.from([...found, ...node]).sort(), out = []
  let prev = -1
  for (const i of hits) {
    const u = P.units[i], last = out.at(-1), v = prev >= 0 ? P.units[prev] : null
    if (last && !u.exact && u.a <= v.a && u.b >= v.b && u.b - u.a > v.b - v.a) { last[1] = i + 1; last[2].push(i); continue } // a hyphen the layout added inside this text
    if (last && u.a >= v.a && (u.a > v.a || i === prev + 1 || !u.exact)) { last[1] = i + 1; last[2].push(i) }
    else out.push([i, i + 1, [i]])
    prev = i
  }
  return out.map(([a, b, hits]) => ({ from: a, to: b, hits }))
}
function paperCopy(P, places, occurrence, quote) { // the printed copies a comment belongs to
  if (places.length < 2) return places
  const flat = s => s.replace(/\s+/g, ' ').trim(), want = occurrence && quote ? flat(quote) : ''
  if (want) { // copies can be added or removed before it: the one that still prints the quoted words, nearest to the old number
    const texts = places.map(o => flat(paperText(P, o.from, o.to))), near = same => texts.reduce((best, s, i) => same(s) && (best < 0 || Math.abs(i + 1 - occurrence) < Math.abs(best + 1 - occurrence)) ? i : best, -1)
    const exact = near(s => s === want), i = exact >= 0 ? exact : near(s => s && (s.includes(want) || want.includes(s)))
    if (i >= 0) return [places[i]]
  }
  if (occurrence) return places[occurrence - 1] ? [places[occurrence - 1]] : [places[0]]
  const body = places.filter(o => !(P.runs[P.runOf[o.from]].inside & 1 << PAPER_KIND.outline))
  return body.length ? body : places
}
function paperMove(old, next, from, to) { // keep a selection over a new render: untouched text before and after the edit stays where it is
  const A = old.units, B = next.units, max = Math.min(old.n, next.n)
  let a = 0, b = 0
  while (a < max && A[a].s === B[a].s) a++
  while (b < max - a && A[old.n - 1 - b].s === B[next.n - 1 - b].s) b++
  const d = next.n - old.n, map = p => p <= a ? p : p >= old.n - b ? p + d : -1
  const f = map(from), t = map(to)
  return f >= 0 && t > f ? [f, t] : null
}
