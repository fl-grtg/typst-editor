const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const read = name => fs.readFileSync('web/js/' + name, 'utf8')
const preview = read('50-preview.js')
const syncSource = read('89-sync-source.js')
const syncMap = read('89-sync-map.js')
const settings = read('90-settings.js')
const cut = (src, a, b) => {
  const i = src.indexOf(a), j = src.indexOf(b, i)
  assert.ok(i >= 0 && j > i, 'missing slice ' + a)
  return src.slice(i, j)
}

function makeDoc(lines, heights) {
  const text = lines.join('\n')
  const meta = []
  let pos = 0, top = 0
  lines.forEach((s, i) => {
    const h = heights[i] || 22
    meta.push({ number: i + 1, from: pos, to: pos + s.length, length: s.length, text: s, top, height: h })
    pos += s.length + 1
    top += h
  })
  return {
    text,
    totalH: top,
    doc: {
      length: text.length,
      lines: lines.length,
      line: n => meta[n - 1],
      lineAt: p => meta.find(m => p <= m.to) || meta[meta.length - 1],
    },
    lineBlockAt: p => {
      const m = meta.find(b => p <= b.to) || meta[meta.length - 1]
      return { from: m.from, to: m.to, length: m.length, top: m.top, height: m.height }
    },
  }
}

function scrollCtx({ lines, heights, pages, imgs = [], maths = [], pageH = 800, gap = 16, edH = 500, pvH = 500, textDone }) {
  const d = makeDoc(lines, heights)
  const sc = { scrollTop: 0, scrollHeight: d.totalH, clientHeight: edH }
  const pv = {
    scrollTop: 0,
    scrollHeight: pages.length * (pageH + gap) + 32,
    clientHeight: pvH,
    getBoundingClientRect: () => ({ top: 0, height: pvH }),
  }
  const pvSlots = pages.map((_, pi) => ({
    isConnected: true,
    dataset: { w: '600', r: String(pageH / 600) },
    getBoundingClientRect: () => ({ top: 16 + pi * (pageH + gap) - pv.scrollTop, height: pageH }),
  }))
  const pvTexts = pages
  const pvTextDone = textDone || pages.map(() => true)
  const cm = { state: { doc: d.doc }, scrollDOM: sc, lineBlockAt: d.lineBlockAt }
  const ctx = vm.createContext({
    window: {}, Math, Date, Map, Set, Int32Array, Array, Object, Number, String,
    docFolder: '', tabName: k => String(k) || 'main.typ', activeFile: '',
    pvMetaGen: 1, pvBibSig: 'sig', pvSlots, pvTexts, pvTextDone, pvLinks: pages.map(() => []),
    pvImgs: imgs.length ? [imgs] : [],
    pvSrcList: () => [{ key: '', text: d.text }],
    pvMathMatch: () => maths,
    pvImgMatch: () => imgs,
    pvClickCol: () => 0,
    syncEdTab: () => false,
    $: id => id === 'preview' ? pv : null,
    cm, sc, pv,
  })
  vm.runInContext([
    cut(preview, 'function srcMask', 'function srcHeadings'),
    cut(syncSource, 'const SRC_MATH', 'function srcObjs'),
    cut(syncSource, 'const SRC_CJK', 'function pvCaretIndex'),
    cut(syncSource, 'function syncText', 'function syncWords'),
    cut(syncSource, 'function srcAfter', 'function pvViewWords'),
    cut(syncSource, 'function pvMathNorm', 'function pvSrcMath'),
    syncMap,
  ].join('\n'), ctx)
  return { ctx, sc, pv, d }
}

const item = (s, x0, y, w = 300, h = 14) => ({ s, x0, w, y, h, vw: 600, vh: 800, rot: false, fam: '' })

