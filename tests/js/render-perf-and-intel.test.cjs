const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const previewSrc = fs.readFileSync('web/js/50-preview.js', 'utf8')
const commentsSrc = fs.readFileSync('web/js/70-comments-popovers.js', 'utf8')
const perfSrc = fs.readFileSync('web/js/features/render-perf.js', 'utf8')
const indexSrc = fs.readFileSync('web/js/features/typst-index.js', 'utf8')
const intelSrc = fs.readFileSync('web/js/features/typst-intel.js', 'utf8')
const setupSrc = fs.readFileSync('web/js/10-cm-setup.js', 'utf8')

let CMV
test.before(async () => { CMV = await import('../../vendor-cm.js') })

test('render-perf profiler tracks ring buffer, percentiles, cache/incremental rates, and burst-aware adaptive debounce', () => {
  const win = {}
  let fakeNow = 1000
  const ctx = vm.createContext({
    window: win, RENDER_MS: 50, performance: { now: () => fakeNow }, Date, Math, Number, Object, Array,
    el: () => ({}), navDialog: () => ({}), t: k => k, fmtSize: n => String(n), toast: () => {},
  })
  vm.runInContext(perfSrc, ctx)
  assert.equal(win.__pvPerf.delay(), 50)
  win.__pvPerf.record({ id: 1, totalMs: 100, workerCompileMs: 60, full: true, cacheHit: false, pages: 2, pdfBytes: 1024 })
  win.__pvPerf.record({ id: 2, totalMs: 40, workerCompileMs: 25, full: false, cacheHit: false, pages: 2, pdfBytes: 1024 })
  win.__pvPerf.record({ id: 3, totalMs: 5, workerCompileMs: 0, full: false, cacheHit: true, pages: 2, pdfBytes: 1024 })
  win.__pvPerf.patch(2, { bgTextMs: 12.5, outlineMs: 3.2 })
  const s = win.__pvPerf.summary()
  assert.equal(s.count, 3)
  assert.equal(s.p50Ms, 40)
  assert.equal(s.maxMs, 100)
  assert.ok(Math.abs(s.incrementalRate - 2 / 3) < 0.01)
  assert.ok(Math.abs(s.cacheHitRate - 1 / 3) < 0.01)
  assert.equal(s.avgByStage.bgTextMs, 12.5)
  fakeNow += 500
  assert.equal(win.__pvPerf.delay(), 50) // moderate isolated edit stays at 50ms
  // Fast doc isolated edit uses snappy 25ms debounce; burst stays at 50ms
  for (let i = 4; i <= 10; i++) win.__pvPerf.record({ id: i, totalMs: 45, workerCompileMs: 8, full: false, cacheHit: false })
  fakeNow += 500
  assert.equal(win.__pvPerf.delay(), 25)
  fakeNow += 40
  assert.equal(win.__pvPerf.delay(), 50)
  // Heavy doc: isolated edit never regresses past 50ms; rapid burst coalesces (capped at 240ms)
  for (let i = 11; i <= 18; i++) win.__pvPerf.record({ id: i, totalMs: 900, workerCompileMs: 500, full: false, cacheHit: false })
  fakeNow += 500
  assert.equal(win.__pvPerf.delay(), 50) // isolated edit stays snappy
  fakeNow += 40
  const burstDelay = win.__pvPerf.delay()
  assert.ok(burstDelay > 150 && burstDelay <= 240, `expected burst coalesce delay, got ${burstDelay}`)
  win.__pvPerf.reset()
  assert.equal(win.__pvPerf.summary().count, 0)
  fakeNow += 500
  assert.equal(win.__pvPerf.delay(), 50)
})

