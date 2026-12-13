// Resolve lexical identifiers against static local imports. Keep the actual source offsets
// (UTF-16, like CodeMirror); prose, comments, strings and named argument keys aren't uses.
function typstIndex(sources, cursor = null, pos = 0) {
  const modules = new Map(sources.filter(s => s.path).map(s => [s.path, s]))
  const symbols = [], citations = [], links = [], fileNames = new Map(), visited = new Map()
  const wildcardImporters = new Map()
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
      if (!sym?.def) return
      const hit = span(n)
      links.push({ ...hit, target: sym.def })
      if (!alias) sym.uses.push(hit)
    }
    const scoped = /^(CodeBlock|ContentBlock|Closure|ForLoop)$/
    const bindings = new Set(), pending = new Map()
    const tree = file.tree || typstParser.parse(text)
    tree.iterate({
      to: file === cursor ? pos : text.length,
      enter(node) {
        const n = node.node, parent = n.parent, scope = scopes.at(-1)
        if (scoped.test(n.name)) scopes.push(new Map(scope))
        if (file === cursor && n.from <= pos && pos <= n.to) visible = scopes.at(-1)
        if (n.name === 'ModuleImport' || n.name === 'ModuleInclude') {
          const str = n.getChild('Str')
          if (!str || word(str).startsWith('"@')) return false
          const path = bibRef(word(str).slice(1, -1), file.folder)
          const target = modules.get(path)
          if (!target || !/\.typ$/i.test(path)) return false
          links.push({ ...span(str), target: { file: target, from: 0, to: 0 } })
          if (n.name === 'ModuleInclude') return false
          const members = scan(target), items = n.getChild('ImportItems')
          const key = n.getChild('Ident')
          if (key || (!items && !n.getChild('Star'))) {
            const name = key ? word(key) : path.split('/').pop().slice(0, -4)
            names.add(name); scope.set(name, { members })
          }
          if (n.getChild('Star')) {
            if (!wildcardImporters.has(target)) wildcardImporters.set(target, [])
            wildcardImporters.get(target).push(file)
            for (const [key, value] of members) {
              names.add(key); scope.set(key, value)
            }
          } else if (items) {
            for (let item = items.firstChild; item; item = item.nextSibling) {
              const alias = item.name === 'RenamedImportItem' && item.getChild('Ident'), original = item.getChild('ImportItemPath') || item
              if (original.name !== 'ImportItemPath') continue
              const sym = members.get(word(original))
              use(original, sym, sym?.alias)
              const local = alias || original
              names.add(word(local))
              scope.set(word(local), local === original ? sym : { ...sym, alias: true })
              if (local !== original) use(local, sym, true)
            }
          }
          return false
        }
        if (n.name === 'LetBinding') {
          if (n.getChild('Destructuring')) return
          const fn = n.getChild('Closure'), id = n.getChild('Ident') || fn?.firstChild
          if (id?.name !== 'Ident') return
          const def = span(id), params = fn?.getChild('Params')
          const sym = { def, uses: [], signature: params ? word(params) : '' }
          symbols.push(sym); bindings.add(id.from); use(id, sym)
          // A value initializer can still refer to the old binding. Named functions can recurse.
          if (fn?.from === id.from) scope.set(def.name, sym)
          else pending.set(n.from, sym)
        }
        if (n.name === 'RefMarker' || (n.name === 'Label' && parent.name === 'Args' && word(parent.parent.firstChild) === 'cite')) {
          citations.push({ ...span(n), name: word(n).slice(1, n.name === 'Label' ? -1 : undefined) })
        }
        if (n.name !== 'Ident') return
        const key = word(n)
        const first = parent.firstChild.from === n.from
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
          ? scope.get(word(parent.firstChild))?.members?.get(key) : scope.get(key)
        use(n, sym, sym?.alias)
      },
      leave(n) {
        if (scoped.test(n.name)) scopes.pop()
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
  // A new name can propagate through wildcard imports even where the old one was shadowed.
  function renameNames(sym) {
    const names = new Set(), files = new Set(sym.uses.map(hit => hit.file))
    for (const file of files) {
      for (const importer of wildcardImporters.get(file) || []) files.add(importer)
      for (const name of fileNames.get(file)) names.add(name)
    }
    return names
  }
  return { symbols, citations, links, renameNames, visible }
}

function editorIndex(state, text, pos) {
  const current = { doc_id: docId, text, tree: CMV.syntaxTree(state), folder: activeFile ? splitEntryPath(activeFile).dir : docFolder }
  const sources = [current]
  for (const { path } of lastFiles) {
    if (path === activeFile || !/\.typ$/i.test(path)) continue
    sources.push({ path, folder: splitEntryPath(path).dir })
  }
  return typstIndex(sources, current, pos)
}

function importedOptions(state, pos, prefix, qualifier = '') {
  const text = state.doc.toString()
  if (!text.includes('import') || tplName) return []
  const { visible } = editorIndex(state, text, pos)
  const options = []
  for (const [name, sym] of (qualifier ? visible.get(qualifier)?.members || [] : visible)) {
    if (!sym?.def?.file.path || !name.toLowerCase().includes(prefix.toLowerCase())) continue
    options.push({ label: (qualifier ? '' : '#') + name, type: sym.signature ? 'function' : 'variable',
      detail: [sym.signature, sym.def.file.path].filter(Boolean).join(' · '), boost: 80,
      ...(sym.signature && { apply: parenApply }) })
  }
  return options
}

function symbolHover(state, pos) {
  const { doc } = state
  if (doc.length > 100000) return null
  const node = CMV.syntaxTree(state).resolveInner(pos, -1)
  if (!['Ident', 'RefMarker', 'Label'].includes(node.name)) return null
  const index = editorIndex(state, doc.toString(), pos)
  const at = hit => hit.file.doc_id && hit.from <= pos && pos <= hit.to
  const citation = index.citations.find(at)
  const link = index.links.find(at)
  const sym = link && index.symbols.find(s => s.def === link.target)
  if (!sym && !(citation && bibKeys.includes(citation.name))) return null
  const hit = citation || link
  return { pos: hit.from, end: hit.to, above: true, create() {
    const dom = el('div', 'typ-hover navSymbol')
    const heading = el('div', 'symbolName')
    heading.append(navGlyph(sym ? navIcons.editor : navIcons.citations),
      el('code', null, sym ? '#let ' + sym.def.name + sym.signature : '@' + citation.name))
    dom.append(heading)
    if (sym) {
      const { file, from } = sym.def
      dom.append(el('small', null, (file.path || activeFile || docTitle) + ':' + file.text.slice(0, from).split('\n').length))
    } else {
      for (const { path } of lastFiles) {
        if (!/\.bib$/i.test(path)) continue
        const entry = parseBib(bibReadSource(path) || '').find(e => e.key === citation.name)
        if (!entry) continue
        const title = bibField(entry, 'title')?.value, year = bibField(entry, 'year')?.value
        if (year) heading.append(el('small', null, year))
        heading.title = [title, path].filter(Boolean).join(' · ')
        break
      }
    }
    const actions = el('div', 'symbolActions')
    const action = (mode, label) => {
      const button = el('button', 'ibtn', label)
      button.prepend(navGlyph(mode === 'citations' ? navIcons.search : navIcons[mode]))
      button.onmousedown = e => e.preventDefault()
      button.onclick = () => {
        if (cm.state.doc === doc) projectTools(mode, '', pos)
      }
      actions.append(button)
    }
    action('definition', citation ? t('nav.openEntry') : t('nav.definition'))
    if (citation) action('citations', t('nav.usage'))
    else if (window.navAvailable('rename')) action('rename', t('nav.rename'))
    dom.append(actions)
    return { dom }
  } }
}