test('scrolling during pre-draw cannot pin old anchors across a same-size PDF swap', () => {
  const lines = Array.from({ length: 20 }, (_, i) => `Row${i} words`)
  const page = lines.map((s, i) => item(s, 60, 60 + i * 28))
  const { ctx, sc, pv } = scrollCtx({ lines, heights: lines.map(() => 28), pages: [page], edH: 200, pvH: 200 })
  sc.scrollTop = 180
  ctx.pvMetaGen++ // new render claimed, old PDF still visible
  const before = ctx.smScrollPv()
  ctx.pvTexts = [page.map(it => ({ ...it, y: it.y + 100 }))]
  pv.scrollTop = before + 100
  assert.equal(ctx.smScrollEd(0, null), sc.scrollTop)
  assert.equal(ctx.smScrollPv(), before + 100)
  ctx.pvTexts[0] = page // background indexing replaces one page in place
  assert.equal(ctx.smScrollPv(), before)
})

test('a preview click follows the destination tab and column even in the top edge ramp', async () => {
  const { ctx, pv } = scrollCtx({ lines: ['Chapter'], heights: [28], pages: [[item('Chapter', 60, 100)]], pvH: 400 })
  const cv = { getBoundingClientRect: () => ({ top: 0, left: 0, width: 600, height: 800 }) }
  Object.assign(ctx, {
    openN: 1, docId: 'd', tplName: '', syncOn: true, pvCanvasList: () => [cv],
    smoothStop() {}, jumpPos() {}, pvHasCommentDraft: () => false,
    pvSrcList: () => ['', 'chapter.typ'].map(key => ({ key, text: 'Chapter' })), getT: () => 'Chapter',
    async switchTab(key) {
      ctx.activeFile = key; ctx.syncEdOff = 0; ctx.syncEdX = -1
      pv.scrollTop += key ? 28 : -28
      pv.clientHeight += key ? -28 : 28
      return true
    },
    smClick: () => ctx.smGo({ key: ctx.activeFile ? '' : 'chapter.typ', at: 0 }),
  })
  vm.runInContext(cut(settings, 'function syncEdTab', 'function queueSyncEd') +
    cut(settings, 'const pvClickReady', 'window.__pvClickReady') +
    cut(settings, 'async function pvClickSync', "$('syncBtn').onclick"), ctx)
  pv.scrollTop = 50
  for (const key of ['chapter.typ', '']) {
    await ctx.pvClickSync({ target: { closest: () => cv }, clientX: 450, clientY: 170 - pv.scrollTop })
    assert.equal(ctx.activeFile, key)
    assert.equal(ctx.syncEdX, 0.75)
    assert.equal(ctx.smReadingY(pv, pv.scrollTop, ctx.syncEdTab()) + ctx.syncEdOff, 170)
  }
})

test('wrapped paragraph scrolls smoothly without freezing or teleporting at line boundaries', () => {
  const para = Array.from({ length: 10 }, (_, i) => `Sentence${i} alpha${i} beta${i} gamma${i} delta${i}.`).join(' ')
  const lines = ['Intro heading line', para, 'After paragraph line', ...Array.from({ length: 30 }, (_, i) => `Tail line ${i} content`)]
  const heights = [24, 240, 24, ...Array(30).fill(24)] // 10-line wrapped paragraph in editor
  const page0 = [
    item('Intro heading line', 60, 80),
    ...Array.from({ length: 10 }, (_, i) => item(`Sentence${i} alpha${i} beta${i} gamma${i} delta${i}.`, 60, 140 + i * 24)),
    item('After paragraph line', 60, 420),
    ...Array.from({ length: 12 }, (_, i) => item(`Tail line ${i} content`, 60, 460 + i * 24)),
  ]
  const page1 = Array.from({ length: 18 }, (_, i) => item(`Tail line ${i + 12} content`, 60, 80 + i * 24))
  const { ctx, sc } = scrollCtx({ lines, heights, pages: [page0, page1], edH: 300, pvH: 300 })

  const ys = []
  for (let s = 0; s <= sc.scrollHeight - sc.clientHeight; s += 15) {
    sc.scrollTop = s
    ys.push(ctx.smScrollPv())
  }
  for (let i = 1; i < ys.length; i++) {
    assert.ok(ys[i] >= ys[i - 1] - 0.01, `non-monotonic at step ${i}: ${ys[i - 1]} -> ${ys[i]}`)
    if (i >= 2 && i <= 18) assert.ok(ys[i] - ys[i - 1] < 60, `jump inside wrapped paragraph at step ${i}: ${ys[i - 1]} -> ${ys[i]}`)
  }
  // Inside the first half of the wrapped paragraph (scrollTop 30..135), preview must keep moving, not freeze!
  sc.scrollTop = 30; const yStart = ctx.smScrollPv()
  sc.scrollTop = 120; const yMid = ctx.smScrollPv()
  assert.ok(yMid > yStart + 30, `preview froze inside first half of wrapped paragraph: ${yStart} -> ${yMid}`)
})