test('preview worker uses delta shadow updates without resetShadow/c.reset and hits compile cache on unchanged inputs', async () => {
  const start = previewSrc.indexOf('const PV_WORKER_SRC = `') + 'const PV_WORKER_SRC = `'.length
  const end = previewSrc.indexOf('\n`\nlet pvWorker', start)
  const workerBody = previewSrc.slice(start, end)
  const replies = [], maps = []
  const state = { resets: 0, shadowResets: 0, mapped: [], compiles: 0 }
  const T = {
    resetShadow: async () => { state.shadowResets++ },
    mapShadow: async name => { state.mapped.push(name) },
    addSource: async () => {},
    getCompiler: async () => ({
      reset: async () => { state.resets++ },
      compiler: { snapshot: () => ({ free() {}, get_artifact: fmt => { // 1 = pdf, 3 = letter map
        if (fmt === 1) state.compiles++
        return { result: new Uint8Array([1, 2, 3, 4]), diagnostics: [] }
      } }) },
    }),
  }
  const c = vm.createContext({
    Uint8Array, Array, Number, String, Promise, performance, Date,
    postMessage: m => (m.kind === 'map' ? maps : replies).push(m),
  })
  c.self = c
  vm.runInContext(workerBody, c)
  vm.runInContext('T = _T; M = null; loadedFontSig = "|"', Object.assign(c, { _T: T }))
  const send = data => new Promise(resolve => {
    const before = replies.length
    c.onmessage({ data })
    const poll = () => (replies.length > before ? resolve(replies[replies.length - 1]) : setTimeout(poll, 1))
    poll()
  })
  // 1. Initial full compile
  const r1 = await send({ cmd: 'work', id: 1, full: true, mainPath: '/__doc__.typ', main: '= Hi', sig: 's1', fontSig: '|', files: [{ name: 'a.typ', bytes: new Uint8Array([65]) }] })
  assert.equal(r1.fail, undefined)
  assert.equal(state.shadowResets, 1)
  assert.equal(state.resets, 1)
  assert.equal(state.compiles, 1)
  assert.ok(r1.perf && typeof r1.perf.compileMs === 'number')
  // 2. Identical compile -> worker cache hit (0 WASM compiles!)
  const r2 = await send({ cmd: 'work', id: 2, full: false, mainPath: '/__doc__.typ', main: '= Hi', sig: 's1', fontSig: '|' })
  assert.equal(r2.cacheHit, true)
  assert.equal(state.compiles, 1)
  assert.equal(r2.pdf.length, 4)
  // 3. Delta file update -> maps ONLY the changed file, NO resetShadow, NO c.reset()!
  const r3 = await send({ cmd: 'work', id: 3, full: false, mainPath: '/__doc__.typ', main: '= Hi', sig: 's2', fontSig: '|', deltaFiles: [{ name: 'b.typ', bytes: new Uint8Array([66]) }] })
  assert.equal(r3.fail, undefined)
  assert.equal(state.shadowResets, 1)
  assert.equal(state.resets, 1)
  assert.equal(state.compiles, 2)
  assert.deepEqual(state.mapped, ['/a.typ', '/b.typ'])
  assert.equal(r3.perf.deltaFiles, 1)
})

test('minimal edits and stash restores keep complete UTF-16 pairs in Yjs', async () => {
  const Y = await import('../../vendor/yjs-13.6.27-232b4982bc3f.js')
  const source = fs.readFileSync('web/js/40-editor-sync.js', 'utf8')
  const ctx = vm.createContext({ getT: () => 'A😁B' })
  vm.runInContext(source.slice(0, source.indexOf('function editorTake')), ctx)
  const yd = new Y.Doc(), yt = yd.getText()
  yt.insert(0, 'A😀B')
  const state = CMV.EditorState.create({ doc: yt.toString() })
  const changes = state.changes({ from: 2, to: 3, insert: '😁'.slice(1) })
  ctx.yPush(yd, yt, yt.toString(), changes, yt.length)
  assert.equal(yt.toString(), 'A😁B')
  ctx.setYText('A😀B', yd, yt)
  const peer = new Y.Doc()
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(yd))
  assert.equal(peer.getText().toString(), 'A😀B')
})

