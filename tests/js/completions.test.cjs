const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const source = fs.readFileSync('web/js/20-completions.js', 'utf8')
const complete = source.slice(source.indexOf('function typstComplete'), source.indexOf('function typstHover'))
let CMV
test.before(async () => { CMV = await import('../../vendor-cm.js') })

function completionContext(bibKeys, parser, fonts = []) {
  const c = vm.createContext({
    window: {}, tplName: '', activeFile: '', tabName: () => '', bibKeys, mediaNames: [], getT: () => '',
    fileRefs: () => [], availableFonts: () => fonts, typstStr: s => '"' + s.replace(/[\\"]/g, '\\$&') + '"', t: key => key, T_KW: [], T_SNIP: [], T_BLOCKED: new Set(['LineComment', 'BlockComment', 'Raw', 'Str', 'Label', 'Ref']),
    CMV: parser ? { syntaxTree: parser.parse } : CMV, typstBuiltinSignatures: undefined,
  })
  vm.runInContext(complete, c)
  return c
}

function editor(text, pos = text.length) {
  return {
    pos,
    explicit: false,
    state: CMV.EditorState.create({ doc: text, extensions: CMV.typst_lezer() }),
    matchBefore: () => null,
  }
}

test('positional gaps stay quiet in math and incomplete calls, but named options continue', () => {
  const c = completionContext([])
  for (const [source, quiet] of [
    ['$mat(a,|)$', true], ['#grid([A], [B], |', true], ['#grid([A], /* next */ |', true],
    ['$mat(delim: "[", |)$', false], ['#set text(size: 12pt, |', false], ['#grid([A], al|)', false],
  ]) {
    const { state, pos } = editor(source.replace('|', ''), source.indexOf('|'))
    assert.equal(c.afterPositionalComma(state, pos), quiet, source)
  }
})

test('paths rank relevant files before the limit, replace the suffix, and ignore raw text', () => {
  const c = completionContext([])
  c.fileRefs = () => [...Array.from({ length: 60 }, (_, i) => `plot-${i}.typ`), 'plots/plot.svg', 'plots/plot.svg']
  const result = c.typstComplete(editor('#image( "plot-old.png")', 13))
  assert.equal(result.options[0].label, 'plots/plot.svg')
  assert.equal(result.to, 22)
  assert.equal(c.typstComplete(editor('#image("plsvg')).options.length, 1)
  assert.equal(c.typstComplete(editor('// #image("pl')), null)
  assert.equal(c.typstComplete(editor('`#image("pl`', 11)), null)
})

test('ref suggests definitions only, not other references, comments or raw examples', () => {
  const c = completionContext([])
  const result = c.typstComplete(editor('<real> ` <raw> ` #ref(<missing>) // <comment>\n#ref( <'))
  assert.deepEqual(Array.from(result.options, o => o.label), ['<real>'])
})

test('@ offers bibliography keys alongside the vendor document labels', () => {
  const c = completionContext(['smith2020', 'doe2021'])
  const result = c.typstComplete(editor('@'))
  assert.equal(result.from, 1)
  assert.deepEqual(Array.from(result.options, o => o.label), ['smith2020', 'doe2021'])
  assert.deepEqual(Array.from(result.options, o => [o.type, o.detail]), [['citation', 'editor.citation'], ['citation', 'editor.citation']])
  assert.equal(c.typstComplete(editor('@doe')).options[0].label, 'doe2021')
})

test('@ stays quiet without bibliography keys or inside comments', () => {
  assert.equal(completionContext([]).typstComplete(editor('@')), null)
  const tree = text => ({ resolveInner: () => ({ name: text, parent: null }) })
  assert.equal(completionContext(['smith2020'], { parse: () => tree('LineComment') }).typstComplete(editor('// @')), null)
})

test('completing inside a path or label replaces only that token', () => {
  const c = completionContext(['smith2020'])
  c.fileRefs = () => ['intro.typ', 'img.png']
  for (const [input, expected] of [
    ['#include |"old.typ"', '#include "intro.typ"'],
    ['#include in|tro.typ', '#include "intro.typ"'],
    ['#include "in|tro #draft notes.typ"', '#include "intro.typ"'],
    ['#image("im|age #draft notes.png", width: 1cm)', '#image("img.png", width: 1cm)'],
    ['#include "in|tro.typ // "draft"', '#include "intro.typ" // "draft"'],
    ['#include "in|tro.typ #text("hi")', '#include "intro.typ" #text("hi")'],
    ['#include "in|tro.typ #text( "hi")', '#include "intro.typ" #text( "hi")'],
    ['#include "in|tro.typ #text(fill: red, "hi")', '#include "intro.typ" #text(fill: red, "hi")'],
    ['#include "in|tro.typ #let x = "foo"', '#include "intro.typ" #let x = "foo"'],
    ['#import "in|tro.typ/* "draft" */', '#import "intro.typ"/* "draft" */'],
    ['#image("im|) #text("hi")', '#image("img.png") #text("hi")'],
    ['#image("im|age.png) // " draft"', '#image("img.png") // " draft"'],
    ['#image("im|age, draft.png")', '#image("img.png")'],
    ['#image("im|age, draft.png" width: 1cm)', '#image("img.png" width: 1cm)'],
    ['#image("im|, "alt")', '#image("img.png", "alt")'],
    ['#image("im|, alt: "")', '#image("img.png", alt: "")'],
    ['#image("im| old.png", width: 1cm)', '#image("img.png", width: 1cm)'],
    ['#include "in|\n\nText.\n\nShe said "hi"', '#include "intro.typ"\n\nText.\n\nShe said "hi"'],
    ['#include "in|tro.typ and more\nText "hi"', '#include "intro.typ" and more\nText "hi"'],
    ['#include "in|tro.typ and more', '#include "intro.typ" and more'],
    ['#image("im|age.png, width: 1cm)\nText "hi"', '#image("img.png", width: 1cm)\nText "hi"'],
    ['<quellen>\n#ref(<que|llen>)', '<quellen>\n#ref(<quellen>)'],
    ['#cite(<sm|ith>)', '#cite(<smith2020>)'],
  ]) {
    const text = input.replace('|', '')
    const { from, to, options } = c.typstComplete(editor(text, input.indexOf('|')))
    assert.equal(text.slice(0, from) + (options[0].apply || options[0].label) + text.slice(to), expected)
  }
})

test('accepting a citation or a document label replaces the marker without its sentence punctuation', () => {
  const filter = vm.runInNewContext(source.slice(source.indexOf('const replaceReference'), source.indexOf('const afterTypstGroup')) + '\nreplaceReference', { CMV })
  for (const [input, value] of [['sm|ith', 'smith2020'], ['que|lln', 'quellen'], ['|old', 'new']]) {
    const doc = `See @${input}. Next.`
    const head = doc.indexOf('|')
    const state = CMV.EditorState.create({ doc: doc.replace('|', ''), selection: { anchor: head }, extensions: [CMV.typst_lezer(), filter] })
    const tr = state.update({ changes: { from: 5, to: head, insert: value }, userEvent: 'input.complete' })
    assert.equal(tr.newDoc.toString(), `See @${value}. Next.`)
  }
})

test('#cite(< completes a label and consumes an existing closing angle bracket', () => {
  const c = completionContext(['smith2020'])
  const result = c.typstComplete(editor('#cite(<smi'))
  assert.equal(result.from, 7)
  assert.equal(result.options[0].label, 'smith2020')
  assert.equal(result.options[0].type, 'citation')
  assert.equal(result.options[0].detail, 'editor.citation')

  assert.equal(result.options[0].apply, 'smith2020>')
})

test('#cite(" does not offer bibliography keys for the invalid string form', () => {
  assert.equal(completionContext(['smith2020']).typstComplete(editor('#cite("smi')), null)
})

const SAMPLE_FONTS = [
  { family: 'Acme Sans', source: 'project' },
  { family: 'Inter', source: 'server' },
  { family: 'Libertinus Serif', source: 'builtin' },
  { family: 'DejaVu Sans Mono', source: 'builtin' },
]

test('font completion covers #set text, #text, bare set text, and auto-quotes', () => {
  const c = completionContext([], undefined, SAMPLE_FONTS)
  // Quoted inside #set text(font: "...")
  const r1 = c.typstComplete(editor('#set text(font: "'))
  assert.equal(r1.from, 16)
  assert.deepEqual([...r1.options.map(o => o.label)], ['Acme Sans', 'Inter', 'DejaVu Sans Mono', 'Libertinus Serif'])
  assert.equal(r1.options[0].detail, 'editor.fontProject')
  assert.equal(r1.options[1].detail, 'editor.fontServer')

  // Apply consumes existing closing quote from closeBrackets
  const changes = []
  const view = { state: { sliceDoc: (f, t) => '#set text(font: "Int")'.slice(f, t) }, dispatch: tr => changes.push(tr) }
  const r2 = c.typstComplete(editor('#set text(font: "Int'))
  assert.equal(r2.from, 16)
  assert.equal(r2.options[0].label, 'Inter')
  r2.options[0].apply(view, r2.options[0], r2.from, 20)
  assert.deepEqual(JSON.parse(JSON.stringify(changes[0])), { changes: { from: 16, to: 21, insert: '"Inter"' }, selection: { anchor: 23 }, userEvent: 'input.complete' })

  // Unquoted after font: auto-quotes
  const r3 = c.typstComplete(editor('#text(12pt, font: Acm'))
  assert.equal(r3.from, 18)
  assert.equal(r3.options[0].label, 'Acme Sans')

  // German / typographic opening quotes (keyboard autocorrect) complete and normalize to straight quotes
  const r5 = c.typstComplete(editor('#set text(font: „Int'))
  assert.equal(r5.from, 16)
  assert.equal(r5.options[0].label, 'Inter')
  const smart = []
  r5.options[0].apply({ state: { sliceDoc: (f, t) => '#set text(font: „Int“)'.slice(f, t) }, dispatch: tr => smart.push(tr) }, r5.options[0], r5.from, 20)
  assert.deepEqual(JSON.parse(JSON.stringify(smart[0].changes)), { from: 16, to: 21, insert: '"Inter"' })
  assert.equal(c.typstComplete(editor('#set text(font: ("Inter", „')).options.some(o => o.label === 'Inter'), false)

  // Bare set text inside #show rule
  const r4 = c.typstComplete(editor('#show raw: set text(font: "Deja'))
  assert.equal(r4.options[0].label, 'DejaVu Sans Mono')
})

test('font completion supports fallback arrays and dictionary forms, deduplicating used fonts', () => {
  const c = completionContext([], undefined, SAMPLE_FONTS)
  const r1 = c.typstComplete(editor('#set text(font: ("Inter", "'))
  assert.equal(r1.options.some(o => o.label === 'Inter'), false)
  assert.equal(r1.options.some(o => o.label === 'Libertinus Serif'), true)

  const r2 = c.typstComplete(editor('#set text(font: (name: "Acm'))
  assert.equal(r2.options[0].label, 'Acme Sans')

  const r3 = c.typstComplete(editor('#set text(font: ((name: "Inter", covers: "latin-in-cjk"), (name: "'))
  assert.equal(r3.options.some(o => o.label === 'Inter'), false)
  assert.equal(r3.options.some(o => o.label === 'Acme Sans'), true)

  // Stays quiet in covers:, other params, other functions, and comments/raw
  assert.equal(c.typstComplete(editor('#set text(font: (name: "Inter", covers: "')), null)
  assert.equal(c.typstComplete(editor('#set text(font: "Inter", fill: "')), null)
  assert.equal(c.typstComplete(editor('#my_text(font: "')), null)
  const tree = name => ({ resolveInner: () => ({ name, parent: null }) })
  assert.equal(completionContext([], { parse: () => tree('LineComment') }, SAMPLE_FONTS).typstComplete(editor('// #set text(font: "')), null)
  assert.equal(completionContext([], { parse: () => tree('Raw') }, SAMPLE_FONTS).typstComplete(editor('`#set text(font: "`')), null)
})
