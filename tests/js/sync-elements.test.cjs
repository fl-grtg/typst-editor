const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { loadMap, useDoc } = require('./sync-map-ctx.cjs')
const read = name => fs.readFileSync('web/js/' + name, 'utf8')
const settings = read('89-sync-source.js') + read('90-settings.js')
const preview = read('50-preview.js')
const slice = (src, a, b) => {
  const i = src.indexOf(a), j = src.indexOf(b)
  assert.ok(i >= 0 && j > i, 'missing slice ' + a)
  return src.slice(i, j)
}
const posOfLine = (t, ln) => { let p = 0; for (let i = 1; i < ln; i++) p = t.indexOf('\n', p) + 1; return p }
const page = texts => texts.map((s, y) => ({ s, y: y * 20, vh: 800 }))

function syncCtx() {
  const c = vm.createContext({ posOfLine })
  vm.runInContext(slice(preview, 'function srcMask', 'function pvSecAt'), c)
  vm.runInContext(slice(settings, 'const SRC_MATH', 'function srcObjs'), c)
  vm.runInContext(slice(settings, 'function syncText', 'function syncToPv'), c)
  vm.runInContext(slice(settings, 'const SRC_CJK', 'function pvCaretIndex') + slice(settings, 'function srcAfter', 'function pvViewWords'), c)
  loadMap(c)
  c.anchor = (lines, line, pages) => { useDoc(c, lines, pages); return c.syncAnchor(lines, line) }
  return c
}

test('argument lines of a multi-line call never anchor to body text with the same words', () => {
  const c = syncCtx()
  const lines = ['#figure(', '  image("chart.png", width: 80%),', '  caption: [Width of the chart],', ')', '', 'The chart png width is shown at 80 percent.']
  const pages = [page(['Figure 1: Width of the chart', 'The chart png width is shown at 80 percent.'])]
  assert.equal(c.anchor(lines, 2, pages), null) // "chart png width 80" is code, not the paragraph below
  assert.equal(c.anchor(lines, 3, pages).it.s, 'Figure 1: Width of the chart')
  const table = ['#table(', '  columns: (1fr, 2fr),', '  [Columns], [Value],', ')']
  assert.equal(c.anchor(table, 2, [page(['Columns Value'])]), null)
})

test('statements and code blocks have no words on paper; their content does', () => {
  const c = syncCtx()
  const lines = ['#if true [', '  Conditional paragraph text here.', '] else [', '  Other branch.', ']', '#let title = [Conditional paragraph text here]']
  const pages = [page(['Conditional paragraph text here.'])]
  assert.equal(c.anchor(lines, 2, pages).it.s, 'Conditional paragraph text here.')
  assert.equal(c.anchor(lines, 6, pages), null) // a definition renders where it is used, not here
})

test('localized figure supplements are cut from caption needles', () => {
  const c = vm.createContext({})
  vm.runInContext(slice(settings, 'function pvCaptionCut', 'function pvBlockLines'), c)
  for (const [s, rest] of [['Tableau 2 : Données', 'Données'], ['Figura 3. Mapa', 'Mapa'], ['Abbildung A.1: Aufbau', 'Aufbau'], ['図 1: 構成', '構成'], ['Table II: Z', 'Z']]) {
    assert.equal(s.slice(c.pvCaptionCut(s)), rest)
  }
  for (const s of ['Figured out how', 'Figure 10 shows the trend', 'Tables are nice']) assert.equal(c.pvCaptionCut(s), 0)
})

test('a numbered display formula is still a display formula', () => {
  const c = vm.createContext({})
  vm.runInContext(slice(settings, 'function pvMathNorm', 'function pvSrcMath'), c)
  const g = (s, x0, fam = 'NewCMMath-Book') => ({ s, x0, w: 10, h: 14, y: 100, vw: 600, vh: 800, rot: false, fam })
  const row = [g('a', 200), g('=', 210), g('b', 220), g('(1)', 540, 'NewCM10-Regular')]
  assert.equal(c.pvMathLines(row).length, 1) // the equation number sits in the body font beside it
  assert.equal(c.pvMathLines(row)[0].s, 'a=b')
  const inline = [g('Let', 20, 'NewCM10-Regular'), g('x', 60), g('be large.', 80, 'NewCM10-Regular')]
  assert.equal(c.pvMathLines(inline).length, 0) // real prose beside it: inline math
})

