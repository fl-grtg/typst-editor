// Resolve lexical identifiers, labels, headings, doc comments, param lists, and dict keys
// against static local imports and includes. Keeps UTF-16 source offsets (matching CodeMirror).
const TYPST_INDEX_MAX = 1000000 // every document the server accepts: the index of 1 MB takes about 0.1 s
const typstTreeCache = new Map() // source text -> Lezer Tree (bounded LRU so unchanged modules aren't re-parsed)
let typstTreeCacheChars = 0

function typstParseCached(text) {
  let tree = typstTreeCache.get(text)
  if (tree) {
    typstTreeCache.delete(text)
    typstTreeCache.set(text, tree)
    return tree
  }
  tree = typstParser.parse(text)
  if (text.length <= TYPST_INDEX_MAX) {
    typstTreeCache.set(text, tree)
    typstTreeCacheChars += text.length
    while (typstTreeCache.size > 24 || typstTreeCacheChars > 2000000) {
      const oldest = typstTreeCache.keys().next().value
      if (oldest === undefined) break
      typstTreeCache.delete(oldest)
      typstTreeCacheChars -= oldest.length
    }
  }
  return tree
}

const TYPST_LINE_MAX = 1000 // characters read of a comment line, a default value or a chain of fields: package text can be hostile
function typstDocComment(text, letFrom) { // preceding /// or // comment lines immediately above a #let
  const before = text.slice(Math.max(0, letFrom - TYPST_LINE_MAX), letFrom), ls = letFrom - before.length + before.lastIndexOf('\n') + 1
  if (!before.includes('\n')) return ''
  let out = []
  let end = ls - 1
  for (let steps = 0; steps < 300 && end >= 0; steps++) {
    const start = text.lastIndexOf('\n', end - 1) + 1
    const line = text.slice(start, Math.min(end, start + TYPST_LINE_MAX)).trim()
    if (!line.startsWith('//')) break
    out.unshift(line)
    end = start - 1
  }
  if (out.some(l => l.startsWith('///'))) out = out.filter(l => l.startsWith('///'))
  else out = out.slice(-12).filter(l => /[\p{L}\p{N}`]/u.test(l)) // no lines drawn between sections
  return out.map(l => l.replace(/^\/\/\/?\s?/, '')).join('\n').trim()
}

const typstDocText = (s, max) => { // readable plain text from the markup of a doc comment
  s = s.slice(0, max * 4).replace(/#link\("[^"\n]*"\)\[([^\]\n]*)\]/g, '$1').replace(/^=+ +/gm, '').replace(/\n\s*\n\s*/g, '\n\n').trim()
  return s.length > max ? s.slice(0, max).trimEnd() + '…' : s
}
const typstDocTypes = s => s.split(/[,|]/).map(x => x.trim()).filter(Boolean).join(' | ')

function typstApplyDoc(raw, params) { // tidy's `- name (type): text` lines belong to the parameters, the rest describes the function
  const doc = [], sink = params.some(p => p.spread)
  let cur = null, inCode = false
  const lines = raw.split('\n'), lastFence = lines.findLastIndex(l => l.includes('```'))
  for (const [i, line] of lines.entries()) { // code examples are left out
    const fences = line.match(/`{3,}/g)?.length || 0, wasCode = inCode
    if (fences % 2) inCode = !inCode && i < lastFence
    if (wasCode || inCode || (fences && /^\s*```/.test(line))) { cur = null; if (!inCode) doc.push(''); continue }
    // Every part ends where the next one starts, so that a long line cannot make the match go back and forth.
    const m = line.match(/^\s*- (?:\.\.)?([\p{ID_Start}_][\p{ID_Continue}_-]*)\s*\(([^()]*)\)\s*(?:=([^:]*))?:(.*)/u)
    let p = m && params.find(p => p.name === m[1])
    if (m && !p && sink) { // an option that `..args` collects
      p = { name: m[1], named: true, spread: false, defaultVal: (m[3] || '').trim(), raw: '' }
      params.push(p)
    }
    if (p) {
      p.types ||= typstDocTypes(m[2])
      cur = p.doc ? null : p
      p.doc ||= m[4].trim()
    } else if (cur && /^\s+\S/.test(line)) cur.doc += ' ' + line.trim()
    else if (!/^\s*->/.test(line)) { cur = null; doc.push(line) }
  }
  for (const p of params) if (p.doc) p.doc = typstDocText(p.doc, 400)
  return typstDocText(doc.join('\n'), 1200)
}

function typstParseParams(paramsNode, text) { // structured parameter list from a Lezer Params node
  if (!paramsNode) return []
  const out = [], short = s => { s = s.replace(/\s+/g, ' ').trim(); return s.length > 80 ? s.slice(0, 79) + '…' : s }
  let doc = []
  for (let c = paramsNode.firstChild; c && out.length < 100; c = c.nextSibling) {
    let p = null
    if (c.name === 'LineComment') {
      const m = text.slice(c.from, Math.min(c.to, c.from + TYPST_LINE_MAX)).match(/^\/\/\/ ?(.*)/)
      if (m && doc.length < 300) doc.push(m[1])
    } else if (c.name === 'Ident') {
      const name = text.slice(c.from, c.to)
      p = { name, named: false, spread: false, defaultVal: '', raw: name }
    } else if (c.name === 'Named') {
      const id = c.getChild('Ident')
      if (!id) continue
      const name = text.slice(id.from, id.to)
      const full = text.slice(c.from, c.to)
      const colon = full.indexOf(':')
      const defaultVal = colon >= 0 ? short(full.slice(colon + 1)) : ''
      p = { name, named: true, spread: false, defaultVal, raw: name + ': ' + defaultVal }
    } else if (c.name === 'Spread') {
      const id = c.getChild('Ident')
      const name = id ? text.slice(id.from, id.to) : 'args'
      p = { name, named: false, spread: true, defaultVal: '', raw: text.slice(c.from, c.to).trim() }
    } else if (c.name === 'Destructuring') {
      const raw = short(text.slice(c.from, c.to))
      p = { name: raw, named: false, spread: false, defaultVal: '', raw }
    }
    if (!p) continue
    const at = doc.findLastIndex(l => /^\s*->/.test(l))
    if (at >= 0) p.types = typstDocTypes(doc[at].replace(/^\s*->/, ''))
    if (doc.length) p.doc = doc.filter((l, i) => i !== at).join('\n').trim()
    doc = []
    out.push(p)
  }
  return out
}

// The bundled parameters of a built-in function, in the shape of typstParseParams.
function typstBuiltinSymbol(name) {
  const params = typeof typstBuiltinSignatures !== 'undefined' && Object.hasOwn(typstBuiltinSignatures, name) && typstBuiltinSignatures[name]
  if (!Array.isArray(params)) return undefined
  return { signature: '()', doc: '', params: params.map(([name, flags, accepts]) => {
    const types = (Array.isArray(accepts) ? accepts : []).slice(0, 4).map(s => s.replace(/^(?:type|value):/, '')).join(' | ')
    const named = !!(flags & 2)
    return { name, named, spread: !named && !!(flags & 4), defaultVal: '', types, builtin: true, raw: named ? name + ': ' + types : name }
  }) }
}

const typstSignature = params => '(' + params.filter(p => p.raw).map(p => p.raw).join(', ') + ')'

function typstWithArgs(sym, args, text) { // the function that `sym.with(...)` returns
  const params = sym.params.map(p => ({ ...p }))
  for (let c = args?.firstChild; c; c = c.nextSibling) {
    if (c.name === 'Named') {
      const p = params.find(p => p.named && p.name === text.slice(c.firstChild.from, c.firstChild.to))
      if (p) p.defaultVal = text.slice(c.firstChild.to, Math.min(c.to, c.firstChild.to + TYPST_LINE_MAX)).replace(/^\s*:/, '').replace(/\s+/g, ' ').trim().slice(0, 80)
      if (p?.raw) p.raw = p.name + ': ' + p.defaultVal
    } else if (!/^(LeftParen|RightParen|Comma|Space|Spread|LineComment|BlockComment|Error)$/.test(c.name)) {
      const i = params.findIndex(p => !p.named && !p.spread && !p.builtin) // built-ins sort positional arguments by type
      if (i >= 0) params.splice(i, 1)
    }
  }
  return { ...sym, params, signature: typstSignature(params) }
}

function typstDictKeys(letNode, text) { // extract top-level dict keys from `#let cfg = (a: 1, b: 2)`
  const dict = letNode.getChild('Dict')
  if (!dict) return null
  const keys = []
  for (let c = dict.firstChild; c; c = c.nextSibling) {
    if (c.name !== 'Named') continue
    const id = c.getChild('Ident')
    if (id) keys.push(text.slice(id.from, id.to))
  }
  return keys.length ? keys : null
}

function typstValuePreview(letNode, fn, text) { // compact initializer preview for non-function constants
  if (fn) return ''
  const eq = letNode.from + text.slice(letNode.from, Math.min(letNode.to, letNode.from + TYPST_LINE_MAX)).indexOf('=')
  if (eq < letNode.from) return ''
  const rhs = text.slice(eq + 1, Math.min(letNode.to, eq + 120)).replace(/\s+/g, ' ').trim()
  return rhs.length > 64 ? rhs.slice(0, 61) + '…' : rhs
}

function typstLabelContext(text, labelFrom) { // surrounding heading or caption/line snippet for a <label>
  const ls = text.lastIndexOf('\n', labelFrom - 1) + 1
  const before = text.slice(ls, labelFrom).trim()
  if (before) return before.slice(0, 72)
  if (ls > 1) {
    const prevEnd = ls - 1
    const prevStart = text.lastIndexOf('\n', prevEnd - 1) + 1
    const prev = text.slice(prevStart, prevEnd).trim()
    if (prev) return prev.slice(0, 72)
  }
  return ''
}

const TYPST_SCOPED = /^(CodeBlock|ContentBlock|Closure|ForLoop)$/ // names defined inside end with it
const TYPST_PATTERN = /^(Params|Destructuring|Spread|Named|Ident)$/ // the parts that bind a name without `let` or `import`
// scopeOnly: just the names visible at the cursor, package imports included. Skips the rest of the text, so it is fast enough for every key.
function typstIndex(sources, cursor = null, pos = 0, scopeOnly = false) {
  const modules = new Map(sources.filter(s => s.path).map(s => [s.path, s]))
  const symbols = [], citations = [], links = [], labels = [], labelUses = [], headings = []
  const fileNames = new Map(), visited = new Map(), wildcardImporters = new Map()
  const includeEdges = new Map(), revIncludeEdges = new Map()
  const dynamicLabels = new Set()
  const importedFiles = new Set(), imports = new Map()
  let visible = new Map()
  function scan(file) {
    if (visited.has(file)) return visited.get(file)
    const exports = new Map(), scopes = [exports]
    const names = new Set()
    fileNames.set(file, names)
    visited.set(file, exports)
    const text = file.text ??= bibReadSource(file.path)
    if (!text) return exports
    const word = n => text.slice(n.from, n.to)
    const span = n => ({ file, from: n.from, to: n.to, name: word(n) })
    const use = (n, sym, alias = false) => {
      if (!sym?.def || sym.def.file.package) return
      const hit = span(n)
      links.push({ ...hit, target: sym.def })
      if (!alias) sym.uses.push(hit)
    }
    const bindings = new Set(), pending = new Map()
    const skipTo = scopeOnly ? (file === cursor ? pos : Infinity) : -1
    const lookup = (n, scope) => n.to - n.from > TYPST_LINE_MAX ? undefined : n.name === 'Ident' ? scope.get(word(n))
      : n.name === 'FieldAccess' ? lookup(n.firstChild, scope)?.members?.get(word(n.lastChild)) : undefined
    const tree = file.tree || typstParseCached(text)
    const words = scopeOnly ? Array.from(text.matchAll(/\b(?:let|import)\b/g), m => m.index) : []
    let nextWord = 0
    tree.iterate({
      mode: scopeOnly ? 2 : 0, // 2: IterMode.IncludeAnonymous, which the bundle does not export
      to: file === cursor ? pos : text.length,
      enter(node) {
        const skip = node.to < skipTo
        if (skip && !TYPST_PATTERN.test(node.name)) { // ends before the cursor: only a definition in the same scope matters
          while (words[nextWord] < node.from) nextWord++
          if (!(words[nextWord] < node.to) || TYPST_SCOPED.test(node.name)) return false
        }
        if (!node.name) return // a chunk of the incremental parser
        const n = node.node, parent = n.parent, scope = scopes.at(-1)
        if (TYPST_SCOPED.test(n.name)) scopes.push(new Map(scope))
        if (file === cursor && n.from <= pos && pos <= n.to) visible = scopes.at(-1)
        if (n.name === 'Heading' && !scopeOnly) {
          const raw = word(n)
          const hm = raw.match(/^(=+)\s+(.+)$/)
          if (hm) headings.push({ file, from: n.from, to: n.to, level: hm[1].length, title: hm[2].replace(/\s*<[\p{ID_Continue}_:.-]+>\s*$/u, '').trim() })
        }
        if (n.name === 'Label' && (parent.name === 'Typst' || parent.name === 'Markup')) {
          const name = word(n).slice(1, -1)
          if (name) labels.push({ file, from: n.from, to: n.to, innerFrom: n.from + 1, innerTo: n.to - 1, name, context: typstLabelContext(text, n.from) })
          return
        }
        if (n.name === 'FuncCall' && word(n.firstChild) === 'label') dynamicLabels.add(file)
        if (n.name === 'ModuleImport' || n.name === 'ModuleInclude') {
          const str = n.getChild('Str')
          if (n.name === 'ModuleInclude' && !str) dynamicLabels.add(file)
          const isPackage = str && word(str).startsWith('"@')
          const path = str && !isPackage ? bibRef(word(str).slice(1, -1), file.folder) : ''
          const target = /\.typ$/i.test(path) ? modules.get(path) : null
          if (target) links.push({ ...span(str), target: { file: target, from: 0, to: 0 } })
          if (n.name === 'ModuleInclude') {
            if (!target || scopeOnly) return false
            if (!includeEdges.has(file)) includeEdges.set(file, new Set())
            includeEdges.get(file).add(target)
            if (!revIncludeEdges.has(target)) revIncludeEdges.set(target, new Set())
            revIncludeEdges.get(target).add(file)
            scan(target)
            return false
          }
          if (target) {
            importedFiles.add(target)
            if (!imports.has(file)) imports.set(file, new Set())
            imports.get(file).add(target)
          }
          const source = str || n.getChild('FieldAccess') || n.getChild('Ident') // `import cetz.draw: *` reads a module that is already in scope
          if (!source) return false
          const members = target ? scan(target) : isPackage ? scopeOnly && typstPackage(word(str).slice(1, -1)) : lookup(source, scope)?.members
          const items = n.getChild('ImportItems'), star = n.getChild('Star')
          let key = n.getChild('As')
          while (key && key.name !== 'Ident') key = key.nextSibling
          if (key || (!items && !star)) {
            const name = key ? word(key) : isPackage ? word(str).match(/\/([^/:"]+)/)?.[1]
              : str ? path.split('/').pop().replace(/\.typ$/i, '') : word(source.name === 'Ident' ? source : source.lastChild)
            if (name) { names.add(name); scope.set(name, members ? { members } : undefined) }
          }
          if (star && members) {
            if (target) {
              if (!wildcardImporters.has(target)) wildcardImporters.set(target, [])
              wildcardImporters.get(target).push(file)
            }
            for (const [k, value] of members) {
              names.add(k); scope.set(k, value)
            }
          } else if (items) {
            for (let item = items.firstChild; item; item = item.nextSibling) {
              const alias = item.name === 'RenamedImportItem' && item.getChild('Ident'), original = item.getChild('ImportItemPath') || item
              if (original.name !== 'ImportItemPath') continue
              const last = original.lastChild
              const sym = word(original).split('.').reduce((m, k) => m?.members?.get(k.trim()), { members })
              use(last, sym, sym?.alias)
              const local = alias || last
              names.add(word(local))
              scope.set(word(local), local === last || !sym ? sym : { ...sym, alias: true })
              if (local !== last) use(local, sym, true)
            }
          }
          return false
        }
        if (n.name === 'LetBinding') {
          if (n.getChild('Destructuring')) return
          const fn = n.getChild('Closure'), id = n.getChild('Ident') || fn?.firstChild
          if (id?.name !== 'Ident') return
          const def = span(id), paramsNode = fn?.getChild('Params'), params = typstParseParams(paramsNode, text)
          const signature = paramsNode && (/^[^(]|\n|\/[/*]/.test(word(paramsNode)) ? typstSignature(params) : word(paramsNode))
          // `#let b = a` and `#let b = a.with(...)` take the parameters of a
          const value = fn ? null : n.lastChild, callee = value?.name === 'FuncCall' ? value.firstChild : null
          const isWith = callee?.name === 'FieldAccess' && word(callee.lastChild) === 'with'
          const origin = value && value.from !== id.from && (isWith ? callee.firstChild : value)
          let from = origin && lookup(origin, scope)
          const builtin = origin && word(origin).match(/^(std\.)?([\p{ID_Continue}-]+)$/u)
          if (builtin && !scope.has(builtin[1] ? 'std' : builtin[2])) from = typstBuiltinSymbol(builtin[2])
          if (from && (isWith || from.params?.[0]?.builtin)) from = from.params?.length ? typstWithArgs(from, isWith && value.getChild('Args'), text) : null
          // Lilaq and others document a function without a body, then define it as the result of a call that cannot be read.
          const old = value && (!from || from.params?.[0]?.builtin) && scope.get(word(id))
          if (old?.isStub && old.def.file === file) from = old
          const doc = typstApplyDoc(typstDocComment(text, n.from), params)
          const sym = {
            def,
            uses: [],
            signature: signature || from?.signature || '',
            params: from?.params || params,
            doc: doc || from?.doc || '',
            ...(from?.members && { members: from.members }),
            isStub: from ? from.isStub : /^\{\s*\}$/.test(fn ? word(fn.lastChild) : ''),
            dictKeys: typstDictKeys(n, text),
            valuePreview: typstValuePreview(n, fn, text),
          }
          symbols.push(sym); bindings.add(id.from); use(id, sym)
          if (skip) { scope.set(def.name, sym); return false }
          // A value initializer can still refer to the old binding. Named functions can recurse.
          if (fn?.from === id.from) scope.set(def.name, sym)
          else pending.set(n.from, sym)
        }
        if (n.name === 'RefMarker' || (n.name === 'Label' && parent.name === 'Args' && word(parent.parent.firstChild) === 'cite')) {
          const isLbl = n.name === 'Label'
          const name = word(n).slice(1, isLbl ? -1 : undefined)
          const hit = { ...span(n), innerFrom: n.from + 1, innerTo: isLbl ? n.to - 1 : n.to, name }
          citations.push(hit)
          if (!isLbl) labelUses.push(hit)
        } else if (n.name === 'Label') { // Label literals in code include selectors and method arguments such as counter(...).at(<id>).
          const name = word(n).slice(1, -1)
          if (name) labelUses.push({ ...span(n), innerFrom: n.from + 1, innerTo: n.to - 1, name })
        }
        if (n.name !== 'Ident') return
        const key = word(n)
        const first = parent.firstChild.from === n.from
        if (scopeOnly && (parent.name === 'Named' && !first ? parent.parent : parent).name === 'Destructuring') { // `let (a, key: b) = …`: known by name only
          const inLet = n => n.parent.name === 'LetBinding' || (n.parent.name === 'Destructuring' && inLet(n.parent))
          scope.set(key, inLet(parent.name === 'Named' ? parent.parent : parent) ? { def: span(n), uses: [], signature: '', params: [], doc: '' } : null)
          return
        }
        if (parent.name === 'Named' && first && parent.parent.name !== 'Params') return
        if (parent.name !== 'FieldAccess' || first) names.add(key)
        if (bindings.has(n.from)) return
        if (parent.name === 'Params' || parent.name === 'Destructuring' ||
            (parent.name === 'Spread' && parent.parent.name === 'Params') ||
            (parent.name === 'Named' && first && parent.parent.name === 'Params') ||
            (parent.name === 'ForLoop' && n.from < parent.getChild('In')?.from)) {
          scope.set(key, null); return
        }
        const sym = parent.name === 'FieldAccess' && !first
          ? lookup(parent, scope) : scope.get(key)
        use(n, sym, sym?.alias)
      },
      leave(n) {
        if (TYPST_SCOPED.test(n.name)) scopes.pop()
        if (n.name === 'LetBinding' && pending.has(n.from)) {
          const sym = pending.get(n.from)
          scopes.at(-1).set(sym.def.name, sym)
        }
      },
    })
    return exports
  }
  // Completion needs only the current scope and its imports, never unrelated project files.
  if (cursor) scan(cursor)
  else for (const file of sources) if (file.doc_id || /\.typ$/i.test(file.path)) scan(file)

  const forwardCache = new Map()
  function forwardIncludes(start) { // transitive static #include closure (cycle-safe)
    if (forwardCache.has(start)) return forwardCache.get(start)
    const seen = new Set([start]), q = [start]
    while (q.length) {
      const f = q.pop()
      for (const next of includeEdges.get(f) || []) if (!seen.has(next)) { seen.add(next); q.push(next) }
    }
    forwardCache.set(start, seen)
    return seen
  }
  function reachableFor(file) { // compilation unit(s) containing `file`: main doc = own forward closure; included file = root units that include it
    if (!file) return { units: [], files: new Set() }
    if (file.doc_id) {
      const unit = forwardIncludes(file)
      return { units: [unit], files: unit }
    }
    const ancestors = new Set([file]), q = [file]
    while (q.length) {
      const f = q.pop()
      for (const parent of revIncludeEdges.get(f) || []) if (!ancestors.has(parent)) { ancestors.add(parent); q.push(parent) }
    }
    const roots = []
    for (const f of ancestors) {
      if (f.doc_id || !revIncludeEdges.get(f)?.size) roots.push(f)
    }
    const units = (roots.length ? roots : [file]).map(forwardIncludes)
    const files = new Set()
    for (const u of units) for (const f of u) files.add(f)
    return { units, files }
  }
  function labelScope(file, name) { // reachable defs/uses for <name> from `file` (conservative under duplicates/multi-root)
    const { units, files } = reachableFor(file)
    const defs = labels.filter(l => l.name === name && files.has(l.file))
    let affectedFiles = files
    if (defs.length === 1) {
      // Every compilation unit containing the unique definition (handles shared #include files cleanly, never unrelated docs).
      affectedFiles = defs[0].file.doc_id ? forwardIncludes(defs[0].file) : reachableFor(defs[0].file).files
    }
    const uses = labelUses.filter(u => u.name === name && affectedFiles.has(u.file))
    let renameSafe = defs.length === 1 && ![...affectedFiles].some(f => dynamicLabels.has(f))
    if (renameSafe) {
      const def = defs[0]
      const touched = new Set([def.file, ...uses.map(u => u.file)])
      // Imported content may be rendered in a different document, or not at all.
      for (const module of importedFiles) {
        const contents = forwardIncludes(module)
        if ([...touched].some(f => contents.has(f))) { renameSafe = false; break }
      }
      for (const tf of touched) {
        const scope = reachableFor(tf)
        // The same @key can be a bibliography citation in another document.
        if (!scope.units.every(unit => unit.has(def.file)) ||
            labels.some(l => l !== def && l.name === name && scope.files.has(l.file))) { renameSafe = false; break }
      }
    }
    return { units, files, affectedFiles, defs, uses, ambiguous: defs.length > 1, renameSafe }
  }
  const labelsByName = new Map()
  for (const l of labels) {
    if (!labelsByName.has(l.name)) labelsByName.set(l.name, [])
    labelsByName.get(l.name).push(l)
  }
  for (const u of labelUses) {
    const candidates = labelsByName.get(u.name)
    if (!candidates) continue
    const { files } = reachableFor(u.file)
    const defs = candidates.filter(l => files.has(l.file))
    if (defs.length === 1) links.push({ ...u, target: defs[0], isLabel: true })
  }
  // A new name can propagate through wildcard imports even where the old one was shadowed.
  function renameNames(sym) {
    const names = new Set(), files = new Set(sym.uses.map(hit => hit.file))
    for (const file of files) {
      for (const importer of wildcardImporters.get(file) || []) files.add(importer)
      for (const name of fileNames.get(file)) names.add(name)
    }
    return names
  }
  function bibliographySources(files) {
    // Imported templates can render a bibliography without being rename targets.
    const sources = new Set(files)
    for (const file of sources) {
      for (const target of imports.get(file) || []) {
        for (const included of forwardIncludes(target)) sources.add(included)
      }
    }
    return sources
  }
  return { symbols, citations, links, labels, labelUses, headings, exportsByFile: visited, reachableFor, labelScope, bibliographySources, renameNames, visible }
}

function typstProjectTypSig() { // exact freshness fingerprint for project .typ files (null when fileCache unavailable -> never cache)
  if (typeof fileCache === 'undefined' || typeof pvFileSig !== 'function') return null
  const parts = [typeof typstPkgGen === 'undefined' ? '' : typstPkgGen] // a package that arrived changes what its imports mean
  if (typeof lastFiles === 'undefined') return parts[0]
  for (const f of lastFiles) {
    if (!/\.typ$/i.test(f.path)) continue
    const c = fileCache.get(f.path)
    parts.push(c ? pvFileSig(f.path, c) : f.path + ':' + (f.version ?? '') + ':missing')
  }
  return parts.join('|')
}

let editorIdxCache = null // { doc, pos, fullDoc, tab, docId, folder, main, filesSig, out }
function editorIndex(state, text, pos, fullDoc = false) {
  const isTab = typeof activeFile === 'string' && !!activeFile
  const mText = isTab && docId ? (typeof mainText === 'function' ? mainText() : (typeof shadow === 'string' ? shadow : '')) : ''
  const filesSig = typstProjectTypSig()
  const folder = isTab ? splitEntryPath(activeFile).dir : (typeof docFolder === 'string' ? docFolder : '')
  if (filesSig !== null && editorIdxCache && editorIdxCache.doc === state.doc && editorIdxCache.pos === (fullDoc ? -1 : pos)
    && editorIdxCache.tab === (isTab ? activeFile : '') && editorIdxCache.docId === (docId || '')
    && editorIdxCache.folder === folder && editorIdxCache.main === mText && editorIdxCache.filesSig === filesSig) {
    return editorIdxCache.out
  }
  const current = isTab
    ? { path: activeFile, text, tree: CMV.syntaxTree(state), folder }
    : { doc_id: docId, text, tree: CMV.syntaxTree(state), folder }
  const sources = [current]
  if (isTab && docId) sources.push({ doc_id: docId, text: mText, folder: typeof docFolder === 'string' ? docFolder : '' })
  for (const { path } of lastFiles) {
    if (path === activeFile || !/\.typ$/i.test(path)) continue
    sources.push({ path, folder: splitEntryPath(path).dir })
  }
  const out = typstIndex(sources, fullDoc ? null : current, fullDoc ? text.length : pos, !fullDoc)
  if (filesSig !== null) editorIdxCache = { doc: state.doc, pos: fullDoc ? -1 : pos, tab: isTab ? activeFile : '', docId: docId || '', folder, main: mText, filesSig, out }
  return out
}

let typstTextOf = { doc: null, text: '' } // several lookups per key read the same long document
function typstScope(state, pos) { // names visible at pos, or null if the document neither defines nor imports any
  if (tplName || state.doc.length > TYPST_INDEX_MAX || typeof docId === 'undefined') return null
  if (typstTextOf.doc !== state.doc) typstTextOf = { doc: state.doc, text: state.doc.toString() }
  const { text } = typstTextOf
  return /\b(?:let|import)\b/.test(text) ? editorIndex(state, text, pos).visible : null
}
const typstMember = (scope, path) => path.split('.').reduce((m, k) => m?.members?.get(k), { members: scope })
const typstSource = file => file.package || file.path

function importedOptions(state, pos, prefix, qualifier = '', hash = '#', boost = 80) {
  const visible = typstScope(state, pos)
  if (!visible) return []
  const options = [], q = prefix.toLowerCase()
  const holder = qualifier ? typstMember(visible, qualifier) : { members: visible }
  if (qualifier) hash = ''
  for (const [name, sym] of holder?.members || []) {
    if (!name.toLowerCase().includes(q)) continue
    if (!qualifier && (sym === null || (sym?.def && (typstSource(sym.def.file) || '') === (activeFile || '')))) continue // local #let already comes from vendor (no dupes)
    options.push({
      label: hash + name, type: sym?.signature ? 'function' : sym?.members ? 'namespace' : 'variable',
      detail: [sym?.signature, sym?.def && typstSource(sym.def.file)].filter(Boolean).join(' · '),
      info: sym?.doc || undefined, boost,
      ...(sym?.signature && { apply: parenApply }),
    })
  }
  if (!holder?.members && holder?.dictKeys) {
    for (const key of holder.dictKeys) {
      if (!key.toLowerCase().includes(q)) continue
      options.push({ label: key, type: 'property', detail: qualifier + '.' + key, boost: 80 })
    }
  }
  return options
}

function typstSymbolAt(state, node, pos) { // what the name at the cursor means, also inside equations
  const access = /FieldAccess$/.test(node.parent?.name) ? node.parent : null
  if (!access && node.parent?.name === 'Named' && node.parent.firstChild.from === node.from) return null
  const scope = typstScope(state, pos)
  return scope && typstMember(scope, state.sliceDoc(access ? access.from : node.from, node.to))
}

function symbolHover(state, pos) {
  const { doc } = state
  if (doc.length > TYPST_INDEX_MAX) return null
  const tree = CMV.syntaxTree(state), names = ['Ident', 'MathIdent', 'RefMarker', 'Label', 'Str']
  const node = [-1, 1].map(side => tree.resolveInner(pos, side)).find(n => names.includes(n.name)) // the left half of a word's first letter counts as before it
  if (!node) return null
  const isImportStr = node.name === 'Str' && /^(ModuleImport|ModuleInclude)$/.test(node.parent?.name || '')
  if (node.name === 'Str' && !isImportStr) return null
  const text = doc.toString()
  const needsFull = node.name === 'RefMarker' || node.name === 'Label'
  const index = editorIndex(state, text, pos, needsFull)
  const isTab = typeof activeFile === 'string' && !!activeFile
  const isCurFile = f => isTab ? f.path === activeFile : !!f.doc_id
  const at = hit => isCurFile(hit.file) && hit.from <= pos && pos <= hit.to
  const citation = index.citations.find(at)
  const link = index.links.find(at)
  const linked = link && !link.isLabel && index.symbols.find(s => s.def === link.target)
  const plain = !linked && /Ident$/.test(node.name) && typstSymbolAt(state, node, pos) // a package or an equation: nothing to jump to or rename
  const sym = linked || (plain?.def && plain)
  const labelUseAt = index.labelUses.find(at)
  const labelHere = index.labels.find(at)
  const curFile = (labelHere || labelUseAt || citation || link)?.file
  const lScope = (labelHere || labelUseAt) && curFile ? index.labelScope(curFile, (labelHere || labelUseAt).name) : null
  const labelDef = labelHere || (lScope?.defs.length === 1 ? lScope.defs[0] : null)
  const isBib = !labelDef && !lScope?.defs.length && citation && bibKeys.includes(citation.name)
  const isFileLink = !sym && !labelDef && isImportStr && link?.target?.file?.path
  if (!sym && !labelDef && !isBib && !isFileLink) return null
  const hit = sym && !linked ? node : isFileLink ? link : (labelDef ? (labelHere || labelUseAt || link || citation) : (citation || link))
  return { pos: hit.from, end: hit.to, above: true, create() {
    const dom = el('div', 'typ-hover navSymbol')
    const heading = el('div', 'symbolName')
    if (sym) {
      heading.append(navGlyph(navIcons.editor), el('code', null, '#let ' + sym.def.name + (sym.signature.length > 400 ? sym.signature.slice(0, 400) + '…' : sym.signature)))
      dom.append(heading)
      const { file, from } = sym.def
      const meta = [file.package || (file.path || activeFile || docTitle) + ':' + file.text.slice(0, from).split('\n').length]
      if (sym.valuePreview) meta.push('= ' + sym.valuePreview)
      dom.append(el('small', null, meta.join(' · ')))
      if (sym.doc) dom.append(el('div', 'symbolDoc', sym.doc))
    } else if (labelDef) {
      heading.append(navGlyph(navIcons.definition), el('code', null, '<' + labelDef.name + '>'))
      dom.append(heading)
      const lineNo = labelDef.file.text.slice(0, labelDef.from).split('\n').length
      const useCount = lScope ? lScope.uses.length : 0
      dom.append(el('small', null, `${labelDef.file.path || activeFile || docTitle}:${lineNo} · ${t('nav.refsCount', { n: useCount })}`))
      if (labelDef.context) dom.append(el('div', 'symbolDoc', labelDef.context))
    } else if (isFileLink) {
      const targetPath = link.target.file.path
      heading.append(navGlyph(navIcons.document), el('code', null, targetPath))
      dom.append(heading)
      const expCount = index.exportsByFile.get(link.target.file)?.size || 0
      dom.append(el('small', null, t('nav.moduleExports', { n: expCount })))
    } else {
      heading.append(navGlyph(navIcons.citations), el('code', null, '@' + citation.name))
      dom.append(heading)
      const cached = typeof bibMetaMap !== 'undefined' && bibMetaMap.get(citation.name)
      let title = cached?.title || '', author = cached?.author || '', year = cached?.year || '', venue = cached?.venue || ''
      if (!title && !author) {
        for (const { path } of lastFiles) {
          if (!/\.bib$/i.test(path)) continue
          const entry = parseBib(bibReadSource(path) || '').find(e => e.key === citation.name)
          if (!entry) continue
          title = bibField(entry, 'title')?.value || ''
          author = bibField(entry, 'author')?.value || bibField(entry, 'editor')?.value || ''
          year = bibField(entry, 'year')?.value || ''
          venue = bibField(entry, 'journal')?.value || bibField(entry, 'booktitle')?.value || ''
          break
        }
      }
      if (year) heading.append(el('small', null, year))
      if (title) dom.append(el('div', 'symbolDoc', title))
      const sub = [author, venue].filter(Boolean).join(' · ')
      if (sub) dom.append(el('small', null, sub))
    }
    if (sym && !linked) return { dom }
    const actions = el('div', 'symbolActions')
    const action = (mode, label) => {
      const button = el('button', 'ibtn', label)
      button.prepend(navGlyph(mode === 'citations' || mode === 'references' ? navIcons.search : navIcons[mode] || navIcons.definition))
      button.onmousedown = e => e.preventDefault()
      button.onclick = () => {
        if (cm.state.doc === doc) projectTools(mode, '', pos)
      }
      actions.append(button)
    }
    action('definition', isBib ? t('nav.openEntry') : t('nav.definition'))
    if (isBib) action('citations', t('nav.usage'))
    else if (sym || labelDef) {
      action('references', t('nav.references'))
      if (window.navAvailable('rename')) action('rename', t('nav.rename'))
    }
    dom.append(actions)
    return { dom }
  } }
}