test('editor -> preview and preview -> editor are exact inverses across interior and edge ramps', () => {
  const lines = Array.from({ length: 60 }, (_, i) => `UniqueRow${i} with words on line ${i}`)
  const heights = Array(60).fill(28)
  const pages = [0, 1, 2].map(p =>
    Array.from({ length: 20 }, (_, i) => item(`UniqueRow${p * 20 + i} with words on line ${p * 20 + i}`, 60, 60 + i * 34))
  )
  const { ctx, sc, pv } = scrollCtx({ lines, heights, pages, edH: 400, pvH: 400 })
  const edMax = sc.scrollHeight - sc.clientHeight, pvMax = pv.scrollHeight - pv.clientHeight

  sc.scrollTop = 0; assert.equal(ctx.smScrollPv(), 0)
  sc.scrollTop = edMax; assert.equal(ctx.smScrollPv(), pvMax)

  for (let es = 0; es <= edMax; es += 40) {
    sc.scrollTop = es
    const ps = ctx.smScrollPv()
    pv.scrollTop = ps
    const back = ctx.smScrollEd(0, null)
    assert.ok(Math.abs(back - es) < 1, `asymmetry at es=${es}: ps=${ps} -> back=${back}`)
  }
})

test('a short last page approaches bottom gradually and reverses on the same path', () => {
  const lines = Array.from({ length: 60 }, (_, i) => `Row${i} text`)
  const pages = [0, 1, 2].map(p => lines.slice(p * 20, p * 20 + 20).map((s, i) =>
    item(s, 60, 60 + i * (p === 2 ? 10 : 32))))
  const { ctx, sc, pv } = scrollCtx({ lines, heights: lines.map(() => 24), pages })
  let prev = 0
  for (let left = 150; left >= 0; left -= 5) {
    sc.scrollTop = sc.scrollHeight - sc.clientHeight - left
    pv.scrollTop = ctx.smScrollPv()
    if (prev) assert.ok(pv.scrollTop >= prev && pv.scrollTop - prev < 25)
    assert.ok(Math.abs(ctx.smScrollEd(0, null) - sc.scrollTop) < 1)
    prev = pv.scrollTop
  }
  assert.equal(prev, pv.scrollHeight - pv.clientHeight)
})

test('out-of-order floated caption never causes a backwards scroll jump', () => {
  const lines = Array.from({ length: 40 }, (_, i) =>
    i === 15 ? 'Floated figure caption words' : `Body paragraph number ${i} text`
  )
  const heights = Array(40).fill(26)
  const page0 = Array.from({ length: 15 }, (_, i) => item(`Body paragraph number ${i} text`, 60, 80 + i * 40))
  const page1 = [
    item('Floated figure caption words', 60, 40), // floated to top of page 2 while its source sits after line 14
    ...Array.from({ length: 15 }, (_, i) => item(`Body paragraph number ${i + 16} text`, 60, 140 + i * 40)),
  ]
  const page2 = Array.from({ length: 9 }, (_, i) => item(`Body paragraph number ${i + 31} text`, 60, 80 + i * 40))
  // Put a float that actually floats ABOVE its predecessor on the SAME page
  page1.push(item('Late float caption', 60, 60))
  lines.splice(25, 0, 'Late float caption')
  heights.splice(25, 0, 26)
  const { ctx, sc } = scrollCtx({ lines, heights, pages: [page0, page1, page2], edH: 300, pvH: 300 })

  let prev = -1
  for (let es = 0; es <= sc.scrollHeight - sc.clientHeight; es += 20) {
    sc.scrollTop = es
    const ps = ctx.smScrollPv()
    assert.ok(ps >= prev - 0.01, `backwards jump at es=${es}: ${prev} -> ${ps}`)
    prev = ps
  }
})