function viewCtx() {
  const c = vm.createContext({ posOfLine, tabName: k => k, srcMask: null, docFolder: '' })
  vm.runInContext(slice(read('89-sync-map.js'), 'function smPath', 'function smIncludes'), c)
  vm.runInContext(slice(read('89-sync-map.js'), 'function smGroup', 'function smCons'), c)
  vm.runInContext(slice(preview, 'function srcMask', 'function srcHeadings'), c)
  vm.runInContext(slice(settings, 'const SRC_MATH', 'function srcObjs'), c)
  vm.runInContext(slice(settings, 'function srcObjs', 'const SRC_CJK'), c)
  vm.runInContext(slice(settings, 'const SRC_CJK', 'function syncWords'), c)
  vm.runInContext(slice(settings, 'function pvFileAnchor', 'function pvSrcImages'), c)
  return c
}

test('Chinese and Japanese text matches letter by letter across line wraps', () => {
  const c = viewCtx(), t = '这是第一行文字，这是第二行内容。\n另一段 text here.'
  assert.equal(c.pvViewPos(t, '第二行内容', 2, 1), t.indexOf('行内'))
  assert.equal(c.pvViewPos(t, '第一行文字这是第二行', 6, 1), t.indexOf('是第二')) // a wrapped line: the clicked character, not the paragraph start
  assert.equal(c.syncText('日本語のテキスト'), '日 本 語 の テ キ ス ト')
})

test('image sources are real calls: several per line, no config, no vector art, no prose', () => {
  const c = viewCtx()
  const objs = c.srcViewOf('#set image(width: 50%)\n#grid(image("a.png"), image("b.png"))\n#image("v.svg")\n#image.decode("<svg/>")\nthe image(s) shown\n```\nimage("x.png")\n```')
  assert.deepEqual(Array.from(objs.images, o => o.line), [2, 2, 4])
  const aliases = c.srcViewOf('#let foto = image\n#foto("see.png")\n#grid(foto("abend.png"), image("lake.png"))\n#let foto = box\n#foto([Text])')
  assert.deepEqual(Array.from(aliases.images, o => [o.line, o.col]), [[2, 1], [3, 6], [3, 25]])
  const decorated = c.srcViewOf('#set page(\n header: align(right, image("logo.png")),\n footer: image("footer.png"))\n#std.image("a.png")\n#let foto = std.image; #foto("b.png")\n#let small = image.with(width: 1cm)\n#small("c.png")\n#{ let pic = image; pic("d.png") }')
  assert.deepEqual(Array.from(decorated.images, o => [o.line, o.col]), [[4, 5], [5, 24], [7, 1], [8, 20]])
  const declarations = c.srcViewOf(`#let logo = image("logo.png")
#set page(header: logo)
#let card(p) = {
  image(p)
}
#{ set page(header: image("logo.png")) }
#let foto = image
We let foto stand for the photo.
#foto("real.png")
#logo`)
  assert.deepEqual(Array.from(declarations.images, o => o.line), [9, 10])
})

function imageCtx() {
  const c = viewCtx()
  vm.runInContext(slice(read('89-sync-map.js'), 'function smIncludes', 'function smLis'), c)
  vm.runInContext(slice(settings, 'function pvSrcImages', 'function pvImgLineHit'), c)
  c.pvTextDone = [true]
  return c
}

