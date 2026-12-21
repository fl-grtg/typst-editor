const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { loadMap, useDoc } = require('./sync-map-ctx.cjs')

const read = name => fs.readFileSync('web/js/' + name, 'utf8')
const source = read('89-sync-source.js'), preview = read('50-preview.js')
const cut = (s, a, b) => s.slice(s.indexOf(a), s.indexOf(b))
const ctx = vm.createContext({})
vm.runInContext([
  cut(preview, 'function srcMask', 'function srcHeadings'),
  cut(source, 'const SRC_MATH', 'function srcObjs'),
  cut(source, 'const SRC_CJK', 'function pvCaretIndex'),
  cut(source, 'function syncText', 'function syncWords'),
  cut(source, 'function srcAfter', 'function pvViewWords'),
  read('features/preview-range.js'),
  cut(read('features/preview-selection.js'), 'function pvSelectedText(', ';(function ()'),
].join('\n'), ctx)
loadMap(ctx)

const item = (s, y = 100, x0 = 50) => ({ s, x0, y, w: s.length * 5, h: 10, vw: 600, vh: 800 })
const point = (ii, offset, pi = 0) => ({ pi, ii, offset })
function range(a, b) {
  const result = ctx.pvSourceRange(a, b)
  return result && { ...result }
}
function expect(a, b, text, key = '', from = ctx.smDocs.find(s => s.key === key).text.indexOf(text)) {
  assert.notEqual(from, -1)
  assert.deepEqual(range(a, b), { key, from, to: from + text.length })
}

test('partial selections preserve the occurrence, punctuation and exclusive end', () => {
  const src = 'Repeat, repeat, repeat!'
  useDoc(ctx, src, [[item(src)]])
  expect(point(0, 10), point(0, 14), 'peat', '', 10)
  expect(point(0, 12), point(0, 19), 'at, rep', '', 12)
  expect(point(0, 7), point(0, 16), ' repeat, ')
  expect(point(0, 14), point(0, 15), ',', '', 14)
  expect(point(0, 16), point(0, 23), 'repeat!')
  expect(point(0, 22), point(0, 23), '!')
})

test('body text excludes surrounding markup but includes intervening syntax', () => {
  const src = 'Some *bold* and #emph[other] words.'
  useDoc(ctx, src, [[item('Some bold and other words.')]])
  expect(point(0, 5), point(0, 9), 'bold')
  expect(point(0, 6), point(0, 16), 'old* and #emph[ot')
  expect(point(0, 14), point(0, 26), 'other] words.')
  useDoc(ctx, 'A *bold*, #strong[word]!', [[item('A bold'), item(',', 100, 80), item('word!', 100, 90)]])
  expect(point(0, 2), point(1, 1), 'bold*,')
  expect(point(1, 0), point(1, 1), ',')
  expect(point(2, 4), point(2, 5), '!')
})

test('touching runs and hyphenated lines can own different parts of a word', () => {
  useDoc(ctx, 'Under#strong[line] a demonstration here.', [[
    item('Under'), item('line', 100, 75), item('a demon-', 100, 100), item('stration here.', 115),
  ]])
  expect(point(0, 2), point(1, 2), 'der#strong[li')
  expect(point(1, 0), point(1, 4), 'line')
  expect(point(2, 2), point(2, 8), 'demon')
  expect(point(2, 4), point(3, 3), 'monstr')
  expect(point(3, 0), point(3, 6), 'strati')
})

test('raw UTF-16 offsets survive trimmed runs, ligatures, combining marks and smart quotes', () => {
  const src = 'A "coffee" cafe\u0301 \u{10400}bc.'
  const raw = '  A \u201cco\ufb00ee\u201d caf\u00e9 \u{10400}bc.  '
  useDoc(ctx, src, [[item(raw)]])
  const select = (s, text) => expect(point(0, raw.indexOf(s)), point(0, raw.indexOf(s) + s.length), text)
  select('\u201cco\ufb00ee\u201d', '"coffee"')
  select('\ufb00', 'ff')
  select('caf\u00e9', 'cafe\u0301')
  select('\u{10400}', '\u{10400}')
  select('bc.', 'bc.')
})

test('punctuation across blank source space, markup and comments stays in the range', () => {
  const parens = '(\n  Hello\n  )'
  useDoc(ctx, parens, [[item('( Hello )')]])
  expect(point(0, 0), point(0, 9), parens)
  const src = '#strong[\n  Hello\n  // hidden\n]!\nNext'
  useDoc(ctx, src, [[item('Hello!'), item('Next', 125)]])
  expect(point(0, 0), point(0, 6), 'Hello\n  // hidden\n]!')
  expect(point(0, 5), point(0, 6), '!')
})

