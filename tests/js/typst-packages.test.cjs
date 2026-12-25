const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const { gzipSync } = require('node:zlib')

const read = path => fs.readFileSync(path, 'utf8')
const FIXTURES = 'tests/js/fixtures/packages/'
const indexSrc = read('web/js/features/typst-index.js'), pkgSrc = read('web/js/features/typst-packages.js')
const intelSrc = read('web/js/features/typst-intel.js'), setupSrc = read('web/js/10-cm-setup.js'), compSrc = read('web/js/20-completions.js')
const bibRef = read('web/js/80-files-images.js').match(/const bibRef = [\s\S]*?\.join\('\/'\)/)[0]

let CMV
test.before(async () => { CMV = await import('../../vendor-cm.js') })

const field = (text, size) => Buffer.from(text.padEnd(size, '\0'))
function tar(files) {
  const parts = []
  const add = (name, body, type = '0') => {
    const data = Buffer.from(body)
    const head = Buffer.concat([field(name, 100), field('', 24), field(data.length.toString(8), 32), field(type, 1), field('', 355)])
    parts.push(head, data, Buffer.alloc((512 - data.length % 512) % 512))
  }
  for (const [name, body] of Object.entries(files)) {
    if (name.length > 100) add('././@LongLink', name + '\0', 'L')
    add(name.slice(0, 100), body)
  }
  return gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]))
}
function fixture(name, changes = {}) {
  const files = {}
  for (const path of fs.readdirSync(FIXTURES + name, { recursive: true })) {
    const full = FIXTURES + name + '/' + path
    if (fs.statSync(full).isFile()) files[path.replaceAll('\\', '/')] = read(full)
  }
  return tar({ ...files, ...changes })
}
const manifest = '[package]\nname = "x"\nversion = "1.0.0"\nentrypoint = "lib.typ"\n'

// Runs the worker's own source with a fake registry: { "name-version": archive | status }.
function worker(registry, max = {}) {
  const outer = vm.createContext({ docFolder: '' })
  vm.runInContext(bibRef + '\n' + indexSrc + '\n' + pkgSrc, outer)
  const answers = new Map(), asked = []
  const ctx = vm.createContext({
    bundle: CMV, DecompressionStream, TextDecoder, Uint8Array,
    postMessage: d => answers.get(d.spec)(d),
    fetch: async url => {
      const name = url.replace('.tar.gz', ''), body = registry[name] ?? 404
      asked.push(name)
      return typeof body === 'number' ? new Response('', { status: body }) : new Response(body, { headers: { 'content-length': String(body.length) } })
    },
  })
  vm.runInContext(vm.runInContext('typstPkgSource()', outer).replace('import(data.bundle)', 'Promise.resolve(bundle)'), ctx)
  const limits = { ...vm.runInContext('TYPST_PKG_MAX', outer), ...max }
  const ask = spec => new Promise(done => { answers.set(spec, done); ctx.onmessage({ data: { spec, base: '', max: limits } }) })
  return { ask, asked }
}
const names = map => [...map.keys()].sort()
const plain = v => JSON.parse(JSON.stringify(v))