test('a note or deferred float drawn after a body photo keeps its own source in both directions', () => {
  for (const note of [false, true]) {
    const c = imageCtx()
    const first = note ? 'Note#footnote[#image("a.png", width: 40pt)]'
      : '#figure(placement: top, image("a.png"), caption: [Deferred float])'
    const text = first + '\nIntro.\n#image("a.png", width: 100pt)'
    const body = { page: 0, y0: 100, y1: 150, vh: 800 }
    const other = { page: note ? 0 : 1, y0: note ? 700 : 100, y1: note ? 720 : 120, vh: 800 }
    Object.assign(c, {
      pvSrcList: () => [{ key: '', text }], pvImgs: note ? [[body, other]] : [[body], [other]],
      pvImgBoxes: () => [body, other], pvTexts: [[{ s: 'Intro.', y: 80 }], [{ s: 'Deferred float', y: 137, h: 12 }]],
      pvSrcSig: () => 1, pvOutlineGen: 1, shownN: 1, cm: { state: { doc: { lines: 3 } } },
      activeFile: '', getT: () => text,
    })
    vm.runInContext(slice(settings, 'function pvImgLineHit', 'function pvMathNorm') +
      slice(settings, 'function syncText', 'function syncPlain') + slice(settings, 'const srcViewLines', 'function pvFigureHint'), c)
    assert.deepEqual(Array.from(c.pvImgMatch(), b => b.src.line), [3, 1], first)
    assert.equal(c.pvImgLineHit(1).y1, other.y1)
    assert.equal(c.pvImgLineHit(3).y1, body.y1)
    if (note) for (const page of [0, 1]) {
      c.pvSrcList = () => [{ key: '', text: '#image("body.png")\n\n' + first }]
      c.pvImgBoxes = () => [{ ...body, y0: 540, y1: 590 }, { ...other, page }]
      c.shownN++
      assert.deepEqual(Array.from(c.pvImgMatch(), b => b.src.line), [1, 3])
    }
  }
})

test('an image following an include on the same line stays reachable by nearest search', () => {
  const c = imageCtx()
  c.pvImgs = [Array(5)]
  c.pvSrcList = () => [
    { key: '', text: '#include "a.typ"; #image("b.png")\n#image("c.png")' },
    { key: 'a.typ', text: '#image("a.png")\n'.repeat(3) },
  ]
  const images = c.pvSrcImages()
  assert.deepEqual(Array.from(images, im => im.key), ['a.typ', 'a.typ', 'a.typ', '', ''])
  for (const [i, image] of images.entries()) assert.equal(c.pvImgNearest(images, image.order, new Set()), i)
})

test('an uncertain include cannot displace a direct image or taint a cached file', () => {
  const c = imageCtx(), image = '#image("lake.png")'
  const files = [{ key: 'outer.typ', text: '#include "inner.typ"' }, { key: 'inner.typ', text: image }]
  for (const prefix of ['#let box(body) = []\n#box(include "outer.typ")', '#if draft [#include "outer.typ"]']) {
    c.pvSrcList = () => [{ key: '', text: `${prefix}\n${image}\n#include "outer.typ"` }, ...files]
    c.pvImgs = [Array(2)]
    assert.deepEqual(Array.from(c.pvSrcImages(), im => im.key), ['', 'inner.typ'])
    c.pvImgs = [Array(3)]
    assert.deepEqual(Array.from(c.pvSrcImages(), im => im.key), ['inner.typ', '', 'inner.typ'])
  }
})

test('image order skips the inactive arm of a literal condition, even inside a chapter', () => {
  const c = imageCtx()
  c.pvImgs = [Array(1)]
  for (const test of ['true', 'false']) for (const nested of [true, false]) {
    const middle = nested ? 'if false [#image("hidden.png")] else ' : ''
    const cond = `#if ${test} [#include "a.typ"] else ${middle}[#include "b.typ"]`
    c.pvSrcList = () => [
      { key: '', text: nested ? '#include "outer.typ"' : cond }, { key: 'outer.typ', text: cond },
      { key: 'a.typ', text: '#image("a.png")' }, { key: 'b.typ', text: '#image("b.png")' },
    ]
    assert.deepEqual(Array.from(c.pvSrcImages(), im => im.key), [test === 'true' ? 'a.typ' : 'b.typ'])
  }
})