test('localized quotes and a nonbreaking space preserve literal source offsets', () => {
  for (const paper of ['\u201eHallo\u201c', '\u00abHallo\u00bb']) {
    useDoc(ctx, '"Hallo" vor~Ort', [[item(paper + ' vor Ort')]])
    expect(point(0, 0), point(0, 7), '"Hallo"')
    expect(point(0, 0), point(0, 15), '"Hallo" vor~Ort')
  }
})

test('list labels bridge adjacent entries but do not become literal anchors', () => {
  for (const [prefix, a, b] of [['-', '\u2022', '\u2022'], ['+', '1.', '2.']]) {
    useDoc(ctx, `${prefix} Eins\n${prefix} Zwei`, [[item(a), item('Eins', 100, 70), item(b, 120), item('Zwei', 120, 70)]])
    assert.equal(range(point(0, 0), point(0, a.length)), null)
    expect(point(1, 0), point(3, 4), `Eins\n${prefix} Zwei`)
  }
})

test('wrapped lines and pages in a single included file return its own offsets', () => {
  const main = 'Before.\n#include "chap/a.typ"\nAfter.'
  const key = 'chap/a.typ', text = '= Title\nFirst line\nsecond line.'
  useDoc(ctx, main, [[item('Before.'), item('Title', 120), item('First', 140), item('line', 155)], [item('second line.'), item('After.', 120)]], [{ key, text }])
  expect(point(2, 2), point(0, 8, 1), 'rst line\nsecond l', key)
  expect(point(1, 0, 1), point(1, 6, 1), 'After.')
  assert.equal(range(point(0, 0), point(2, 3)), null)
  assert.equal(range(point(0, 0), point(1, 6, 1)), null) // both ends in main, chapter in the middle
})

test('an inactive include cannot steal a matching passage from a different file', () => {
  const text = 'Review now', files = [{ key: 'final.typ', text }, { key: 'draft.typ', text }]
  for (const main of ['#include "final.typ"\n#if false [#include "draft.typ"]', '#if false [#include "draft.typ"]\n#include "final.typ"']) {
    useDoc(ctx, main, [[item(text)]], files)
    assert.equal(range(point(0, 0), point(0, 10)), null)
    assert.equal(range(point(0, 7), point(0, 10)), null)
  }
  useDoc(ctx, '#include "final.typ"\n#include "draft.typ"', [[item(text), item(text, 130)]], files)
  expect(point(0, 0), point(0, 10), text, 'final.typ')
  expect(point(1, 0), point(1, 10), text, 'draft.typ')
})

test('a conditional repeat of the same include cannot exchange anchors with main', () => {
  const text = 'Review now', files = [{ key: 'a.typ', text }]
  const include = '#include "a.typ"', inactive = `#if false [${include}]`
  for (const src of [[inactive, text, include], [include, text, inactive]]) {
    useDoc(ctx, src, [[item(text), item(text, 130)]], files)
    for (const ii of [0, 1]) assert.equal(range(point(ii, 0), point(ii, 10)), null)
  }
  useDoc(ctx, [include, 'Unique middle', include].join('\n'), [[item(text), item('Unique middle', 130), item(text, 160)]], files)
  expect(point(1, 0), point(1, 13), 'Unique middle')
  for (const ii of [0, 2]) assert.equal(range(point(ii, 0), point(ii, 10)), null)
})

test('an earlier conditional include cannot taint later direct or shared copies', () => {
  const text = 'Unique chapter text.', shared = { key: 'a.typ', text }
  const direct = '#include "a.typ"', intro = 'Intro paragraph.'
  for (const nested of [false, true]) {
    const files = [shared, { key: 'draft.typ', text: direct }, { key: 'final.typ', text: direct }]
    const hidden = `#if false [${nested ? '#include "draft.typ"' : direct}]`
    const active = nested ? '#include "final.typ"' : direct
    useDoc(ctx, [hidden, intro, active], [[item(intro), item(text, 130)]], files)
    expect(point(1, 0), point(1, text.length), text, shared.key)
    useDoc(ctx, [active, intro, hidden], [[item(text), item(intro, 130)]], files)
    expect(point(0, 0), point(0, text.length), text, shared.key)
  }
})