test('mixed page sizes reconcile estimated slots even inside an expanded pre-draw window', async () => {
  const page = { width: 500, height: 1000 }, short = { width: 800, height: 500 }
  const sizes = [page, short, page]
  const slots = sizes.map(v => ({ dataset: { w: v.width, r: v.height / v.width }, style: {} }))
  const ctx = vm.createContext({ pvSlots: slots, pvMetaGen: 1, pvStale: () => false, pvCssW: w => w, $: () => null })
  vm.runInContext(previewSrc.slice(previewSrc.indexOf('async function pvReconcileSizes'), previewSrc.indexOf('async function pvTextAll')), ctx)
  const doc = { async getPage(n) { assert.equal(n, 3); return { getViewport: () => short } } }
  await ctx.pvReconcileSizes(doc, 1, 'main', '', sizes, 1, 3)
  assert.equal(slots[2].style.width, '800px')
  assert.equal(slots[2].style.height, '500px')
})

test('zero-allocation wcFromDoc and utf8BytesDoc match exact word and UTF-8 byte counts including emoji', () => {
  const slice = commentsSrc.slice(commentsSrc.indexOf('function wcFromDoc'), commentsSrc.indexOf('let posStatsKey'))
  const ctx = vm.createContext({})
  vm.runInContext(slice, ctx)
  const sample = 'Hello   world\nÜmlaut café 🚀 naïve\t\tend'
  const doc = CMV.EditorState.create({ doc: sample }).doc
  assert.equal(ctx.wcFromDoc(doc), '7')
  assert.equal(ctx.utf8BytesDoc(doc), Buffer.byteLength(sample, 'utf8'))
  const emptyDoc = CMV.EditorState.create({ doc: '   \n\t  ' }).doc
  assert.equal(ctx.wcFromDoc(emptyDoc), '')
  assert.equal(ctx.utf8BytesDoc(emptyDoc), Buffer.byteLength('   \n\t  ', 'utf8'))
})

test('typstIndex extracts doc comments, structured params, dict keys, headings, and cross-file labels across includes', () => {
  const ctx = vm.createContext({ typstParser: CMV.typstParser, bibRef: p => p })
  vm.runInContext(indexSrc, ctx)
  const utils = {
    path: 'utils.typ',
    text: `/// Renders a callout box.
/// Supports custom accent color.
#let callout(title, fill: blue, ..rest) = rect(fill: fill)[*#title*]
#let theme = (primary: blue, accent: red, fontSize: 11pt)`,
  }
  const chap = {
    path: 'ch1.typ',
    text: `= Chapter One <sec:ch1>
See @sec:intro and #ref(<sec:ch1>).`,
  }
  const main = {
    doc_id: 'main',
    text: `#import "utils.typ": callout, theme
= Introduction <sec:intro>
#callout("Note", fill: theme.primary)
#include "ch1.typ"
Back to @sec:ch1.`,
  }
  const idx = ctx.typstIndex([main, utils, chap])
  const fnSym = idx.symbols.find(s => s.def.name === 'callout')
  assert.ok(fnSym)
  assert.match(fnSym.doc, /Renders a callout box\./)
  assert.match(fnSym.doc, /Supports custom accent color\./)
  assert.deepEqual(JSON.parse(JSON.stringify(fnSym.params.map(p => [p.name, p.named, p.spread, p.defaultVal]))), [
    ['title', false, false, ''],
    ['fill', true, false, 'blue'],
    ['rest', false, true, ''],
  ])
  const dictSym = idx.symbols.find(s => s.def.name === 'theme')
  assert.deepEqual(JSON.parse(JSON.stringify(dictSym.dictKeys)), ['primary', 'accent', 'fontSize'])
  assert.deepEqual(JSON.parse(JSON.stringify(idx.labels.map(l => l.name).sort())), ['sec:ch1', 'sec:intro'])
  assert.deepEqual(JSON.parse(JSON.stringify(idx.headings.map(h => h.title))), ['Introduction', 'Chapter One'])
  // Cross-file @sec:ch1 in main links directly to <sec:ch1> in ch1.typ
  const refToCh1 = idx.links.find(l => l.isLabel && l.file === main && l.name === 'sec:ch1')
  assert.ok(refToCh1)
  assert.equal(refToCh1.target.file, chap)
  assert.equal(refToCh1.target.name, 'sec:ch1')
})

