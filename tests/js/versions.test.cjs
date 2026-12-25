const assert = require('node:assert/strict')
const { test } = require('node:test')
const { readFileSync } = require('node:fs')
const vm = require('node:vm')
const history = readFileSync('web/js/84-history.js', 'utf8')

function setup(extra = {}) {
  const c = vm.createContext({ svgI: d => d, t: (key, p) => key + (p ? JSON.stringify(p) : ''), document: { addEventListener() {} }, ...extra })
  vm.runInContext(history.slice(history.indexOf('const ICO_SLIDERS'), history.indexOf('const ICO_EYE')), c)
  return c
}

test('unnamed versions use their kind when available', () => {
  const c = setup()
  assert.equal(c.versionName({ label: '' }), 'history.version')
  assert.equal(c.versionName({ kind: 'auto' }), 'history.autoVersion')
  assert.equal(c.versionName({ kind: 'manual' }), 'history.manualVersion')
  assert.equal(c.versionName({ label: 'Draft 1' }), 'Draft 1')
  assert.equal(c.versionName({ label: 'Before restore' }), 'history.autoRestore')
})

test('version metadata omits redundant kinds and empty editor lists', () => {
  const c = setup()
  const at = '2026-11-26T13:05:00+00:00'
  const info = s => Object.fromEntries(c.versionInfo(s, { git: true, remote: true }))
  const auto = info({ label: '', kind: 'auto', created_at: at, editors: 'alice,bob', commit_hash: '0123456789abcdef', pushed: false })
  assert.equal(auto['history.infoKind'], undefined)
  assert.equal(auto['history.infoEditors'], 'alice, bob')
  assert.equal(auto['history.infoCommit'], '0123456 · history.notPushed')
  const manual = info({ label: 'Draft', kind: 'manual', created_at: at, editors: '', commit_hash: '' })
  assert.equal(manual['history.infoKind'], 'history.kindManual')
  assert.equal(manual['history.infoEditors'], undefined)
  assert.equal(manual['history.infoCommit'], 'history.notCommitted')
  const doc = info({ label: '', created_at: at })  // document versions: no kind, editors or commit
  assert.deepEqual(doc, {})
})

test('the hover card waits 500 ms on the same version before showing', () => {
  const cards = [], hist = { style: { display: '' }, getBoundingClientRect: () => ({ left: 400 }) }
  let timer = null, seq = 0
  const el = (tag, cls, text = '') => {
    const n = { textContent: text, style: {}, children: [], offsetWidth: 120, offsetHeight: 40, setAttribute() {}, append(...xs) { this.children.push(...xs) } }
    n.remove = () => { const i = cards.indexOf(n); if (i >= 0) cards.splice(i, 1) }
    return n
  }
  const c = setup({
    $: () => hist, el, innerWidth: 1024, innerHeight: 768,
    layRect: node => node.getBoundingClientRect(), layW: () => 1024, layH: () => 768,
    document: { documentElement: { lang: 'en' }, addEventListener() {}, body: { appendChild: x => (cards.push(x), x) } },
    setTimeout: (fn, ms) => (timer = { id: ++seq, fn, ms }).id,
    clearTimeout: id => { if (timer?.id === id) timer = null },
  })
  const row = () => ({ isConnected: true, getBoundingClientRect: () => ({ left: 40, top: 20, bottom: 40 }) })
  const at = '2026-11-26T13:05:00+00:00', git = { git: false, remote: false }, a = row(), b = row()
  c.queueVerCard(a, { label: 'A', created_at: at }, git)
  assert.equal(cards.length, 0)
  assert.equal(timer.ms, 500)
  c.hideVerCard()
  assert.equal(timer, null)
  c.queueVerCard(a, { label: 'A', created_at: at }, git)
  const first = timer.id
  c.queueVerCard(b, { label: 'B', created_at: at }, git)
  assert.notEqual(timer.id, first)
  timer.fn()
  assert.equal(cards[0].children[0].textContent, 'B')
  hist.style.display = 'none'; c.queueVerCard(b, { label: 'B', created_at: at }, git); timer.fn()
  assert.equal(cards.length, 0)
  hist.style.display = ''; b.isConnected = false; c.queueVerCard(b, { label: 'B', created_at: at }, git); timer.fn()
  assert.equal(cards.length, 0)
})

test('version popover fetches and renders all entries before opening in one step', async () => {
  const events = []
  let finish
  const mk = (tag, cls = '', text = '') => ({
    tag, cls, textContent: text, children: [], dataset: {}, style: {},
    scrollTop: 0, scrollHeight: 0, clientHeight: 0,
    classList: { add() {}, toggle() {} },
    setAttribute() {},
    append(...xs) { this.children.push(...xs) },
    appendChild(x) { this.children.push(x); return x },
    replaceChildren(...xs) { this.children = xs; events.push(['replace', xs.reduce((n, x) => n + (x.children ? x.children.length : 1), 0)]) },
    get childElementCount() { return this.children.length },
  })
  const histPop = mk('div'), histBtn = mk('button')
  histPop.style.display = 'none'
  const c = vm.createContext({
    $: id => ({ histPop, histBtn }[id]),
    window: { matchMedia: () => ({ matches: false }) },
    el: mk,
    icoBtn: (cls) => mk('button', cls),
    svgI: d => d,
    ICO_MORE: '', ICO_X: '', ICO_PLUS: '',
    t: k => k,
    user: 'me', docId: 'd1', docProject: 'p1', docRole: 'owner', openN: 1,
    projects: [{ id: 'p1', role: 'owner' }],
    document: { addEventListener() {}, createDocumentFragment: () => mk('frag') },
    hidePops: () => events.push(['hidePops']),
    closePop: () => {},
    clearTimeout: () => {},
    showPop: id => { events.push(['showPop', id, histPop.children.length]); histPop.style.display = histPop.style.display === 'none' ? '' : 'none'; return histPop.style.display === '' },
    api: () => new Promise(r => { finish = r }),
  })
  vm.runInContext(history, c)
  histBtn.onclick({ stopPropagation() {} })
  assert.equal(histPop.style.display, 'none')
  assert.deepEqual(events, [['hidePops']])
  finish({ snapshots: [{ id: 's1', label: 'v1', created_at: '2026-11-26T13:05:00+00:00' }], git: false, remote: false })
  await new Promise(r => setImmediate(r))
  assert.equal(histPop.style.display, '')
  assert.deepEqual(events, [['hidePops'], ['replace', 2], ['showPop', 'histPop', 1]])

  // Second click while loading cancels the pending open without starting another request
  histPop.style.display = 'none'; events.length = 0; finish = null
  histBtn.onclick({ stopPropagation() {} })
  const pending = finish
  histBtn.onclick({ stopPropagation() {} })
  pending({ snapshots: [], git: false, remote: false })
  await new Promise(r => setImmediate(r))
  assert.equal(histPop.style.display, 'none')
  assert.deepEqual(events, [['hidePops']])

  // A refresh superseding an in-flight open still opens the popover
  events.length = 0; finish = null
  histBtn.onclick({ stopPropagation() {} })
  const first = finish
  c.renderHist()
  const second = finish
  first({ snapshots: [], git: false, remote: false })
  second({ snapshots: [{ id: 's2', label: 'v2', created_at: '2026-11-26T13:05:00+00:00' }], git: false, remote: false })
  await new Promise(r => setImmediate(r))
  assert.equal(histPop.style.display, '')
  assert.deepEqual(events, [['hidePops'], ['replace', 2], ['showPop', 'histPop', 1]])
})
