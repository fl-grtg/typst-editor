// --- Slides, notes and clock of a talk: pure logic, no page needed (tests/js/present.test.cjs) ---
// Notes come from the document. Touying, Polylux and Presentate write their slide markers and speaker notes as
// #metadata((t: .., v: ..)) <pdfpc>; without a package it is #metadata[Your note] <note>.
const DECK_FILE = '/__presenter__.typ'
const DECK_NOTES = /<note>|pdfpc|@preview\// // nothing of this in the sources: no notes, no extra compile
// Includes the document and lists the marks with the page they landed on. The pages are already laid out for the
// preview, so the compiler answers most of this from its cache.
const deckSource = main => '#include ' + JSON.stringify(main) + `
#context {
  let (nl, quote) = (10, 34).map(str.from-unicode)
  let plain(c) = {
    if type(c) == str { return c }
    if type(c) != content { return repr(c) }
    let f = c.func()
    if f == list.item { nl + "-" + sym.space + plain(c.body) }
    else if f == enum.item { nl + "+" + sym.space + plain(c.body) }
    else if f == terms.item { nl + plain(c.term) + ": " + plain(c.description) }
    else if f in (table.cell, grid.cell) { plain(c.body) + " | " }
    else if f == math.attach { plain(c.base) + (("tr", ""), ("t", "^"), ("b", "_")).map(((k, s)) => if c.at(k, default: none) != none { s + plain(c.at(k)) }).join() }
    else if f == math.primes { "'" * c.count }
    else if f == math.root { (if c.at("index", default: none) != none { plain(c.index) }) + "√(" + plain(c.radicand) + ")" }
    else if f == math.binom { "(" + plain(c.upper) + " over " + c.lower.map(plain).join(", ") + ")" }
    else if f == math.frac { plain(c.num) + "/" + plain(c.denom) }
    else if f in (ref, cite) { "@" + str(c.at("target", default: c.at("key", default: ""))) }
    else if f == smartquote { if c.at("double", default: true) { quote } else { "'" } }
    else if f == parbreak { nl + nl }
    else if f == linebreak { nl }
    else if c.has("text") { plain(c.text) }
    else if c.has("children") { c.children.map(plain).join() }
    else if c.has("body") { plain(c.body) }
    else if c.has("base") { plain(c.base) }
    else if c.has("child") { plain(c.child) }
    else if f in (h, v, [ ].func(), metadata, colbreak) or repr(f) in ("align-point", "counter-update", "state-update") { " " }
    else { "[" + repr(f) + "]" }
  }
  let marks = query(selector(<pdfpc>).or(<note>)).filter(m => m.func() == metadata)
  [#metadata(marks.map(m => {
    let mark = type(m.value) == dictionary and "t" in m.value
    let v = if mark { m.value.at("v", default: none) } else { m.value }
    (p: m.location().page(), t: if mark { m.value.t } else { "Note" }, v: if type(v) == content { plain(v) } else { v })
  })) <typst-editor-deck>]
}
`
async function deckMarks(T, file, source) { // the preview worker gets a copy of this source: use no outer names
  await T.addSource(file, source)
  const world = (await T.getCompiler()).compiler.snapshot(undefined, file, undefined)
  try {
    world.compile(0, 3) // 0 = pages only, no PDF
    return JSON.parse(world.query(0, '<typst-editor-deck>', 'value'))[0] || []
  } finally { world.free() }
}
function deckRead(marks, pages) { // marks in document order -> { slides: [{ first, last, notes }], of: page -> slide, notes: page -> text }
  const info = Array.from({ length: pages }, () => ({ label: null, step: 0, notes: [] }))
  for (const { p, t: kind, v } of marks || []) {
    const at = info[p - 1]
    if (!at) continue
    if (kind === 'LogicalSlide') at.label = v
    else if (kind === 'Overlay') at.step = +v || 0
    else if (kind === 'Note') {
      const text = String(v ?? '').replace(/\n{3,}/g, '\n\n').trim()
      if (text && !at.notes.includes(text)) at.notes.push(text)
    }
  }
  const slides = [], of = []
  info.forEach((at, k) => {
    const before = info[k - 1]
    if (before && at.step > 0 && at.label !== null && before.label === at.label) slides.at(-1).last = k // the next step of the same slide
    else slides.push({ first: k, last: k, notes: [] })
    const slide = slides.at(-1)
    of.push(slides.length - 1)
    for (const text of at.notes) if (!slide.notes.includes(text)) slide.notes.push(text)
  })
  // a step without a note of its own shows the ones of its slide
  return { slides, of, notes: info.map((at, k) => (at.notes.length ? at.notes : slides[of[k]].notes).join('\n\n')) }
}

const talkClock = running => ({ ms: 0, since: running || 0 }) // since: when it last started, 0 = paused
const clockAt = (c, now) => c.ms + (c.since ? Math.max(0, now - c.since) : 0)
const clockToggle = (c, now) => c.since ? { ms: clockAt(c, now), since: 0 } : { ms: c.ms, since: now }
const clockReset = (c, now) => ({ ms: 0, since: c.since ? now : 0 })
function clockText(ms) {
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), two = n => String(n).padStart(2, '0')
  return (h ? h + ':' + two(Math.floor(s / 60) % 60) : String(Math.floor(s / 60))) + ':' + two(s % 60)
}
const clockDay = date => date.toLocaleTimeString(window.I18N_LANG || 'en', { hour: '2-digit', minute: '2-digit', hour12: false })
