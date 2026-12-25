// Names, parameters and doc comments of imported @preview packages. A worker downloads, unpacks and reads them:
// package code is only parsed, never run, and a huge or broken package cannot hold up the editor.
const TYPST_PKG_RE = /^@preview\/([a-z0-9-]+):(\d+\.\d+\.\d+)$/
const TYPST_PKG_TIME = 30000 // one package with its dependencies, download included
const TYPST_PKG_TRIES = 3
const TYPST_PKG_MAX = { archive: 16e6, unpacked: 96e6, file: 1e6, source: 8e6, files: 500, symbols: 6000, text: 4e6, depth: 2 }
const typstPkgs = new Map() // "@preview/name:version" -> { exports, load, tries, until }
let typstPkgGen = 0 // counts arrived packages, see typstProjectTypSig
let typstPkgWorker = null, typstPkgJobs = new Map(), typstPkgIdle = 0

async function typstUntar(body, max) { // .typ files and the manifest of a .tar.gz stream -> Map path -> text
  const reader = body.pipeThrough(new DecompressionStream('gzip')).getReader()
  const files = new Map(), text = b => new TextDecoder().decode(b)
  let chunk = new Uint8Array(0), at = 0, unpacked = 0, source = 0
  const take = async (size, keep) => {
    const out = new Uint8Array(keep ? size : 0)
    for (let done = 0; done < size;) {
      if (at === chunk.length) {
        const next = await reader.read()
        if (next.done) return null
        chunk = next.value; at = 0; unpacked += chunk.length
        if (unpacked > max.unpacked) throw new Error('size')
        continue
      }
      const part = chunk.subarray(at, at + size - done)
      if (keep) out.set(part, done)
      done += part.length; at += part.length
    }
    return out
  }
  let longName = ''
  for (;;) {
    const head = await take(512, true)
    if (!head?.[0]) return files
    const field = (from, to) => text(head.subarray(from, to)).split('\0')[0]
    const size = parseInt(field(124, 136), 8) || 0, type = field(156, 157) || '0'
    const prefix = field(257, 263) === 'ustar' ? field(345, 500) : ''
    const name = (longName || (prefix && prefix + '/') + field(0, 100)).replace(/^(\.?\/)+/, '')
    longName = ''
    const isName = type === 'L' || type === 'x'
    const keep = isName ? size < 1e5 : type === '0' && size <= max.file && files.size < max.files && (source += /\.typ$/.test(name) ? size : 0) <= max.source && /\.typ$|^typst\.toml$/.test(name)
    const data = await take(size, keep)
    if (!data || !await take((512 - size % 512) % 512)) return files
    if (isName) longName = type === 'L' ? text(data).split('\0')[0] : text(data).match(/^\d+ path=(.*)$/m)?.[1] || ''
    else if (keep) files.set(name, text(data))
  }
}

function typstPkgCompact(exports, spec, max) { // what the editor needs of an index, without sources and trees
  const maps = new Map(), symbols = new Map(), file = { package: spec }
  let left = max.text
  const cut = (s, n) => { s = (s || '').slice(0, n); left -= s.length; return s }
  const members = map => {
    if (!maps.has(map)) {
      const out = new Map()
      maps.set(map, out) // before its content: modules can import each other
      for (const [name, sym] of map) if (name.length < 100) out.set(name, symbol(sym))
    }
    return maps.get(map)
  }
  const symbol = sym => {
    if (!sym || sym.def?.file.package) return sym
    if (!symbols.has(sym)) {
      if (symbols.size >= max.symbols || left < 0) return undefined
      const out = {}
      symbols.set(sym, out)
      if (sym.def) {
        const params = sym.params.slice(0, 100).map(p => ({ ...p, name: cut(p.name, 100), raw: '', defaultVal: cut(p.defaultVal, 80), types: cut(p.types, 100), doc: cut(p.doc, 401) }))
        const dictKeys = sym.dictKeys?.slice(0, 100).map(k => cut(k, 100))
        Object.assign(out, { def: { name: sym.def.name, file }, signature: cut(sym.signature, 2000), params, doc: cut(sym.doc, 1201), dictKeys, valuePreview: sym.valuePreview })
      }
      if (sym.members) out.members = members(sym.members)
    }
    return symbols.get(sym)
  }
  return members(exports)
}

