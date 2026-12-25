// The real preview worker code with the real pinned compiler: a package import must ask our server, compile, and recover from a failed request.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const { pathToFileURL } = require('node:url')
const vm = require('node:vm')

const preview = fs.readFileSync('web/js/50-preview.js', 'utf8')
const vendor = name => path.resolve('vendor', name)
const constant = name => preview.match(new RegExp(`const ${name} = '/vendor/([^']+)'`))[1]

function tarGz(files) {
  const blocks = []
  for (const [name, text] of Object.entries(files)) {
    const head = Buffer.alloc(512), body = Buffer.from(text)
    head.write(name, 0); head.write('0000644\0', 100); head.write('0000000\0', 108); head.write('0000000\0', 116)
    head.write(body.length.toString(8).padStart(11, '0') + '\0', 124); head.write('00000000000\0', 136)
    head.write('        ', 148); head.write('0', 156); head.write('ustar\0' + '00', 257)
    head.write([...head].reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148)
    blocks.push(head, body, Buffer.alloc((512 - body.length % 512) % 512))
  }
  return zlib.gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}

const loader = preview.slice(preview.indexOf('function pkgLoader('), preview.indexOf('// measured 10.10'))

test('the preview worker loads @preview packages from our server and recovers from a failed request', async () => {
  const bundle = pathToFileURL(vendor(constant('PV_WORKER_URL'))).href
  const archive = name => tarGz({
    'typst.toml': '[package]\nname = "' + name + '"\nversion = "1.2.3"\nentrypoint = "lib.typ"\n',
    'lib.typ': '#let hello = [Hi]',
  })
  const status = { 'demo-1.2.3': 200, 'gone-0.0.1': 404, 'late-1.2.3': 429, 'down-1.2.3': 0 }
  const asked = [], waiting = []
  let failures = 0
  const xhr = class {
    overrideMimeType() {}
    open(method, url) { asked.push(url); this.file = url.split('/').pop().replace('.tar.gz', ''); this.status = status[this.file] }
    send() {
      if (!this.status) throw new Error('NetworkError')
      this.response = this.status === 200 ? archive(this.file.split('-')[0]).toString('latin1') : ''
    }
  }
  const src = loader + preview.slice(preview.indexOf('const PV_WORKER_SRC = `') + 'const PV_WORKER_SRC = `'.length, preview.indexOf('\n`\nlet pvWorker'))
  Object.assign(globalThis, { XMLHttpRequest: xhr, window: globalThis }) // the bundle looks both up globally
  try {
    const m = await import(bundle)
    m.$typst.use(m.TypstSnippet.fetchPackageRegistry()) // the browser default, which the bundle skips under Node
    const post = d => { if (d.kind === 'pkgFailed') failures++; else if (d.kind !== 'map') waiting.shift()(d) }
    const send = new Function('self', 'postMessage', 'var onmessage;' + src + ';return onmessage')(globalThis, post)
    const ask = data => new Promise(ok => { waiting.push(ok); send({ data }) })
    const ready = await ask({ cmd: 'init', bundle, compiler: fs.readFileSync(vendor(constant('PV_WORKER_WASM'))), packages: 'https://editor.test/api/packages/preview/', fonts: [] })
    assert.equal(ready.fail, undefined)
    let id = 0
    const compile = (pkg, more) => ask({ cmd: 'work', id: ++id, full: true, files: [], mainPath: '/__doc__.typ', fontSig: '|', main: `#import "@preview/${pkg}": *\n#rect()\n// ${id}`, ...more })
    const ok = r => { assert.equal(r.fail, undefined); assert.equal(Buffer.from(r.pdf.slice(0, 4)).toString(), '%PDF') }

    ok(await compile('demo:1.2.3'))
    assert.match((await compile('gone:0.0.1')).fail, /package/)
    assert.equal(failures, 0) // a package that does not exist is no reason to retry
    for (const [i, name] of ['late', 'down'].entries()) {
      assert.match((await compile(name + ':1.2.3')).fail, /package/)
      assert.equal(failures, i + 1)
      status[name + '-1.2.3'] = 200
      const before = asked.length
      assert.match((await compile(name + ':1.2.3')).fail, /package/) // this compiler never asks again ...
      assert.equal(asked.length, before)
      ok(await compile(name + ':1.2.3', { fresh: true })) // ... a new one does
    }
    ok(await compile('demo:1.2.3'))
    assert.deepEqual(asked.map(u => u.replace('https://editor.test/api/packages/preview/', '')),
      ['demo-1.2.3', 'gone-0.0.1', 'late-1.2.3', 'late-1.2.3', 'down-1.2.3', 'down-1.2.3'].map(n => n + '.tar.gz'))
  } finally {
    delete globalThis.XMLHttpRequest
    delete globalThis.window
  }
})

test('a failed package request renews each compiler at most once per pause', async () => {
  const sent = [], timers = []
  let now = 1e6, renewed = 0, renders = 0
  const c = vm.createContext({
    Date: { now: () => now }, setTimeout: (fn, ms) => timers.push([fn, ms]), clearTimeout: () => {}, docId: 'd', render: () => { renders++ },
    renderN: 1, pvMapped: false, pvSentSig: '', pvWorkerFail: false, pvWorkerOk: true, pvJobs: new Map(), t: key => key,
    pvEnsureWorker: () => ({ postMessage: m => { sent.push(m); c.pvJobs.get(m.id).ok(m) } }), renew: async () => { renewed++ },
  })
  vm.runInContext(preview.slice(preview.indexOf('let pvTail ='), preview.indexOf('let typstT0 =')), c)
  const run = code => vm.runInContext(code, c)
  let id = 0
  const work = async () => { await c.pvCall({ id: ++id, sig: 's', fontSig: 'f', files: [], serverFonts: [], main: 'x' }, 1); return sent.at(-1) }
  await work()
  assert.deepEqual([(await work()).fresh, sent.at(-1).full], [false, false])

  run('pvPkgAt = mainPkgAt = Date.now(); mainRenew = renew; pkgRetryLater()')
  now += 14999
  assert.equal((await work()).fresh, false) // typing during the pause
  assert.equal(await run('mainPkgRenew()'), false)
  now += 1
  const retry = await work()
  assert.deepEqual([retry.fresh, retry.full, !!retry.files, !!retry.serverFonts], [true, true, true, true]) // a new compiler needs everything again
  assert.equal((await work()).fresh, false)
  assert.deepEqual([await run('mainPkgRenew()'), await run('mainPkgRenew()'), renewed], [true, false, 1])

  const [fire, wait] = timers.filter(([, ms]) => ms !== 90000)[0]
  fire()
  assert.deepEqual([renders, wait], [1, 15500]) // without typing, just after the pause
  assert.deepEqual([1, 2, 3, 4, 5].map(() => run('pkgWait()')), [30500, 60500, 120500, 120500, 120500])
})

test('the main thread asks our server too and adds the token of a read link', () => {
  const expr = preview.match(/mainRenew = pkgLoader\(m, window\.\$typst, (file => .*),\n/)[1]
  const url = token => new Function('pkgUrl', 'pkgReadToken', 'return ' + expr)(() => '/api/packages/preview/', token)('cetz-0.5.2.tar.gz')
  assert.equal(url(''), '/api/packages/preview/cetz-0.5.2.tar.gz')
  assert.equal(url('a+b'), '/api/packages/preview/cetz-0.5.2.tar.gz?read=a%2Bb')
})