test('literal image conditions work inside code blocks and arguments', () => {
  const c = imageCtx(), branch = 'if false [#include "a.typ"] else [#include "b.typ"]'
  c.pvImgs = [Array(1)]
  for (const text of [`#align(center, ${branch})`, `#{ ${branch} }`, '#if true { if false { include "a.typ" } else { include "b.typ" } }']) {
    c.pvSrcList = () => [{ key: '', text }, { key: 'a.typ', text: '#image("a.png")' }, { key: 'b.typ', text: '#image("b.png")' }]
    assert.deepEqual(Array.from(c.pvSrcImages(), im => im.key), ['b.typ'], text)
  }
})

test('a discarded call does not displace a bound chapter in a bare code block', () => {
  const c = imageCtx()
  c.pvImgs = [Array(2)]
  c.pvSrcList = () => [
    { key: '', text: '#let box(body) = []\n#box(include "secret.typ")\n#let chapter = include "a.typ"\n#image("first.png")\n#{ chapter }' },
    { key: 'a.typ', text: '#image("second.png")' }, { key: 'secret.typ', text: '#image("secret.png")' },
  ]
  assert.deepEqual(Array.from(c.pvSrcImages(), im => im.key), ['', 'a.typ'])
})

test('bound images draw at a code argument or code block use', () => {
  const c = imageCtx()
  c.pvImgs = [Array(2)]
  for (const use of ['#box(chapter)', '#{ chapter }']) {
    c.pvSrcList = () => [
      { key: '', text: `#let chapter = include "a.typ"\n#image("first.png")\n${use}` },
      { key: 'a.typ', text: '#image("second.png")' },
    ]
    assert.deepEqual(Array.from(c.pvSrcImages(), im => im.key), ['', 'a.typ'])
  }
})

test('layout and code-block bindings insert images at use, not declaration', () => {
  const c = imageCtx()
  c.pvImgs = [Array(2)]
  const chapter = { key: 'a.typ', text: '#image("chapter.png")' }
  for (const value of ['block(include "a.typ")', '{ include "a.typ" }', 'align(center)[#include "a.typ"]',
    'block[#include "a.typ"]', 'box[#include "a.typ"]', 'align(center, include "a.typ")', 'block(inset: 4pt, include "a.typ")']) {
    c.pvSrcList = () => [{ key: '', text: `#let chapter = ${value}\n#image("first.png")\n#chapter` }, chapter]
    assert.deepEqual(Array.from(c.pvSrcImages(), im => im.key), ['', 'a.typ'], value)
  }
  c.pvSrcList = () => [{ key: '', text: '#{ let chapter = include "a.typ"; image("first.png"); chapter }' }, chapter]
  assert.deepEqual(Array.from(c.pvSrcImages(), im => im.key), ['', 'a.typ'])
})

test('chapter and image bindings shadow only within their code and content blocks', () => {
  const c = imageCtx()
  c.pvImgs = [Array(2)]
  for (const local of ['#{ let chapter = include "b.typ"; chapter }', '#block[#let chapter = include "b.typ"; #chapter]']) {
    c.pvSrcList = () => [
      { key: '', text: `#let chapter = include "a.typ"\n${local}\n#chapter` },
      { key: 'a.typ', text: '#image("a.png")' }, { key: 'b.typ', text: '#image("b.png")' },
    ]
    assert.deepEqual(Array.from(c.pvSrcImages(), im => im.key), ['b.typ', 'a.typ'], local)
  }
  const src = '#let logo = image("a.png")\n#let helper() = {\n let logo = "caption"\n logo\n}\n#foo.logo\n#logo'
  assert.deepEqual(Array.from(c.srcViewOf(src).images, im => im.line), [7])
})