test('a package offers its real exports with parameters and doc comments', async () => {
  const { ask, asked } = worker({ 'shapes-1.2.0': fixture('shapes-1.2.0'), 'base-0.1.0': fixture('base-0.1.0') })
  const { exports } = await ask('@preview/shapes:1.2.0')
  assert.deepEqual(names(exports), ['_internal', 'base', 'canvas', 'colors', 'draw', 'frame', 'half-canvas', 'north', 'note', 'paint', 'plain', 'south-pole', 'version'])
  assert.deepEqual(names(exports.get('draw').members), ['circle', 'line', 'rect', 'remark'])
  assert.deepEqual(asked, ['shapes-1.2.0', 'base-0.1.0'])

  const canvas = exports.get('canvas')
  assert.equal(canvas.doc, 'Draws every shape of the body.')
  assert.equal(canvas.signature, '(body, length: 1cm)')
  assert.deepEqual(plain(canvas.params.map(p => [p.name, p.types, p.doc])), [['body', 'array | none', 'The code to run.'], ['length', 'length', 'Length of one unit.']])
  assert.equal(exports.get('half-canvas').signature, '(body, length: 0.5cm)')

  const circle = exports.get('draw').members.get('circle')
  assert.equal(circle.signature, '(..points, name: none)')
  assert.match(circle.doc, /^Draws a circle, see the manual\.\n<img src=x onerror=alert\(1\)>/)
  const [points, name, radius] = circle.params
  assert.equal(points.doc, 'Center of the circle. Two points also set the radius.')
  assert.equal(name.types, 'none | str')
  assert.deepEqual([radius.name, radius.named, radius.defaultVal, radius.types], ['radius', true, '1', 'number']) // collected by ..points
  assert.equal(exports.get('paint').signature, circle.signature)
  assert.equal(exports.get('draw').members.get('rect').signature, '(a, b, radius: 0pt)')
  assert.equal(exports.get('draw').members.get('line').signature, '(from, to, stroke: black)')
  assert.equal(exports.get('plain').signature, '(it)')
  assert.equal(exports.get('note').doc, 'Puts text into a note.')
  assert.equal(exports.get('frame').def.file.package, '@preview/base:0.1.0')
  assert.equal(JSON.stringify([...exports.values()]).includes('hidden'), false)
})

test('broken, cyclic and oversized packages give what can be read, or nothing', async () => {
  const deep = 'folder/'.repeat(16) + 'deep.typ'
  const { ask } = worker({
    'cycle-1.0.0': tar({ 'typst.toml': manifest, 'lib.typ': '#import "b.typ": *\n#let a(x) = x\n#import "@preview/cycle:1.0.0" as me', 'b.typ': '#import "lib.typ" as lib\n#import "b.typ": *\n#let b(y) = y' }),
    'broken-1.0.0': tar({ 'typst.toml': manifest, 'lib.typ': '#import "none.typ": gone, lost\n#import "@preview/absent:1.0.0": *\n#let good(x: 1) = x\n#let bad( = {\n' }),
    'long-1.0.0': tar({ 'typst.toml': manifest, 'lib.typ': `#import "${deep}": far`, [deep]: '#let far(z) = z' }),
    'large-1.0.0': tar({ 'typst.toml': manifest, 'lib.typ': '#import "big.typ": *\n#let small(x) = x', 'big.typ': '#let big(x) = x\n' + '// filler\n'.repeat(500) }),
    'binary-1.0.0': tar({ 'typst.toml': manifest, 'lib.typ': '#let a = 1', 'font.otf': '0'.repeat(50000) }),
    'wide-1.0.0': tar({ 'typst.toml': manifest, 'lib.typ': `#let wide(${'x'.repeat(3000)}: 1, b: "${'y'.repeat(500)}") = 1` }),
    'nomain-1.0.0': tar({ 'typst.toml': '[package]\n' }),
    'garbage-1.0.0': Buffer.from('not an archive'),
    'busy-1.0.0': 429,
    'needs-1.0.0': tar({ 'typst.toml': manifest, 'lib.typ': '#import "@preview/busy:1.0.0": *' }),
  }, { file: 4000, unpacked: 40000 })
  const get = name => ask(`@preview/${name}:1.0.0`)
  const cycle = (await get('cycle')).exports
  assert.ok(cycle.get('a').signature && cycle.get('b').signature)
  const broken = (await get('broken')).exports
  assert.equal(broken.get('good').signature, '(x: 1)')
  assert.ok(broken.has('gone') && !broken.get('gone'))
  assert.equal((await get('long')).exports.get('far').signature, '(z)')
  assert.deepEqual(names((await get('large')).exports), ['small'])
  const wide = (await get('wide')).exports.get('wide')
  assert.ok(JSON.stringify(wide).length < 3000)
  assert.equal((await get('nomain')).exports, null)
  assert.equal((await get('absent')).exports, null)
  for (const name of ['garbage', 'busy', 'needs', 'binary']) assert.equal((await get(name)).failed, true, name) // asked again later
})