test('two-column page never ping-pongs without a clicked column and follows column 2 when clicked', () => {
  const col1 = Array.from({ length: 20 }, (_, i) => `LeftCol${i} alpha text`)
  const col2 = Array.from({ length: 20 }, (_, i) => `RightCol${i} beta text`)
  const tail = Array.from({ length: 20 }, (_, i) => `NextPage${i} gamma text`)
  const lines = [...col1, ...col2, ...tail]
  const heights = Array(60).fill(28)
  const page0 = [
    ...col1.map((s, i) => item(s, 50, 80 + i * 32, 220)),
    ...col2.map((s, i) => item(s, 330, 80 + i * 32, 220)),
  ]
  const page1 = tail.map((s, i) => item(s, 50, 80 + i * 32, 480))
  const { ctx, pv } = scrollCtx({ lines, heights, pages: [page0, page1], edH: 300, pvH: 300 })

  // Without clicked column: monotonic down page 0 (no jumping back and forth between col 1 and col 2)
  let prev = -1
  for (let ps = 0; ps <= 600; ps += 25) {
    pv.scrollTop = ps
    const es = ctx.smScrollEd(0, null)
    assert.ok(es >= prev - 0.01, `2-col ping-pong at ps=${ps}: ${prev} -> ${es}`)
    prev = es
  }

  // With clicked right column (share = 0.75): lands in col 2's source range (lines 21..40 -> top ~560..1120)
  pv.scrollTop = 250
  const esLeft = ctx.smScrollEd(0, 0.25)
  const esRight = ctx.smScrollEd(0, 0.75)
  assert.ok(esRight > esLeft + 300, `clicked right column should map much lower in editor: left=${esLeft}, right=${esRight}`)
})

test('single-column page ignores right-edge click share so short lines stay anchored', () => {
  const lines = Array.from({ length: 40 }, (_, i) => `Short${i} word`)
  const heights = Array(40).fill(28)
  const pages = [0, 1].map(p =>
    Array.from({ length: 20 }, (_, i) => item(`Short${p * 20 + i} word`, 60, 60 + i * 34, 110))
  )
  const { ctx, pv } = scrollCtx({ lines, heights, pages, edH: 300, pvH: 300 })
  pv.scrollTop = 400
  assert.equal(ctx.smScrollEd(0, 0.85), ctx.smScrollEd(0, null))
})

test('active click offset keeps exact clicked anchors when scrolling up', () => {
  const lines = Array.from({ length: 40 }, (_, i) => `Row${i} text on page`)
  const heights = Array(40).fill(28)
  const pages = [0, 1].map(p =>
    Array.from({ length: 20 }, (_, i) => item(`Row${p * 20 + i} text on page`, 60, 60 + i * 34))
  )
  const { ctx, pv } = scrollCtx({ lines, heights, pages, edH: 400, pvH: 400 })
  pv.scrollTop = 750
  const atClick = ctx.smScrollEd(-220, null)
  pv.scrollTop = 650 // reader scrolls UP 100px
  const afterUp = ctx.smScrollEd(-220, null)
  assert.ok(afterUp < atClick, `scrolling up must move editor up: ${atClick} -> ${afterUp}`)
  assert.ok(atClick - afterUp < 160, `one wheel tick moved too far: ${atClick} -> ${afterUp}`)
})