test('binding included content does not print it at the declaration site', () => {
  const text = 'Review now', files = [{ key: 'a.typ', text }]
  useDoc(ctx, '#let chapter = include "a.typ"\n#chapter', [[item(text)]], files)
  assert.equal(ctx.smResolve(ctx.smMap(), 0, 2).key, 'a.typ')
  assert.equal(range(point(0, 0), point(0, 10)), null)
  useDoc(ctx, '#let f() = include "a.typ"\nReview now\n#f()', [[item(text), item(text, 130)]], files)
  for (const ii of [0, 1]) assert.equal(range(point(ii, 0), point(ii, 10)), null)
  for (const binding of ['include "a.typ"', '[#include "a.typ"]']) {
    const src = `#let chapter = ${binding}\nReview now\n\n#chapter\n\n#include "a.typ"\n\nAfterwards`
    useDoc(ctx, src, [[item(text), item(text, 130), item(text, 160), item('Afterwards', 190)]], files)
    for (const ii of [0, 1, 2]) assert.equal(range(point(ii, 0), point(ii, 10)), null)
    expect(point(3, 0), point(3, 10), 'Afterwards')
  }
})

test('a generated heading cannot borrow text from conditional content or an inactive include', () => {
  const title = 'Review now', files = [{ key: 'hidden.typ', text: '= Review now' }]
  for (const branch of ['#if false [= Review now]', '#if draft [\n= #strong[Review now]\n]',
    '#if true [] else [= Review now]', '#if false [#include "hidden.typ"]', '#{ if false [Review now] }']) {
    const src = `#let title = [Review now]\n#outline()\n= #title\n${branch}\nAfterwards`
    useDoc(ctx, src, [[item(title), item(title, 140), item('Afterwards', 170)]], files)
    ctx.pvLinks[0].push({ dest: 'title', x0: 40, x1: 110, y0: 90, y1: 110 })
    assert.equal(range(point(1, 0), point(1, 10)), null, branch)
    expect(point(2, 0), point(2, 10), 'Afterwards')
  }
})

test('nested code is not literal content, even without another markup hash', () => {
  for (const arg of ['if false [Review now] else [#title]', 'block(if false [Review now] else [#title])',
    'if false [#include "a.typ"] else [#title]', 'if false { include "a.typ" } else { title }']) {
    const src = `#let title = [Review now]\n#align(center, ${arg})\nAfterwards`
    useDoc(ctx, src, [[item('Review now'), item('Afterwards', 130)]], [{ key: 'a.typ', text: 'Review now' }])
    assert.equal(range(point(0, 0), point(0, 10)), null, arg)
    expect(point(1, 0), point(1, 10), 'Afterwards')
  }
  useDoc(ctx, '#block(/* if */ [Review now])', [[item('Review now')]])
  expect(point(0, 0), point(0, 10), 'Review now')
  useDoc(ctx, '#box({ let x = [Review now]; x })', [[item('Review now')]])
  assert.equal(range(point(0, 0), point(0, 10)), null)
})

test('a caption, positioned text or qualified footer cannot trade places with the body', () => {
  const text = 'Review now'
  for (const [src, label] of [
    ['#figure(caption: [Review now])[Review now]', 'Figure 1: '],
    ['#place(bottom)[Review now]\nReview now', ''],
    ['#std.page(footer: [Review now])[Review now]', ''],
    ['#std.place(bottom)[Review now]\nReview now', ''],
    ['#quote(block: true, attribution: [Review now])[Review now]', '\u2014 '],
    ['#std.quote(block: true, attribution: "Review now")[Review now]', '\u2014 '],
  ]) {
    useDoc(ctx, src, [[item(text), item(label + text, 750)]])
    assert.equal(range(point(0, 0), point(0, text.length)), null, src)
    assert.equal(range(point(1, label.length), point(1, label.length + text.length)), null, src)
  }
  useDoc(ctx, '#std.page(footer: [Footer])[Body text]', [[item('Body text'), item('Footer', 750)]])
  expect(point(0, 0), point(0, 9), 'Body text')
})

test('qualified and nested footnotes stay out of the body, including their includes', () => {
  const text = 'Review now'
  for (const note of ['#footnote[Review now]', '#std.footnote[Review now]', '#block(footnote[Review now])',
    '#box(std.footnote("Review now"))', '#footnote[#include "a.typ"]']) {
    const src = `${note}\n${text}`
    useDoc(ctx, src, [[item(text), item(text, 750)]], [{ key: 'a.typ', text }])
    for (const ii of [0, 1]) assert.equal(range(point(ii, 0), point(ii, text.length)), null, note)
    assert.equal(ctx.smFind(ctx.smMap(), '', 1 + src.lastIndexOf(text), true)?.ti, 0, note)
  }
  const src = '#table(columns: 2, footnote[Note body], [Literal cell])'
  useDoc(ctx, src, [[item('Literal cell'), item('Note body', 750)]])
  expect(point(0, 0), point(0, 12), 'Literal cell')
  assert.equal(ctx.smResolve(ctx.smMap(), 2, 0)?.at, src.indexOf('Note body'))
})