test('a failed download is asked for again', async () => {
  const registry = { 'needs-1.0.0': tar({ 'typst.toml': manifest, 'lib.typ': '#import "@preview/late:1.0.0": *' }), 'late-1.0.0': 502 }
  const { ask } = worker(registry)
  assert.equal((await ask('@preview/needs:1.0.0')).failed, true)
  registry['late-1.0.0'] = tar({ 'typst.toml': manifest, 'lib.typ': '#let late(x) = x' })
  assert.equal((await ask('@preview/needs:1.0.0')).exports.get('late').signature, '(x)')
})

async function editor(files = {}, packages = ['shapes-1.2.0', 'base-0.1.0']) {
  const { ask } = worker(Object.fromEntries(packages.map(p => [p, fixture(p)])))
  const loaded = new Map([['@preview/shapes:1.2.0', (await ask('@preview/shapes:1.2.0')).exports]])
  const ctx = vm.createContext({
    CMV, ...CMV, console, tplName: '', docId: 'd', docFolder: '', activeFile: '', docTitle: 'Doc', window: { __booted: true, navAvailable: () => true },
    tabName: () => 'doc.typ', lastFiles: Object.keys(files).map(path => ({ path })), bibReadSource: p => files[p] || null, bibKeys: [], fileRefs: () => [],
    splitEntryPath: p => ({ dir: p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '' }), t: k => k, refTo: p => p, typstStr: s => JSON.stringify(s), availableFonts: () => [],
    typstPackage: spec => loaded.get(spec) || null, typstPkgLoads: () => null,
  })
  const cut = (a, b) => compSrc.slice(compSrc.indexOf(a), compSrc.indexOf(b))
  vm.runInContext([bibRef, setupSrc, cut('const T_KW =', '// Continue a list of named'), cut('function matchFontContext', 'function typstHover'), cut('function emptyTypstArgument', '// On navigation only'), indexSrc, intelSrc].join('\n'), ctx)
  const support = CMV.typst_lezer()
  const at = text => { // | marks the cursor
    const pos = text.indexOf('|'), state = CMV.EditorState.create({ doc: text.replace('|', ''), extensions: support })
    CMV.syntaxTree(state)
    return { state, pos }
  }
  const [builtin] = CMV.EditorState.create({ extensions: support.language }).languageDataAt('autocomplete', 0)
  return {
    ctx, at,
    complete(text, explicit = true) {
      const { state, pos } = at(text)
      const matchBefore = re => { // like CodeMirror's CompletionContext, which the bundle does not export
        const line = state.doc.lineAt(pos), text = line.text.slice(0, pos - line.from), m = text.match(new RegExp(`(?:${re.source})$`, re.flags))
        return m && { from: pos - m[0].length, to: pos, text: m[0] }
      }
      const c = { state, pos, explicit, matchBefore }
      const results = [ctx.typstComplete(c), ctx.typstUnshadow(c, builtin(c))].filter(Boolean)
      return results.flatMap(r => r.options.map(o => ({ ...o, from: r.from })))
    },
    signature(text) {
      const { state, pos } = at(text), call = ctx.typstCallAt(state, pos)
      return call && ctx.typstResolveSignature(state, pos, call.name, call.math)
    },
  }
}
const P = '"@preview/shapes:1.2.0"'
const find = (options, label) => options.filter(o => o.label === label)