test('asymmetric doc (dense page 1 + many trailing pagebreaks) keeps page 1 anchored on page 1', () => {
  // 80 lines of code/text all on page 1, followed by 10 short headings spanning pages 2..5
  const lines = [
    ...Array.from({ length: 80 }, (_, i) => `PageOneLine${i} body content`),
    ...Array.from({ length: 10 }, (_, i) => `TrailingSection${i} title`),
  ]
  const heights = Array(90).fill(24)
  const page0 = Array.from({ length: 20 }, (_, i) => item(`PageOneLine${i * 4} body content`, 60, 60 + i * 32))
  const tailPages = [0, 1, 2, 3].map(p => [item(`TrailingSection${p * 2} title`, 60, 80), item(`TrailingSection${p * 2 + 1} title`, 60, 140)])
  const { ctx, sc } = scrollCtx({ lines, heights, pages: [page0, ...tailPages], edH: 600, pvH: 600 })

  // Scrolling through the middle of page 1's source (edTop = 500..1100) must stay on page 1 (pvTop < 450), never race to pages 2..5!
  for (const es of [500, 700, 900, 1100]) {
    sc.scrollTop = es
    const ps = ctx.smScrollPv()
    assert.ok(ps < 450, `editor on page 1 (es=${es}) raced preview off page 1 to ps=${ps}`)
  }
  // Scrolling to the very end reaches the very end cleanly
  sc.scrollTop = sc.scrollHeight - sc.clientHeight
  assert.equal(ctx.smScrollPv(), ctx.pv.scrollHeight - ctx.pv.clientHeight)
})

test('smAlign splits large repetitive gaps using unique bigrams so every page stays anchored', () => {
  // 40 paragraphs where every single word repeats (e.g. [Z1.1]..[Z8.5] + identical prose), so 1-gram patience finds nothing
  const lines = []
  const pages = []
  for (let s = 1; s <= 8; s++) {
    const pItems = []
    for (let k = 1; k <= 5; k++) {
      const sentence = `[Z${s}.${k}] Repeated prose sentence with shared words across every paragraph in this long document.`
      lines.push(sentence)
      pItems.push(item(sentence, 60, 80 + (k - 1) * 80))
    }
    pages.push(pItems)
  }
  const { ctx } = scrollCtx({ lines, heights: Array(lines.length).fill(48), pages, edH: 400, pvH: 400 })
  const L = ctx.smLinkData(ctx.smMap())
  for (let pi = 0; pi < pages.length; pi++) {
    assert.ok(L.pages[pi].length >= 4, `page ${pi + 1} lost flow anchors: only ${L.pages[pi].length}`)
  }
})

test('a height correction after a reader scroll is not a second reader scroll', () => {
  const events = {}, linked = []
  const sc = { scrollTop: 100, scrollHeight: 2000, addEventListener: (ev, fn) => { events[ev] = fn } }
  const c = vm.createContext({
    cm: { scrollDOM: sc }, followAll: true, syncSkip: false, cmSelT: 0,
    leads: () => false, cancelSyncEd() {}, leadBy() {}, queueLinkPv: () => linked.push(sc.scrollTop),
  })
  vm.runInContext(cut(preview, 'const scrollAnims = new WeakMap()', 'function pvScrollStop')
    + cut(settings, 'try { // the editor view:', 'let syncEdT ='), c)
  events.scroll()
  sc.scrollTop += 48
  sc.scrollHeight += 48
  events.scroll()
  sc.scrollTop += 80
  events.scroll()
  assert.deepEqual(linked, [100, 228])
})