function typstPkgServe(base, max, parseToml) { // body of the worker: spec -> exports, null if there is no such package
  const loads = new Map(), ready = new Map()
  const load = (spec, name, version, above) => { // above: the packages waiting for this one
    if (!loads.has(spec)) {
      loads.set(spec, read(spec, name, version, [...above, spec]).then(
        exports => { ready.set(spec, exports); return exports },
        e => { loads.delete(spec); throw e })) // the next attempt asks the server again
    }
    return loads.get(spec)
  }
  async function read(spec, name, version, chain) {
    const res = await fetch(base + name + '-' + version + '.tar.gz')
    if (res.status === 404) return null
    if (!res.ok) throw new Error(String(res.status))
    if (+res.headers.get('content-length') > max.archive) { res.body.cancel(); return null }
    const files = await typstUntar(res.body, max)
    let entry
    try { entry = bibRef(parseToml(files.get('typst.toml')).package.entrypoint, '') } catch (e) { return null }
    const sources = [...files].map(([path, text]) => ({ path, text, folder: path.split('/').slice(0, -1).join('/') }))
    const main = sources.find(f => f.path === entry)
    if (!main) return null
    for (;;) { // packages that this one imports, then read it again
      const missing = new Map()
      typstPackage = spec => {
        const m = spec.match(TYPST_PKG_RE)
        if (m && chain.length <= max.depth && !chain.includes(spec) && !ready.has(spec)) missing.set(spec, m)
        return ready.get(spec)
      }
      const index = typstIndex(sources, main, main.text.length, true)
      if (!missing.size) return typstPkgCompact(index.exportsByFile.get(main), spec, max)
      await Promise.all([...missing].map(([dep, m]) => load(dep, m[1], m[2], chain)))
    }
  }
  return spec => load(spec, ...spec.match(TYPST_PKG_RE).slice(1), [])
}

function typstPkgSource() { // the worker gets a copy of this code: no outer names besides these
  const fns = [typstDocComment, typstApplyDoc, typstParseParams, typstWithArgs, typstDictKeys, typstValuePreview, typstLabelContext, typstIndex, typstUntar, typstPkgCompact, typstPkgServe]
  return `const TYPST_PKG_RE = ${TYPST_PKG_RE}, TYPST_BINDS = ${TYPST_BINDS}
const typstDocText = ${typstDocText}, typstDocTypes = ${typstDocTypes}, typstSignature = ${typstSignature}
const bibRef = (r, folder) => (${bibRef})(r, folder || ''), bibReadSource = () => null
let typstPackage, typstParser, serve
const typstParseCached = text => typstParser.parse(text)
${fns.join('\n')}
onmessage = async ({ data }) => {
  try {
    if (!serve) serve = import(data.bundle).then(m => { typstParser = m.typstParser; return typstPkgServe(data.base, data.max, m.parseToml) })
    postMessage({ spec: data.spec, exports: await (await serve)(data.spec) })
  } catch (e) {
    if (!typstParser) serve = null
    postMessage({ spec: data.spec, failed: true })
  }
}`
}

function typstPkgStop() { // also ends a worker that hangs
  clearTimeout(typstPkgIdle)
  typstPkgWorker?.terminate(); typstPkgWorker = null
  for (const job of [...typstPkgJobs.values()]) job({ failed: true })
}
function typstPkgAsk(spec) { // -> { exports } or { failed }
  return new Promise(resolve => {
    clearTimeout(typstPkgIdle)
    if (!typstPkgWorker) {
      const url = URL.createObjectURL(new Blob([typstPkgSource()], { type: 'text/javascript' }))
      typstPkgWorker = new Worker(url)
      URL.revokeObjectURL(url)
      typstPkgWorker.onmessage = e => typstPkgJobs.get(e.data.spec)?.(e.data)
      typstPkgWorker.onerror = typstPkgStop
    }
    const timer = setTimeout(typstPkgStop, TYPST_PKG_TIME)
    typstPkgJobs.set(spec, answer => {
      clearTimeout(timer); typstPkgJobs.delete(spec)
      if (!typstPkgJobs.size && typstPkgWorker) typstPkgIdle = setTimeout(typstPkgStop, 20000) // frees its memory
      resolve(answer)
    })
    typstPkgWorker.postMessage({ spec, bundle: location.origin + '/vendor-cm.js?v=13', base: pkgUrl(), max: TYPST_PKG_MAX })
  })
}
function typstPackage(spec) { // exported names of a package; the first call only starts the download
  if (!TYPST_PKG_RE.test(spec) || typeof Worker === 'undefined' || typeof DecompressionStream === 'undefined') return null
  let p = typstPkgs.get(spec)
  if (!p) typstPkgs.set(spec, p = { exports: null, load: null, tries: 0, until: 0 })
  if (!p.exports && !p.load && p.tries < TYPST_PKG_TRIES && Date.now() >= p.until && navigator.onLine !== false) {
    p.load = typstPkgAsk(spec).catch(() => ({ failed: true })).then(({ exports }) => {
      p.load = null
      if (exports === undefined) { p.tries++; p.until = Date.now() + PKG_PAUSE; return }
      if (!exports) { p.tries = TYPST_PKG_TRIES; return } // no such package
      p.exports = exports; typstPkgGen++
      if (typeof cm !== 'undefined') sigHelpSchedule(cm)
    })
  }
  return p.exports
}
function typstPkgLoads() { // resolves when the running downloads are done, null if there are none
  const loads = [...typstPkgs.values()].map(p => p.load).filter(Boolean)
  return loads.length ? Promise.all(loads) : null
}
let typstPkgWarmDoc = null
function typstPkgWarm(doc) { // called when the cursor rests: the names are there before they are needed
  if (doc === typstPkgWarmDoc || doc.length > TYPST_INDEX_MAX) return
  typstPkgWarmDoc = doc
  for (const [, spec] of doc.toString().matchAll(/\bimport\s+"(@preview\/[^"\n]+)"/g)) typstPackage(spec)
}
