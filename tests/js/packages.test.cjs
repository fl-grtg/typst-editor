const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const read = f => fs.readFileSync(f, 'utf8')
const completions = read('web/js/20-completions.js')
const source = completions.slice(completions.indexOf('function typstComplete'), completions.indexOf('function typstHover')) + read('web/js/features/packages.js')
let CMV
test.before(async () => { CMV = await import('../../vendor-cm.js') })

const LIST = [
  { name: 'tidy', description: 'Documentation, also with cetz', versions: ['0.4.3'] },
  { name: 'my-cetz', description: 'Mine', versions: ['1.0.0'] },
  { name: 'cetz-plot', description: 'Plots', versions: ['0.1.0'] },
  { name: 'cetz', description: 'Drawing', versions: ['0.10.0', '0.9.1', '0.9.0'], unsupported: ['0.10.0'] },
]

function setup(get = async () => LIST) {
  const calls = []
  const c = vm.createContext({
    window: {}, tplName: '', activeFile: '', tabName: () => '', bibKeys: [], fileRefs: () => ['local.typ'], typstStr: s => `"${s}"`,
    t: key => key, T_KW: [], T_SNIP: [], T_BLOCKED: new Set(['Str']), CMV, startCompletion: () => calls.push('list'), Date,
    api: (m, url) => { calls.push(url); return get() },
  })
  vm.runInContext(source, c)
  const at = (input, explicit = false) => {
    const pos = input.indexOf('|')
    const state = CMV.EditorState.create({ doc: input.replace('|', ''), extensions: CMV.typst_lezer() })
    return { result: c.typstComplete({ pos, explicit, state }), state }
  }
  const pick = async (input, label, explicit) => {
    const { result, state } = at(input, explicit), r = await result
    let text
    const view = { dispatch: tr => { const next = state.update(tr).state, h = next.selection.main.head; text = next.sliceDoc(0, h) + '|' + next.sliceDoc(h) } }
    r.options.find(o => o.label === label).apply(view, null, r.from, r.to)
    return text
  }
  const labels = async (input, explicit) => { const r = await at(input, explicit).result; return r && Array.from(r.options, o => o.label) }
  return { calls, pick, labels, at }
}

test('names match by prefix, word, part and description, and the list loads once', async () => {
  const { labels, calls, at } = setup()
  assert.deepEqual(calls, [])
  assert.deepEqual(await labels('#import "@preview/cetz|"'), ['cetz', 'cetz-plot', 'my-cetz', 'tidy'])
  assert.deepEqual(await labels('#import "@preview/|"'), ['tidy', 'my-cetz', 'cetz-plot', 'cetz'])
  assert.equal(at('#import "@preview/cetz|"').result.options[0].detail, 'Drawing') // later keys are answered at once
  assert.deepEqual(await labels('#import "@preview/nothing|"'), null)
  assert.deepEqual(await labels('#import "@pre|"'), ['@preview/'])
  assert.deepEqual(await labels('#import "@local/|"'), null)
  assert.deepEqual(await labels('#include "@|"'), null)
  assert.deepEqual(calls, ['/api/packages'])
})

test('versions come newest first, those for a newer Typst last', async () => {
  const { labels, at } = setup()
  assert.deepEqual(await labels('#import "@preview/cetz:|"'), ['0.9.1', '0.9.0', '0.10.0'])
  assert.equal(at('#import "@preview/cetz:|"').result.options[2].detail, 'editor.pkgNewerTypst')
  assert.deepEqual(await labels('#import "@preview/cetz:0.10|"'), ['0.10.0'])
  assert.deepEqual(await labels('#import "@preview/cetz:0.9.0|": x'), null) // complete: stay quiet
  assert.deepEqual(await labels('#import "@preview/cetz:0.9.0|": x', true), ['0.9.1', '0.9.0', '0.10.0'])
  assert.deepEqual(await labels('#import "@preview/unknown:|"'), null)
})

test('accepting a name asks for the version, accepting that ends behind the quote', async () => {
  const { pick, calls } = setup()
  assert.equal(await pick('#import "@|"', '@preview/'), '#import "@preview/|"')
  assert.equal(await pick('#import "@preview/ce|"', 'cetz'), '#import "@preview/cetz:|"')
  assert.equal(calls.filter(x => x === 'list').length, 2)
  assert.equal(await pick('#import "@preview/cetz:|"', '0.9.1'), '#import "@preview/cetz:0.9.1"|')
  assert.equal(await pick('#import "@preview/cetz:0.9|', '0.9.1'), '#import "@preview/cetz:0.9.1"|') // no closing quote yet
  assert.equal(await pick('#import "@preview/ce|tz:0.9.0": canvas', 'cetz-plot'), '#import "@preview/cetz-plot:|": canvas')
  assert.equal(await pick('#import "@preview/cetz:0.9.0|": canvas', '0.9.1', true), '#import "@preview/cetz:0.9.1"|: canvas')
})

test('an unclosed import keeps the text up to the next quote', async () => {
  const { pick } = setup()
  const rest = '\n\nImportant paragraph.\n\nShe said "hi" there'
  for (const [typed, label, expected] of [
    ['#import "@preview/ce|', 'cetz', '#import "@preview/cetz:|"'],
    ['#import "@preview/ce|tz:0.9.0', 'cetz', '#import "@preview/cetz:|"'],
    ['#import "@preview/ce| and more', 'cetz', '#import "@preview/cetz:|" and more'],
    ['#import "@preview/ce|: canvas', 'cetz', '#import "@preview/cetz:|": canvas'],
    ['#import "@preview/ce| with "quotes"', 'cetz', '#import "@preview/cetz:|" with "quotes"'],
    ['#import "@preview/cetz:0.9|', '0.9.1', '#import "@preview/cetz:0.9.1"|'],
    ['#import "@preview/cetz:0.|9.0 and more', '0.9.1', '#import "@preview/cetz:0.9.1"| and more'],
  ]) {
    assert.equal(await pick(typed + rest, label), expected + rest)
    if (!typed.includes('quotes')) assert.equal(await pick(typed, label), expected) // nor text at the end of the document
  }
})

test('without the list completion stays quiet and does not ask again for every key', async () => {
  const { labels, calls } = setup(() => Promise.reject(new Error('offline')))
  assert.equal(await labels('#import "@preview/c|"'), null)
  assert.equal(await labels('#import "@preview/ce|"'), null)
  assert.deepEqual(calls, ['/api/packages'])
})