test('a discarded include cannot own a footnote, and printed credits follow the body', () => {
  const text = 'Review now', files = [{ key: 'a.typ', text }]
  const skip = '#let skip(body) = none\n#skip[#include "a.typ"]'
  useDoc(ctx, `${skip}\n#std.footnote[${text}]`, [[item('1', 100), item(text, 727)]], files)
  assert.equal(range(point(1, 0), point(1, 10)), null)
  assert.equal(ctx.smResolve(ctx.smMap(), 1, 0).key, '')
  for (const [src, label, y] of [
    ['#std.footnote[Review now]\nReview now', '', 727],
    ['#block(footnote[Review now])\nReview now', '', 727],
    ['#quote(block: true, attribution: [Review now])[Review now]', '\u2014 ', 135],
    ['#std.quote(block: true, attribution: "Review now")[Review now]', '\u2014 ', 135],
  ]) {
    useDoc(ctx, src, [[item(text), item(label + text, y)]])
    const M = ctx.smMap()
    assert.equal(ctx.smResolve(M, 0, 1).at, src.lastIndexOf(text) + 1, src)
    assert.equal(ctx.smResolve(M, 2, 1).at, src.indexOf(text) + 1, src)
    assert.equal(ctx.smFind(M, '', src.lastIndexOf(text) + 1, true)?.ti, 0, src)
    assert.equal(ctx.smFind(M, '', src.indexOf(text) + 1)?.ti, 2, src)
  }
})

test('generated layout text cannot anchor a comment on a discarded argument', () => {
  const files = [{ key: 'layout.typ', text: '#let box(body) = [Review now]' }, { key: 'secret.typ', text: 'Review now' }]
  useDoc(ctx, '#import "layout.typ"\n#layout.box(include "secret.typ")', [[item('Review now')]], files)
  assert.equal(range(point(0, 0), point(0, 10)), null)
})

test('a shadowed layout cannot own a one-word footnote or its comment', () => {
  for (const name of ['box', 'block', 'custom', 'helpers.box', 'helpers.std.box']) {
    const definition = name.includes('.') ? '#import "helpers.typ"' : `#let ${name}(body) = none`
    const src = `${definition}\n#${name}[#include "a.typ"]\n#std.footnote[Review]`
    useDoc(ctx, src, [[item('1'), item('Review', 730)]], [{ key: 'a.typ', text: 'Review' }])
    assert.equal(range(point(1, 0), point(1, 6)), null)
    assert.deepEqual({ ...ctx.smResolve(ctx.smMap(), 1, 2) }, { key: '', at: src.indexOf('Review') + 2 })
  }
})

test('an imported module called std is not the trusted standard library', () => {
  for (const decl of ['"helpers.typ" as std', '"std.typ"', '"lib/std.typ"']) {
    const src = `#import ${decl}\n#std.box[#include "a.typ"]\n#footnote[Review]`
    useDoc(ctx, src, [[item('1'), item('Review', 730)]], [{ key: 'a.typ', text: 'Review' }])
    assert.equal(range(point(1, 0), point(1, 6)), null, decl)
    assert.equal(ctx.smResolve(ctx.smMap(), 1, 1).at, src.indexOf('Review') + 1)
  }
  useDoc(ctx, '#{ import "helpers.typ" as std; }\n#std.box[Important]', [[item('Important')]])
  expect(point(0, 0), point(0, 9), 'Important')
})