test('fit zoom skips unchanged labels and only rounds width down on phones', () => {
  const writes = []
  const pv = { clientWidth: 632, clientHeight: 892 }, column = { clientHeight: 892 }
  const label = { get textContent() { return writes.at(-1) }, set textContent(s) { writes.push(s) } }
  const c = vm.createContext({
    $: id => id === 'preview' ? pv : id === 'rightCol' ? column : label, document: { querySelectorAll: () => [] },
    sizeCanvas() {}, paintSteps() {}, saveSet() {}, pvModePaint() {},
    pvPageSize: { width: 600, height: 800 }, pvZoomMode: 'page', pvZoom: 80, PV_MIN: 10, PV_MAX: 400,
  })
  vm.runInContext(cut(preview, 'function pvModeApply', 'function pvQueueRescale')
    + cut(settings, 'function applyPv()', 'function paintSteps'), c)
  c.pvModeApply()
  pv.clientHeight -= 28 // the chapter bar appears, not a change of paper size
  c.pvModeApply()
  c.applyPv()
  pv.clientWidth = 332
  c.pvModeApply()
  assert.deepEqual(writes, ['100%', '50%'])

  c.pvZoomMode = 'width'
  pv.clientWidth = 336 // 304px for a 600px page: 50.67%
  c.mobileLayout = { matches: false }
  c.pvModeApply()
  assert.equal(c.pvZoom, 51)
  c.mobileLayout.matches = true
  c.pvModeApply()
  assert.equal(c.pvZoom, 50)
})

test('a corrected target already in reach cancels the provisional preview jump', () => {
  const pv = { scrollTop: 0, scrollHeight: 3000, clientHeight: 600 }
  let frame
  const c = vm.createContext({
    SYNC_PX: 8, performance: { now: () => 0 }, $: () => pv,
    requestAnimationFrame: fn => (frame = fn), cancelAnimationFrame: () => { frame = null },
  })
  vm.runInContext(cut(preview, 'const scrollAnims = new WeakMap()', 'function pvScrollStop')
    + cut(syncSource, 'function pvFollowTarget', 'function pvCaptionCut'), c)
  c.pvFollowTarget(pv, 2000, true)
  frame(16)
  const reached = pv.scrollTop
  assert.ok(reached > 0 && reached <= c.SYNC_PX)
  c.pvFollowTarget(pv, 0, true)
  if (frame) frame(400)
  assert.equal(pv.scrollTop, reached)
})

test('smoothWrote accepts CodeMirror height-map growth and rejects manual scroll', () => {
  const rafs = []
  let now = 0
  const sc = { id: '', scrollTop: 100, scrollHeight: 2000, clientHeight: 500 }
  const c = vm.createContext({
    WeakMap, Math, Number,
    performance: { now: () => now },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: fn => { rafs.push(fn); return rafs.length },
    cancelAnimationFrame: () => {},
    $: () => null,
    cm: { scrollDOM: sc },
  })
  vm.runInContext(cut(preview, 'const scrollAnims = new WeakMap()', 'function pvScrollStop'), c)

  c.pvSelfWrite(sc)
  // CM measures wrapped lines above (+60) and below (+140): total scrollHeight +200, scrollTop +60
  sc.scrollTop = 160
  sc.scrollHeight = 2200
  assert.equal(c.smoothWrote(sc), true)

  // Manual scroll with unchanged scrollHeight: must be rejected as user scroll
  sc.scrollTop = 220
  assert.equal(c.smoothWrote(sc), false)

  // Live resolver in smoothFollow chases a growing scrollHeight all the way to the real bottom
  sc.scrollTop = 0; sc.scrollHeight = 1500
  c.smoothFollow(sc, () => sc.scrollHeight - sc.clientHeight, 42)
  for (let f = 0; f < 40 && rafs.length; f++) {
    now += 16
    const fn = rafs.shift()
    // Simulate CM measuring wrapped lines as we scroll down
    if (sc.scrollTop > 300 && sc.scrollHeight < 3000) sc.scrollHeight = Math.min(3000, sc.scrollHeight + 500)
    if (f === 10) sc.scrollTop -= 90 // equal and opposite corrections above and below the viewport
    fn(now)
  }
  assert.equal(Math.round(sc.scrollTop), 2500, 'smoothFollow must chase live CM scrollHeight to true bottom')
  assert.equal(rafs.length, 0, 'the spring must stop requesting frames')

  sc.scrollTop = 0
  c.smoothScroll(sc, () => 600)
  sc.scrollHeight += 1000 // lines below the viewport grew; the scroll anchor did not move
  now += 16
  rafs.shift()(now)
  assert.ok(sc.scrollTop < 5, 'measuring content below the viewport must not teleport the jump')
})
