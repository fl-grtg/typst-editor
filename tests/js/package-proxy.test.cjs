// The real preview worker code with the real pinned compiler: a package import must ask our server and compile.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const { pathToFileURL } = require('node:url')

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

test('the preview worker loads @preview packages from our server', async () => {
  const bundle = pathToFileURL(vendor(constant('PV_WORKER_URL'))).href
  const archive = tarGz({
    'typst.toml': '[package]\nname = "demo"\nversion = "1.2.3"\nentrypoint = "lib.typ"\n',
    'lib.typ': '#let hello = [Hi]',
  })
  const asked = [], waiting = []
  const xhr = class {
    overrideMimeType() {}
    open(method, url) { asked.push(url); this.found = url.endsWith('/demo-1.2.3.tar.gz') }
    send() { this.status = this.found ? 200 : 404; this.response = this.found ? archive.toString('latin1') : '' }
  }
  const src = preview.slice(preview.indexOf('const PV_WORKER_SRC = `') + 'const PV_WORKER_SRC = `'.length, preview.indexOf('\n`\nlet pvWorker'))
  Object.assign(globalThis, { XMLHttpRequest: xhr, window: globalThis }) // the bundle looks both up globally
  try {
    const m = await import(bundle)
    m.$typst.use(m.TypstSnippet.fetchPackageRegistry()) // the browser default, which the bundle skips under Node
    const send = new Function('self', 'postMessage', 'var onmessage;' + src + ';return onmessage')(globalThis, d => { if (d.kind !== 'map') waiting.shift()(d) })
    const ask = data => new Promise(ok => { waiting.push(ok); send({ data }) })
    const ready = await ask({ cmd: 'init', bundle, compiler: fs.readFileSync(vendor(constant('PV_WORKER_WASM'))), packages: 'https://editor.test/api/packages/preview/', fonts: [] })
    assert.equal(ready.fail, undefined)
    const compile = (id, main) => ask({ cmd: 'work', id, full: true, files: [], mainPath: '/__doc__.typ', main, fontSig: '|' })
    const good = await compile(1, '#import "@preview/demo:1.2.3": hello\n#assert(hello == [Hi])\n#rect()')
    assert.equal(good.fail, undefined)
    assert.equal(Buffer.from(good.pdf.slice(0, 4)).toString(), '%PDF')
    assert.match((await compile(2, '#import "@preview/gone:0.0.1": x')).fail, /package/)
    assert.deepEqual([...new Set(asked)], ['demo-1.2.3', 'gone-0.0.1'].map(n => `https://editor.test/api/packages/preview/${n}.tar.gz`))
  } finally {
    delete globalThis.XMLHttpRequest
    delete globalThis.window
  }
})

test('the main thread redirects packages too and adds the token of a read link', () => {
  const line = preview.match(/m\.FetchPackageRegistry\.prototype\.resolvePath = (p => .*?) \/\/ same as/)[1]
  const url = token => new Function('pkgUrl', 'pkgReadToken', 'return ' + line)(() => '/api/packages/preview/', token)({ name: 'cetz', version: '0.5.2' })
  assert.equal(url(''), '/api/packages/preview/cetz-0.5.2.tar.gz')
  assert.equal(url('a+b'), '/api/packages/preview/cetz-0.5.2.tar.gz?read=a%2Bb')
})