test('local and imported layouts cannot shift a repeated paragraph onto its footnote', () => {
  const files = [{ key: 'a.typ', text: 'Review' }, { key: 'helpers.typ', text: '#let box(body) = none' }]
  for (const binding of ['#let box(body) = none', '#import "helpers.typ": box', '#import "helpers.typ": *',
    '#import "helpers.typ": (box,)', '#import "helpers.typ": other as box']) {
    const src = `${binding}\n#box[#include "a.typ"]\n#std.footnote[Review]`
    useDoc(ctx, src, [[item('1'), item('Review', 730)]], files)
    assert.equal(range(point(1, 0), point(1, 6)), null, binding)
    assert.deepEqual({ ...ctx.smResolve(ctx.smMap(), 1, 1) }, { key: '', at: src.indexOf('Review') + 1 }, binding)
    const both = src + '\nReview'
    useDoc(ctx, both, [[item('Review'), item('Review', 730)]], files)
    const M = ctx.smMap()
    for (const [ti, at] of [[0, both.lastIndexOf('Review')], [1, both.indexOf('Review')]]) {
      assert.deepEqual({ ...ctx.smResolve(M, ti, 1) }, { key: '', at: at + 1 }, binding)
      assert.equal(ctx.smFind(M, '', at + 1)?.ti, ti, binding)
      assert.equal(range(point(ti, 0), point(ti, 6)), null, binding)
    }
  }
})

test('running text stays separate from identical footnotes and credits in both directions', () => {
  for (const part of ['header', 'footer']) for (const credit of [true, false]) for (const text of ['Methods', 'Research Methods']) {
    const call = credit ? `#quote(block: true, attribution: [${text}])[Intro text]` : `Intro text#footnote[${text}].`
    const src = `#set page(${part}: [${text}])\n${call}\n#pagebreak()\nNext page`
    const page = runs => part === 'header' ? [item(text, 34), ...runs] : [...runs, item(text, 770)]
    useDoc(ctx, src, [page([item('Intro text'), item(credit ? '\u2014 ' + text : text, credit ? 160 : 730)]), page([item('Next page')])])
    const M = ctx.smMap()
    for (const [ti, t] of M.toks.entries()) {
      if (t.w !== 'methods') continue
      const y = M.pages[t.pi][t.li[0]].y
      const at = y === 34 || y === 770 ? 0 : src.lastIndexOf('Methods') + 1
      assert.equal(ctx.smResolve(M, ti, 1)?.at, at, `${part} at ${y}: ${call}`)
      if (at) assert.equal(ctx.smFind(M, '', at).ti, ti)
    }
  }
})

test('a running header cannot claim a word inside a note or a credit', () => {
  for (const [call, printed, y] of [
    ['Intro text#footnote[See Methods later].', 'See Methods later', 730],
    ['Intro text#footnote[Methods].', 'Methods', 730],
    ['#quote(block: true, attribution: [Methods])[Intro text]', '\u2014 Methods', 160],
  ]) {
    const src = '#set page(header: [Methods])\n' + call
    useDoc(ctx, src, [[item('Methods', 34), item('Intro text'), item(printed, y)]])
    const M = ctx.smMap(), ti = M.toks.findLastIndex(t => t.w === 'methods')
    assert.equal(ctx.smResolve(M, 0, 1).at, 0)
    assert.equal(ctx.smResolve(M, ti, 1).at, src.lastIndexOf('Methods') + 1)
    assert.equal(ctx.smFind(M, '', src.lastIndexOf('Methods') + 1).ti, ti)
  }
})

test('single-word notes and credits before a matching paragraph sync in both directions', () => {
  const src = '#std.footnote[Review]\nReview'
  useDoc(ctx, src, [[item('Review'), item('Review', 730)]])
  assert.equal(ctx.smResolve(ctx.smMap(), 0, 1).at, src.lastIndexOf('Review') + 1)
  assert.equal(ctx.smResolve(ctx.smMap(), 1, 1).at, src.indexOf('Review') + 1)
  assert.equal(ctx.smFind(ctx.smMap(), '', src.indexOf('Review') + 1).ti, 1)
  for (const credit of [[item('\u2014 Review now', 140)], [item('\u2014', 140), item('Review now', 140, 65)]]) {
    const quote = '#quote(block: true, attribution: [Review now])[Other body]\n\nReview now'
    useDoc(ctx, quote, [[item('Other body'), ...credit, item('Review now', 190)]])
    const M = ctx.smMap()
    assert.equal(ctx.smResolve(M, 2, 2).at, quote.indexOf('Review') + 2)
    assert.equal(ctx.smResolve(M, 4, 2).at, quote.lastIndexOf('Review') + 2)
    assert.equal(ctx.smFind(M, '', quote.indexOf('Review') + 2).ti, 2)
    assert.equal(ctx.smFind(M, '', quote.lastIndexOf('Review') + 2, true).ti, 4)
  }
})