test('multiline declarations and show rules do not draw argument images', () => {
  const c = viewCtx()
  for (const decl of ['let logo =\n image("logo.png")', 'let card(p) =\n image(p)', 'show heading: it => { image("logo.png"); it }']) {
    const src = `#{\n ${decl}\n image("real.png")\n}`
    assert.deepEqual(Array.from(c.srcViewOf(src).images, im => im.raw), [src.indexOf('image("real')], decl)
  }
})

test('a listing as a call argument and named strings are visible text', () => {
  const c = viewCtx()
  const lines = src => Array.from(c.srcViewScan(src).lines, l => l.s)
  assert.deepEqual(lines('#figure(\n  ```python\n  def f(x): return [x]\n  ```,\n  caption: "Plot",\n)\nAfter.'), ['', '', '  def f(x): return [x]', '', 'Plot', '', 'After.'])
  assert.deepEqual(lines('#set page(header: "Draft", margin: 2cm)\n#set document(title: "Meta")'), ['Draft', ''])
  assert.deepEqual(lines('#outline(title: "Inhalt")'), ['Inhalt'])
})

test('an include resolves by full path first and in every common form', () => {
  const c = viewCtx(), main = ['= A', '#include "appendix/intro.typ"', '#let x = include "chapters/intro.typ"', '#{ include("chapters/two.typ") }'].join('\n')
  assert.equal(c.pvFileAnchor('chapters/intro.typ', main), 3) // same file name in another folder never wins
  assert.equal(c.pvFileAnchor('chapters/two.typ', main), 4)
  assert.equal(c.pvFileAnchor('appendix/intro.typ', main), 2)
  assert.equal(c.pvFileAnchor('chapters/two.typ', '= A\n#block(include /* c */\n "chapters/two.typ")'), 2)
  c.docFolder = 'chapters' // a document in a folder includes relative to it
  assert.equal(c.pvFileAnchor('appendix/intro.typ', '= A\n#include "../appendix/intro.typ"'), 2)
  assert.equal(c.pvFileAnchor('chapters/two.typ', '= A\n#include "two.typ"'), 2)
})
test('the structure mask reads left to right: raw and URLs hide comment starters, headings may be functions', () => {
  const c = vm.createContext({})
  vm.runInContext(slice(preview, 'function srcMask', 'function pvOlNorm'), c)
  const mask = c.srcMask('A `/*` b\n= H\nc `*/` d\nsee https://x.io/a//b #image("x.png") // note')
  assert.ok(mask.includes('= H') && mask.includes('#image("x.png")') && !mask.includes('note')) // "/*" inside raw opens no comment
  assert.equal(mask.length, 'A `/*` b\n= H\nc `*/` d\nsee https://x.io/a//b #image("x.png") // note'.length)
  const heads = Array.from(c.srcHeadings('= A // todo\n#heading(level: 2)[Sub *x*]\n#heading[Plain]\n=== `code` // c'), h => [h.line, h.level, h.title])
  assert.deepEqual(heads, [[1, 1, 'A'], [2, 2, 'Sub *x*'], [3, 1, 'Plain'], [4, 3, '`code`']])
})

test('a BibTeX file keeps its text: no Typst comment, code or math rules apply', () => {
  const c = viewCtx()
  const v = c.srcViewOf('@article{key,\n  title = {Deep // learning #1 $x$},\n}')
  assert.equal(v.lines[1].s, 'title = {Deep // learning #1 $x$},')
})

test('generated numbers and custom supplements are cut from the needles the source can match', () => {
  const c = vm.createContext({})
  vm.runInContext(slice(settings, 'function pvCaptionCut', 'const SRC_MATH'), c)
  assert.equal(c.pvNumCut('1.2 Results'), 4)
  assert.equal(c.pvNumCut('A. Anhang'), 3)
  assert.equal(c.pvNumCut('Plain words'), 0)
  assert.equal(c.pvSuppCut('Fig. 2: Bars'), 8)
  assert.equal(c.pvSuppCut('Exhibit 3 – Bars'), 12)
  assert.equal(c.pvSuppCut('Version 2 shipped'), 0)
})