test('completion offers package names for every form of import', async () => {
  const { complete } = await editor()
  const is = (text, label, detail) => {
    const found = find(complete(text), label)
    assert.equal(found.length, 1, `${text} -> ${label}: ${found.length}`)
    if (detail) assert.ok(found[0].detail.includes(detail), found[0].detail)
  }
  is(`#import ${P}: ca|`, 'canvas', '(body, length: 1cm)')
  is(`#import ${P}: canvas, dr|`, 'draw')
  is(`#import ${P}: (canvas,\n  half|`, 'half-canvas')
  is(`#{ import ${P}: ca| }`, 'canvas')
  is(`#import ${P}: *\n#can|`, '#canvas')
  is(`#import ${P}: *\n#sou|`, '#south-pole')
  is(`#import ${P}: canvas as sheet\n#she|`, '#sheet', '(body, length: 1cm)')
  is(`#import ${P} as s\n#s.dr|`, 'draw')
  is(`#import ${P} as s\n#s.draw.ci|`, 'circle', '..points')
  is(`#import ${P}\n#shapes.draw.|`, 'circle')
  is(`#import ${P}\n#sha|`, '#shapes')
  is(`#import ${P}: canvas, draw\n#canvas({ draw.re| })`, 'rect')
  is(`#import ${P}: canvas, draw\n#canvas({\n  import draw: ci|\n})`, 'circle')
  is(`#import ${P} as s\n#s.canvas({\n  import s.draw: *\n  cir|\n})`, 'circle', '..points')
  is(`#import ${P} as s\n#import s.draw: rect as box2\n#bo|`, '#box2', '(a, b, radius: 0pt)')
  is(`#import ${P}: *\n$ no| $`, 'note')
  const inText = complete(`#import ${P}: *\nplain can|`, false)
  assert.equal(inText.length, 0)
})

test('completion offers the named parameters with defaults and docs', async () => {
  const { complete } = await editor()
  const [length] = find(complete(`#import ${P}: canvas\n#canvas(le|)`), 'length')
  assert.equal(length.detail, 'length = 1cm')
  assert.equal(length.info, 'Length of one unit.')
  const circle = complete(`#import ${P}: draw\n#draw.circle((0, 0), |)`)
  assert.deepEqual(circle.filter(o => o.type === 'property').map(o => o.label), ['name', 'radius']) // not those of the built-in
  assert.equal(find(complete(`#import ${P}: draw\n#draw.circle(name: "a", na|)`), 'name').length, 0)
  assert.ok(find(complete(`#import ${P}: canvas\n#show: canvas.with(le|)`), 'length').some(o => o.type === 'property'))
})