test('an include path never becomes printed text in a surrounding layout call', () => {
  for (const gap of ['\n  ', ' /* c */ ', ' // c\n ', '\n/* one /* two */ */\n']) {
    const key = 'a.typ', src = `Before\n\n#block(include${gap}"${key}")\n\nAfter`
    useDoc(ctx, src, [[item('Before'), item(key, 130), item('After', 160)]], [{ key, text: key }])
    const M = ctx.smMap()
    assert.deepEqual(Array.from(M.srcs[0].words, w => w.w), ['before', 'after'])
    assert.deepEqual({ ...ctx.smResolve(M, 1, 0) }, { key, at: 0 })
    assert.equal(ctx.smFind(M, key, 1, true)?.ti, 1)
    expect(point(1, 0), point(1, key.length), key, key)
  }
})

test('a code block can end a literal include with a newline, without exposing import paths', () => {
  const files = [{ key: 'chapter.typ', text: 'Chapter words' }]
  for (const end of ['\n', ' // note\n', ';\n']) {
    useDoc(ctx, `Before\n#{\n include "chapter.typ"${end} [After]\n}`, [[item('Before'), item('Chapter words', 130), item('After', 160)]], files)
    expect(point(1, 0), point(1, 13), 'Chapter words', 'chapter.typ')
    assert.equal(ctx.smFind(ctx.smMap(), 'chapter.typ', 1, true)?.ti, 1)
    assert.deepEqual({ ...ctx.smResolve(ctx.smMap(), 1, 2) }, { key: 'chapter.typ', at: 2 })
  }
  useDoc(ctx, '#{ if false { include "chapter.typ" } }\n#let title = [Chapter words]\n#title', [[item('Chapter words')]], files)
  assert.equal(range(point(0, 0), point(0, 13)), null)
  assert.equal(ctx.srcViewScan('#block(import "chapter.typ": *; After)').lines[0].s, '')
})

test('a long attribution never displaces the literal quote body', () => {
  const src = 'Intro text.\n\n#quote(block: true, attribution: [Aristotle of Stagira])[Know thyself]\n\nEnding text.'
  useDoc(ctx, src, [[item('Intro text.'), item('Know thyself', 140), item('\u2014 Aristotle of Stagira', 170), item('Ending text.', 220)]])
  expect(point(1, 0), point(1, 12), 'Know thyself')
})

test('a computed path or unprinted include cannot claim a literal file', () => {
  const text = 'Review now', files = ['draft.typ', 'final.typ'].map(key => ({ key, text }))
  for (const expr of ['("draft.typ", "final.typ").at(1)', '("draft.typ" + ".bak")', '"draft.typ".replace("draft", "final")', '"draft.typ"\n + ".bak"']) {
    useDoc(ctx, `#block(include ${expr})`, [[item(text)]], files)
    assert.equal(range(point(0, 0), point(0, 10)), null, expr)
    assert.notEqual(ctx.smResolve(ctx.smMap(), 0, 0)?.key, 'draft.typ', expr)
  }
  for (const code of ['#metadata(include "draft.typ")', '#std.metadata(include "draft.typ")', '#metadata([#include "draft.typ"])']) {
    useDoc(ctx, `#let title = [Review now]\n${code}\n#title`, [[item(text)]], files.slice(0, 1))
    assert.equal(range(point(0, 0), point(0, 10)), null, code)
  }
  useDoc(ctx, '#block(include ("final.typ"))', [[item(text)]], files)
  expect(point(0, 0), point(0, text.length), text, 'final.typ')
})

test('a computed cell does not disable independent literal cells', () => {
  const text = 'Review now'
  for (const left of ['if true [Left] else [Other]', 'align(center, if true [Left] else [Other])']) {
    useDoc(ctx, `#table(columns: 2, ${left}, [Review now])`, [[item('Left'), item(text, 100, 180)]])
    assert.equal(range(point(0, 0), point(0, 4)), null)
    expect(point(1, 0), point(1, text.length), text)
  }
})

test('page decorations cannot exchange comment anchors with body text', () => {
  for (const setting of ['footer: [Review now]', 'footer: "Review now"', 'header: [Review now]']) {
    for (const src of [`#set page(${setting})\nReview now`, `#page(${setting})[Review now]`]) {
      useDoc(ctx, src, [[item('Review now'), item('Review now', 750)]])
      for (const ii of [0, 1]) assert.equal(range(point(ii, 0), point(ii, 10)), null, src)
    }
  }
  useDoc(ctx, '#page(footer: [Review now])[Body text]', [[item('Body text'), item('Review now', 750)]])
  expect(point(0, 0), point(0, 9), 'Body text')
})