test('document symbols cover unparsed chapters and reject stale jumps after a peer edit', () => {
  const tools = fs.readFileSync('web/js/features/project-tools.js', 'utf8')
  const text = '= Chapter\n\n' + 'Paragraph text.\n\n'.repeat(11000) + '= Appendix'
  const cm = { state: CMV.EditorState.create({ doc: text }) }
  let items, message
  const ctx = vm.createContext({
    cm, docId: 'main', docTitle: 'Main', activeFile: '', tplName: '', docFolder: '',
    typstParser: CMV.typstParser, CMV: { syntaxTree: () => CMV.typstParser.parse('= Chapter') },
    getT: () => text, navIcons: {}, t: key => key, toast: msg => { message = msg },
    navPick: (_, rows) => { items = rows },
  })
  vm.runInContext(indexSrc + '\n' + tools.slice(tools.indexOf('function goToDocumentSymbol'), tools.indexOf('async function projectTools')), ctx)
  ctx.goToDocumentSymbol()
  const appendix = items.find(row => row.label === '= Appendix')
  assert.ok(appendix)
  cm.state = cm.state.update({ changes: { from: 11, to: 111 } }).state
  appendix.run()
  assert.equal(message, 'nav.stale')
})

test('label rename covers method arguments and selectors, not citations or unrelated chapters', () => {
  const ctx = vm.createContext({ typstParser: CMV.typstParser, bibRef: p => p })
  vm.runInContext(indexSrc, ctx)
  const main = { doc_id: 'main', text: '= Intro <intro>\n#include "part.typ"\n#cite(<intro>)' }
  const part = { path: 'part.typ', text: '#context counter(heading).at(<intro>)\n#show <intro>: it => it\n@intro' }
  const other = { path: 'other.typ', text: '@intro' }
  const scope = () => ctx.typstIndex([main, part, other]).labelScope(main, 'intro')
  const { uses, renameSafe } = scope()
  assert.equal(renameSafe, true)
  assert.equal(uses.length, 3)
  for (const hit of uses) {
    assert.equal(hit.file, part)
    assert.equal(hit.file.text.slice(hit.innerFrom, hit.innerTo), 'intro')
  }
  part.text = '#ref(label("intro"))'
  assert.equal(scope().renameSafe, false)
  part.text = '#include chapter'
  assert.equal(scope().renameSafe, false)
  part.text = 'See @intro.'
  const second = { doc_id: 'second', text: '#include "part.typ"\n#bibliography("refs.bib")' }
  assert.equal(ctx.typstIndex([main, part, second]).labelScope(main, 'intro').renameSafe, false)
  part.text = '#let body = [See @intro.]\n#body'
  second.text = '#import "part.typ": body\n#body\n#bibliography("refs.bib")'
  assert.equal(ctx.typstIndex([main, part, second]).labelScope(main, 'intro').renameSafe, false)
})