test('signatures and shadowing: the nearest definition wins', async () => {
  const { signature, complete } = await editor({ 'own.typ': '/// Own circle\n/// - size (length): How large\n#let circle(size: 1pt) = size\n#import "@preview/shapes:1.2.0": draw' })
  const params = text => plain(signature(text)?.params.map(p => p.name))
  assert.deepEqual(params(`#import ${P}: draw\n#{ import draw: *\n circle(|) }`), ['points', 'name', 'radius'])
  assert.ok(params(`#import ${P}: draw\n#circle(|)`).includes('fill')) // not imported here: the built-in
  assert.deepEqual(params(`#import ${P}: draw\n#import draw: circle\n#let circle(mine) = mine\n#circle(|)`), ['mine'])
  assert.deepEqual(params(`#let circle(mine) = mine\n#import ${P}: draw\n#import draw: *\n#circle(|)`), ['points', 'name', 'radius'])
  assert.equal(signature(`#let f(circle) = { circle(|) }`), null)
  assert.equal(signature(`#import "@preview/unknown:1.0.0": circle\n#circle(|)`), null)
  assert.deepEqual(params(`#import ${P}: note\n$ note(|) $`), ['title', 'body'])
  assert.equal(signature(`#import ${P}: canvas\n#canvas({ let x = 1; | })`), null) // a statement, not an argument
  // the project's own files take the same path
  const own = signature('#import "own.typ": circle\n#circle(|)')
  assert.deepEqual([own.doc, own.params[0].types, own.params[0].doc], ['Own circle', 'length', 'How large'])
  assert.deepEqual(params('#import "own.typ" as own\n#own.draw.rect(|)'), ['a', 'b', 'radius'])
  // built-ins of the same name disappear only where they are hidden
  const both = complete(`#import ${P}: draw\n#{ import draw: *\n cir| }`).filter(o => /^#?circle$/.test(o.label))
  assert.equal(both.length, 1)
  assert.match(both[0].detail, /shapes/)
  assert.equal(find(complete('#{ cir| }'), 'circle').length, 1)
})

test('the scope index reads the same names as the full index and skips the rest of a long text', async () => {
  const { ctx } = await editor()
  const text = '#import "lib.typ": badge\n#let one(x) = x\n#let (two, three) = (1, 2)\n' + '= Title\nSome *text* with $x^2$ and #[content].\n\n'.repeat(4000)
    + '#let four = { let hidden = 1; hidden }\n#[ #let five = 5\n '
  const doc = { doc_id: 'd', text }, lib = { path: 'lib.typ', text: '#let badge(n) = n' }
  const lean = ctx.typstIndex([doc, lib], doc, text.length, true)
  const full = ctx.typstIndex([doc, lib], doc, text.length)
  assert.deepEqual(names(lean.visible), names(full.visible))
  assert.deepEqual(names(lean.visible), ['badge', 'five', 'four', 'one', 'three', 'two'])
  assert.equal(lean.headings.length, 0)
})

test('packages load once, wait after a failure and stop asking for missing ones', async () => {
  let now = 1e6, online = true
  const sent = [], timers = []
  const ctx = vm.createContext({
    docFolder: '', PKG_PAUSE: 15000, location: { origin: '' }, pkgUrl: () => '/p/', Date: { now: () => now },
    navigator: { get onLine() { return online } }, DecompressionStream, Blob, URL: { createObjectURL: () => 'blob:', revokeObjectURL() {} },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length }, clearTimeout: id => { if (id) timers[id - 1].fn = () => {} },
    Worker: class { constructor() { ctx.worker = this; this.alive = true } postMessage(d) { sent.push(d.spec) } terminate() { this.alive = false } },
  })
  vm.runInContext([bibRef, indexSrc, pkgSrc].join('\n'), ctx)
  const settle = () => new Promise(setImmediate)
  const ask = spec => ctx.typstPackage(spec)
  const a = '@preview/a:1.0.0', b = '@preview/b:1.0.0'
  for (const bad of ['@local/x:1.0.0', '@preview/a:1.0', '@preview/../x:1.0.0']) assert.equal(ask(bad), null)
  online = false; ask(a); assert.equal(sent.length, 0)
  online = true
  ask(a); ask(a)
  assert.deepEqual(sent, [a])
  ctx.worker.onmessage({ data: { spec: a, failed: true } }); await settle()
  ask(a); assert.equal(sent.length, 1) // not right after a failure
  now += 15000; ask(a); assert.equal(sent.length, 2)
  const names = new Map()
  ctx.worker.onmessage({ data: { spec: a, exports: names } }); await settle()
  assert.equal(ask(a), names)
  assert.equal(ctx.typstPkgLoads(), null)
  ask(b)
  ctx.worker.onmessage({ data: { spec: b, exports: null } }); await settle()
  now += 1e6; ask(b); assert.equal(sent.length, 3)
  // a worker that never answers is ended, three times at most
  for (let i = 0; i < 5; i++) {
    ask('@preview/hang:1.0.0')
    const { worker } = ctx, timer = timers.findLast(t => t.ms === 30000)
    if (i < 3) { timer.fn(); assert.equal(worker.alive, false) }
    await settle(); now += 15000
  }
  assert.equal(sent.filter(s => s.includes('hang')).length, 3)
})