test('include expansion limits preserve unrelated anchors and typing sync', () => {
  const key = 'big.typ', words = Array.from({ length: 500 }, (_, i) => 'word' + i)
  const text = words.join(' '), inc = `#include "${key}"`
  useDoc(ctx, `#if false [${inc}]\n#if false [${inc}]\nHello world`, [[item('Hello world')]], [{ key, text }])
  expect(point(0, 0), point(0, 11), 'Hello world')
  const src = 'Intro paragraph here.\n' + (inc + '\n').repeat(10)
  const chapter = '#if true [Visible words]\n#if false [' + text + ']'
  useDoc(ctx, src, [[item('Intro paragraph here.'), item('Visible words '.repeat(10), 140)]], [{ key, text: chapter }])
  expect(point(0, 0), point(0, 5), 'Intro')
  assert.equal(ctx.smFind(ctx.smMap(), '', 1, true)?.ti, 0)
  useDoc(ctx, `${inc}\n${inc}`, [[item(words.slice(0, 125).join(' '))], []], [{ key, text }])
  ctx.pvTextDone[1] = false
  assert.equal(ctx.smFind(ctx.smMap(), key, 1, true)?.ti, 0)
})

test('a deep include competes only for its own words', () => {
  const files = Array.from({ length: 11 }, (_, i) => ({
    key: `${i}.typ`, text: i === 10 ? 'Review now' : `#include "${i + 1}.typ"`,
  }))
  useDoc(ctx, '#if false [#include "0.typ"]\nReview now\nAfterwards', [[item('Review now'), item('Afterwards', 150)]], files)
  assert.equal(range(point(0, 0), point(0, 10)), null)
  expect(point(1, 0), point(1, 10), 'Afterwards')
})

test('nested repeats never turn a partial expansion into a source anchor', () => {
  const files = Array.from({ length: 6 }, (_, i) => ({
    key: `${i}.typ`, text: i === 5 ? 'Review now' : `#include "${i + 1}.typ"\n`.repeat(20),
  }))
  useDoc(ctx, '#if false [#include "0.typ"]\nReview now\nAfterwards', [[item('Review now'), item('Afterwards', 150)]], files)
  assert.equal(range(point(0, 0), point(0, 10)), null)
  expect(point(1, 0), point(1, 10), 'Afterwards')
})

test('a linked outline copy cannot disambiguate two competing source headings', () => {
  const src = '#outline()\n= Review now'
  const page = () => [[item('Review now', 100), item('Review now', 150)]]
  for (const suffix of ['', '\n#if false [= Review now]']) {
    useDoc(ctx, src + suffix, page())
    ctx.pvLinks[0].push({ dest: 'title', x0: 40, x1: 110, y0: 90, y1: 110 })
    assert.equal(range(point(0, 0), point(0, 10)), null)
    if (suffix) assert.equal(range(point(1, 0), point(1, 10)), null)
    else expect(point(1, 0), point(1, 10), 'Review now')
  }
})

test('a partially indexed page cannot be skipped across', () => {
  useDoc(ctx, 'First last', [[item('First')], [], [item('last')]])
  ctx.pvTextDone[1] = false
  assert.equal(range(point(0, 0), point(0, 4, 2)), null)
  const pick = { start: point(0, 0), end: point(0, 4, 2) }
  assert.equal(ctx.pvSelectedText(pick), null)
  ctx.pvTextDone[1] = true
  assert.equal(ctx.pvSelectedText(pick), 'First\nlast')
  expect(point(0, 0), point(0, 4, 2), 'First last')
})

test('copy joins discretionary hyphens but retains literal dashes', () => {
  useDoc(ctx, '', [[item('some\u00ad'), item('thing re-', 120), item('read', 140)]])
  assert.equal(ctx.pvSelectedText({ start: point(0, 0), end: point(2, 4) }), 'something re-\nread')
  useDoc(ctx, '', [[item('some\u00ad')], [item('thing')]])
  assert.equal(ctx.pvSelectedText({ start: point(0, 0), end: point(0, 5, 1) }), 'something')
})