test('typst-intel provides signature help, import/show/param completions, and diagnostic quick fixes', () => {
  const files = {
    'lib.typ': '/// Greets someone\n#let greet(who, loud: false) = { let hiddenLocal = 3; who }\n#let badge(size: 11pt) = { let secret = 1; size }\n#let pi_val = 3.14',
    'ch2.typ': '= Results <sec:results>\nSome content.',
    'unrelated.typ': '= Unrelated <sec:unrelated>\nNot included.',
  }
  const ctx = vm.createContext({
    window: { __booted: true },
    CMV,
    typstParser: CMV.typstParser,
    typstBuiltinSignatures: CMV.typstBuiltinSignatures,
    typstGlobalCompletions: CMV.typstGlobalCompletions,
    Decoration: CMV.Decoration,
    T_KW: 'set show let import include context if else for while return break continue in and or not as'.split(' '),
    docId: 'd1', docFolder: '', activeFile: '', tplName: '',
    tabName: p => p || 'doc.typ',
    splitEntryPath: p => ({ dir: p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '', name: p.split('/').pop() }),
    bibRef: p => p,
    bibReadSource: p => files[p] || '',
    refTo: p => p,
    lastFiles: [{ path: 'lib.typ' }, { path: 'ch2.typ' }, { path: 'unrelated.typ' }],
    availableFonts: () => [{ family: 'Libertinus Serif', source: 'builtin' }, { family: 'Inter', source: 'server' }],
    t: (k, v) => v ? `${k}:${JSON.stringify(v)}` : k,
    parenApply: () => {},
  })
  vm.runInContext(setupSrc + '\n' + indexSrc + '\n' + intelSrc, ctx)

  const callAtEnd = doc => ctx.typstCallAt(CMV.EditorState.create({ doc, extensions: CMV.typst_lezer() }), doc.length)
  assert.equal(callAtEnd('ordinary text('), null)
  assert.equal(callAtEnd('A 12" ruler\n#text(').name, 'text')
  assert.equal(callAtEnd('#set text(\n // note\n  ').name, 'text')
  assert.equal(callAtEnd('#set text(\n // note'), null)
  assert.equal(callAtEnd('#set text(\n /* note */\n  ').name, 'text')
  assert.equal(callAtEnd('#set text(size: rgb(1,2,3), /* , */ fill: ').activeNamed, 'fill')

  // 1. Signature help inside builtin `#text(size: 12pt, fill: `
  const s1 = CMV.EditorState.create({ doc: '#text(size: 12pt, fill: ', extensions: CMV.typst_lezer() })
  const call1 = ctx.typstCallAt(s1, s1.doc.length)
  assert.equal(call1.name, 'text')
  assert.equal(call1.activeNamed, 'fill')
  assert.ok(call1.usedNamed.has('size'))
  const sig1 = ctx.typstResolveSignature(s1, s1.doc.length, 'text')
  assert.ok(sig1 && sig1.builtin && sig1.params.some(p => p.name === 'fill'))

  // 2. Signature help & named-param completion for imported user function `#greet("Ada", ` and `#badge(si`
  const s2 = CMV.EditorState.create({ doc: '#import "lib.typ": greet, badge\n#greet("Ada", ', extensions: CMV.typst_lezer() })
  const call2 = ctx.typstCallAt(s2, s2.doc.length)
  assert.equal(call2.name, 'greet')
  assert.equal(call2.positionalIndex, 1)
  const sig2 = ctx.typstResolveSignature(s2, s2.doc.length, 'greet')
  assert.equal(sig2.builtin, false)
  assert.equal(sig2.doc, 'Greets someone')
  const paramComp = ctx.typstIntelComplete({ state: s2, pos: s2.doc.length }, s2.doc.toString(), null)
  const loudOpt = paramComp && paramComp.options.find(o => o.label === 'loud')
  assert.ok(loudOpt && typeof loudOpt.apply === 'function')
  // Applying named param inserts valid Typst `loud: ` (and skips `: ` if colon already follows)
  let applied = null
  loudOpt.apply({ state: { sliceDoc: () => ')' }, dispatch: tr => { applied = tr.changes.insert } }, loudOpt, 10, 10)
  assert.equal(applied, 'loud: ')
  loudOpt.apply({ state: { sliceDoc: () => ': true)' }, dispatch: tr => { applied = tr.changes.insert } }, loudOpt, 10, 10)
  assert.equal(applied, 'loud')

  const sBadge = CMV.EditorState.create({ doc: '#import "lib.typ": badge\n#badge(si', extensions: CMV.typst_lezer() })
  const sigBadge = ctx.typstResolveSignature(sBadge, sBadge.doc.length, 'badge')
  assert.equal(sigBadge.params[0].name, 'size')
  assert.equal(sigBadge.params[0].named, true)
  assert.equal(sigBadge.params[0].typeStr, '11pt')

  // 3. `#import "lib.typ": ` member completions expose ONLY top-level exports, never hiddenLocal/secret
  const s3 = CMV.EditorState.create({ doc: '#import "lib.typ": ', extensions: CMV.typst_lezer() })
  const impComp = ctx.typstIntelComplete({ state: s3, pos: s3.doc.length }, s3.doc.toString(), null)
  assert.ok(impComp && impComp.options.some(o => o.label === 'greet') && impComp.options.some(o => o.label === 'pi_val'))
  assert.ok(!impComp.options.some(o => o.label === 'hiddenLocal' || o.label === 'secret'))

  // 4. `#show hea` selector completions do not duplicate plain builtin `heading`
  const s4 = CMV.EditorState.create({ doc: '#show hea', extensions: CMV.typst_lezer() })
  const shComp = ctx.typstIntelComplete({ state: s4, pos: s4.doc.length }, s4.doc.toString(), null)
  assert.ok(shComp && shComp.options.some(o => o.label === 'heading.where(level: 1)'))
  assert.ok(!shComp.options.some(o => o.label === 'heading'))

  // 5. Cross-file `@sec:` label completion is strictly scoped to reachable `#include` documents
  const s5 = CMV.EditorState.create({ doc: '#include "ch2.typ"\nSee @sec:', extensions: CMV.typst_lezer() })
  const lblComp = ctx.typstIntelComplete({ state: s5, pos: s5.doc.length }, s5.doc.toString(), null)
  assert.ok(lblComp && lblComp.options.some(o => o.label === 'sec:results' && o.detail.includes('ch2.typ')))
  assert.ok(!lblComp.options.some(o => o.label === 'sec:unrelated'))

  // 6. Quick fixes: auto-import exported variable (never hiddenLocal), compiler hint, closest reachable label, closest font
  const doc6 = CMV.EditorState.create({ doc: '#include "ch2.typ"\n= Intro <sec:intro>\n#greet("x")\n@sec:intr\n#set text(font: "Intre")' }).doc
  const importFixes = ctx.typstQuickFixes(doc6, { message: 'unknown variable: greet', hints: [] }, 40, 45)
  assert.ok(importFixes.some(f => f.name.includes('fixImport') && f.name.includes('lib.typ')))
  const hiddenFixes = ctx.typstQuickFixes(doc6, { message: 'unknown variable: hiddenLocal', hints: [] }, 40, 51)
  assert.ok(!hiddenFixes.some(f => f.name.includes('fixImport')))
  const hintFixes = ctx.typstQuickFixes(doc6, { message: 'unknown variable: txt', hints: ['did you mean `text`?'] }, 40, 43)
  assert.ok(hintFixes.some(f => f.name.includes('text')))
  const view = {
    state: CMV.EditorState.create({ doc: 'line\n#txet' }), focus() {},
    dispatch(tr) { this.state = this.state.update(tr).state },
  }
  const [fix] = ctx.typstQuickFixes(CMV.EditorState.create({ doc: '#txet' }).doc, { hints: ['did you mean `text`?'] }, 1, 5)
  fix.apply(view, 6, 10)
  assert.equal(view.state.sliceDoc(), 'line\n#text')
  view.dispatch({ changes: { from: 6, to: 10, insert: 'math' } })
  fix.apply(view, 6, 10)
  assert.equal(view.state.sliceDoc(), 'line\n#math')
  const lblFixes = ctx.typstQuickFixes(doc6, { message: 'label `<sec:intr>` does not exist', hints: [] }, 51, 60)
  assert.ok(lblFixes.some(f => f.name.includes('@sec:intro')))
  const unrelatedLblFixes = ctx.typstQuickFixes(doc6, { message: 'label `<sec:unrelate>` does not exist', hints: [] }, 51, 64)
  assert.ok(!unrelatedLblFixes.some(f => f.name.includes('sec:unrelated')))
  const fontFixes = ctx.typstQuickFixes(doc6, { message: 'unknown font family: Intre', hints: [] }, 77, 84)
  assert.ok(fontFixes.some(f => f.name.includes('Inter')))
})