test('a generated duplicate cannot borrow a literal anchor, but two literal occurrences stay distinct', () => {
  const copy = 'Review now'
  useDoc(ctx, '#let echo = [Review now]\n#echo\n\nReview now', [[item(copy), item(copy, 130)]])
  assert.equal(range(point(0, 0), point(0, 10)), null)
  expect(point(1, 0), point(1, 10), copy, '', ctx.smDocs[0].text.lastIndexOf(copy))
  const echo = '#let echo = [Echo am See]\n#echo\n\nEcho am See'
  useDoc(ctx, echo, [[item('Echo am See'), item('Echo am See', 130)]])
  assert.equal(range(point(0, 2), point(0, 7)), null)
  expect(point(1, 2), point(1, 7), 'ho am', '', echo.lastIndexOf('ho am'))
  expect(point(0, 0), point(1, 7), '#echo\n\nEcho am')
  assert.equal(range(point(0, 2), point(1, 7)), null)
  useDoc(ctx, '#let echo = [Echo am See]\nFirst\n\n#echo', [[item('First'), item('Echo am See', 130)]])
  expect(point(0, 1), point(1, 11), 'irst\n\n#echo')
  assert.equal(range(point(0, 1), point(1, 7)), null)
  const src = copy + '\n\n#pagebreak()\n\n' + copy
  useDoc(ctx, src, [[item(copy)], []])
  ctx.pvTextDone[1] = false
  assert.equal(range(point(0, 0), point(0, 10)), null)
  ctx.pvTexts[1] = [item(copy)]
  ctx.pvTextDone[1] = true
  expect(point(0, 0), point(0, 10), copy)
  expect(point(0, 0, 1), point(0, 10, 1), copy, '', src.lastIndexOf(copy))
})

test('a generated phrase between literal copies cannot borrow individual word anchors', () => {
  const src = '#let echo = [Review now]\nStart.\n\nReview now\n\n#echo\n\nMiddle.\n\nReview now'
  useDoc(ctx, src, [[item('Start.'), item('Review now', 120), item('Review now', 140), item('Middle.', 160), item('Review now', 180)]])
  expect(point(1, 0), point(1, 6), 'Review', '', src.indexOf('Review', src.indexOf('Start')))
  assert.equal(range(point(2, 0), point(2, 6)), null)
  assert.equal(range(point(2, 7), point(2, 10)), null)
  expect(point(4, 0), point(4, 10), 'Review now', '', src.lastIndexOf('Review now'))
})

test('a single generated word cannot take the anchor of an identical neighbour', () => {
  for (const body of ['Review\n\n#echo', '#echo\n\nReview']) {
    useDoc(ctx, '#let echo = [Review]\n' + body, [[item('Review'), item('Review', 130)]])
    const generated = body.startsWith('#') ? 0 : 1
    assert.equal(range(point(generated, 0), point(generated, 6)), null)
    expect(point(1 - generated, 0), point(1 - generated, 6), 'Review', '', ctx.smDocs[0].text.lastIndexOf('Review'))
  }
})

test('a sync hint in an unused file is not evidence for a comment or a tab switch', () => {
  useDoc(ctx, '#lorem(2)', [[item('Lorem ipsum')]], [{ key: 'scratch.typ', text: 'Lorem ipsum' }])
  assert.equal(range(point(0, 0), point(0, 11)), null)
  assert.equal(ctx.smResolve(ctx.smMap(), 0, 0)?.key, '')
})

test('generated words and link copies are not selectable source, including inside a range', () => {
  useDoc(ctx, 'Start #lorem(2) end.', [[item('Start Lorem ipsum end.')]])
  assert.equal(range(point(0, 6), point(0, 11)), null)
  assert.equal(range(point(0, 0), point(0, 22)), null)
  expect(point(0, 18), point(0, 22), 'end.')
  useDoc(ctx, '#outline()\n= Chapter', [[item('Chapter')]])
  ctx.pvLinks[0].push({ dest: 'chapter', x0: 40, x1: 100, y0: 90, y1: 110 })
  assert.equal(range(point(0, 0), point(0, 7)), null)
  useDoc(ctx, 'Start #sym.alpha end.', [[item('Start \u03b1 end.')]])
  assert.equal(range(point(0, 6), point(0, 7)), null)
  assert.equal(range(point(0, 0), point(0, 12)), null)
})

test('a stale source, invented punctuation and invalid or empty ranges fail closed', () => {
  useDoc(ctx, 'Start missing end.', [[item('Start end!')]])
  assert.equal(range(point(0, 0), point(0, 9)), null)
  assert.equal(range(point(0, 6), point(0, 10)), null)
  assert.equal(range(point(0, 9), point(0, 10)), null)
  for (const bad of [null, point(2, 0), point(0, 2, 1), point(0, -1), point(0, 11), point(0, 1.5)]) {
    assert.equal(range(bad, point(0, 5)), null)
    assert.equal(range(point(0, 0), bad), null)
  }
  assert.equal(range(point(0, 3), point(0, 3)), null)
  assert.equal(range(point(0, 4), point(0, 3)), null)
})