test('incremental Parbreak-chunked typst_lezer parser matches full AST across normal and adversarial edits', () => {
  const compSrc = fs.readFileSync('web/js/20-completions.js', 'utf8')
  const start = compSrc.indexOf('function installIncrementalTypstParser(')
  const end = compSrc.indexOf('installIncrementalTypstParser(typstSupport.language.parser)')
  assert.ok(start > 0 && end > start)
  const ctx = vm.createContext({ WeakMap, RangeError, Math, Array, RegExp })
  vm.runInContext(compSrc.slice(start, end), ctx)

  const sup = CMV.typst_lezer()
  ctx.installIncrementalTypstParser(sup.language.parser)
  const refSup = CMV.typst_lezer()
  const refParser = refSup.language.parser

  const makePage = k => `= Section ${k} <sec:p${k}>\nBenchmark prose line ${k}.\n#lorem(230)\n\n$ E_${k} = m c^2 + sum_(i=1)^${k} (x_i^2 + alpha_i) / (1 + i^2) $\n`
  const doc0 = '#set heading(numbering: "1.")\n' + Array.from({ length: 40 }, (_, i) => makePage(i + 1)).join('\n#pagebreak()\n')

  const flat = tree => {
    const out = []
    tree.iterate({ enter(n) { out.push(n.name + ':' + n.from + '-' + n.to) } })
    return out
  }

  // Verify full-doc incremental parse via createParse with TreeFragments AND EditorState updates
  const strInput = s => ({ length: s.length, lineChunks: false, chunk: p => s.slice(p), read: (a, b) => s.slice(a, b) })
  const parseFull = (p, text, frags = []) => p.createParse(strInput(text), frags, [{ from: 0, to: text.length }]).advance()

  let curDoc = doc0
  let curTree = parseFull(sup.language.parser, curDoc)
  assert.deepEqual(flat(curTree), flat(refParser.parse(curDoc)), 'initial full chunked AST matches full parse')

  // Helper that simulates CM6 TreeFragment.applyChanges for a single edit {from, to, insert}
  const applyEdit = (prevTree, prevText, edit) => {
    const nextText = prevText.slice(0, edit.from) + edit.insert + prevText.slice(edit.to)
    const delta = edit.insert.length - (edit.to - edit.from)
    const frags = []
    if (edit.from > 0) frags.push({ from: 0, to: edit.from, offset: 0, tree: prevTree })
    if (edit.to < prevText.length) frags.push({ from: edit.from + edit.insert.length, to: nextText.length, offset: -delta, tree: prevTree })
    const nextTree = parseFull(sup.language.parser, nextText, frags)
    return { text: nextText, tree: nextTree }
  }

  const edits = [
    s => ({ from: s.indexOf('\n', 35), to: s.indexOf('\n', 35), insert: ' extra' }),
    s => { const p = s.indexOf('Benchmark prose line 20.'); return { from: p + 10, to: p + 10, insert: 'XYZ' } },
    s => ({ from: s.length, to: s.length, insert: '\n#ref(<sec:p' }),
    s => ({ from: s.length - 13, to: s.length, insert: '' }),
    s => { const p = s.indexOf('Benchmark prose line 10.'); return { from: p, to: p, insert: '/* unclosed ' } },
    s => { const p = s.indexOf('Benchmark prose line 15.'); return { from: p, to: p, insert: ' */ ' } },
    s => { const p = s.indexOf('Benchmark prose line 5.'); return { from: p, to: p, insert: '$ a + ' } },
    s => { const p = s.indexOf('$ a + '); return { from: p, to: p + 6, insert: '' } },
    s => { const p = s.indexOf('\n\n$ E_12'); return { from: p, to: p, insert: '\n\n' } },
  ]
  for (let i = 0; i < edits.length; i++) {
    const next = applyEdit(curTree, curDoc, edits[i](curDoc))
    curDoc = next.text; curTree = next.tree
    assert.deepEqual(flat(curTree), flat(refParser.parse(curDoc)), `full AST mismatch after edit #${i}`)
  }

  // Also verify CodeMirror EditorState partial & incremental update parity
  let state = CMV.EditorState.create({ doc: doc0, extensions: [sup.language] })
  let refState = CMV.EditorState.create({ doc: doc0, extensions: [refSup.language] })
  assert.deepEqual(flat(CMV.syntaxTree(state)), flat(CMV.syntaxTree(refState)), 'EditorState initial partial AST matches')
  state = state.update({ changes: { from: 60, to: 60, insert: 'abc' } }).state
  const stTree = CMV.syntaxTree(state)
  const expectedTree = stTree.length === state.doc.length
    ? refParser.parse(state.doc.toString())
    : CMV.syntaxTree(refState.update({ changes: { from: 60, to: 60, insert: 'abc' } }).state)
  assert.deepEqual(flat(stTree), flat(expectedTree), 'EditorState incremental AST matches')
})
