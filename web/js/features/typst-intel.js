// --- Typst Language Intelligence: Signature Help, Built-in Hover, Smart Completions, Quick Fixes, Occurrence Highlights ---

function typstFormatBuiltinParam(p) {
  const name = p[0], flags = p[1] || 0
  const accepts = (Array.isArray(p[2]) ? p[2] : []).map(s => s.replace(/^(?:type|value):/, ''))
  const named = !!(flags & 2)
  const typeStr = accepts.length ? accepts.slice(0, 4).join(' | ') + (accepts.length > 4 ? ' | …' : '') : ''
  return { name, named, settable: !!(flags & 16), typeStr, accepts }
}

function typstCallAt(state, pos) { // find innermost unclosed call `#fn(...)` / `#mod.fn(...)` / `#set fn(...)` around pos
  const doc = state.doc
  if (doc.length > TYPST_INDEX_MAX) return null
  const start = Math.max(0, pos - 2048)
  const before = doc.sliceString(start, pos)
  const stack = [] // { open, idx }
  let inStr = false, esc = false
  for (let i = 0; i < before.length; i++) {
    const ch = before[i]
    if (inStr) {
      if (esc) { esc = false; continue }
      if (ch === '\\') { esc = true; continue }
      if (ch === '"') inStr = false
      continue
    }
    if (ch === '/' && before[i + 1] === '/') { const nl = before.indexOf('\n', i); if (nl < 0) break; i = nl; continue }
    if (ch === '/' && before[i + 1] === '*') { const end = before.indexOf('*/', i + 2); if (end < 0) break; i = end + 1; continue }
    if (ch === '"') { inStr = true; continue }
    if (ch === '(' || ch === '[' || ch === '{') stack.push({ ch, i })
    else if (ch === ')' || ch === ']' || ch === '}') {
      const want = { ')': '(', ']': '[', '}': '{' }[ch]
      if (stack.length && stack[stack.length - 1].ch === want) stack.pop()
    }
  }
  let openParen = null
  for (let k = stack.length - 1; k >= 0; k--) {
    if (stack[k].ch === '(') { openParen = stack[k].i; break }
  }
  if (openParen == null) return null
  const head = before.slice(0, openParen)
  const hm = head.match(/(?:#(?:set\s+)?|(?<![\p{ID_Continue}_.-]))([\p{ID_Start}_][\p{ID_Continue}_-]*(?:\.[\p{ID_Start}_][\p{ID_Continue}_-]*)*)\s*$/u)
  if (!hm) return null
  const fullName = hm[1]
  const argsStr = before.slice(openParen + 1)
  // Split top-level arguments inside argsStr
  const parts = []
  let pStart = 0, s2 = false, e2 = false, d2 = 0
  for (let i = 0; i < argsStr.length; i++) {
    const ch = argsStr[i]
    if (s2) {
      if (e2) { e2 = false; continue }
      if (ch === '\\') { e2 = true; continue }
      if (ch === '"') s2 = false
      continue
    }
    if (ch === '"') { s2 = true; continue }
    if (ch === '(' || ch === '[' || ch === '{') d2++
    else if ((ch === ')' || ch === ']' || ch === '}') && d2 > 0) d2--
    else if (ch === ',' && d2 === 0) { parts.push(argsStr.slice(pStart, i)); pStart = i + 1 }
  }
  parts.push(argsStr.slice(pStart))
  const usedNamed = new Set()
  let positionalCount = 0
  for (let i = 0; i < parts.length - 1; i++) {
    const nm = parts[i].match(/^\s*([\p{ID_Start}_][\p{ID_Continue}_-]*)\s*:/u)
    if (nm) usedNamed.add(nm[1])
    else if (parts[i].trim()) positionalCount++
  }
  const cur = parts[parts.length - 1]
  const curNamed = cur.match(/^\s*([\p{ID_Start}_][\p{ID_Continue}_-]*)\s*:/u)?.[1] || ''
  return {
    name: fullName,
    openPos: start + openParen,
    positionalIndex: positionalCount,
    activeNamed: curNamed,
    usedNamed,
    curArg: cur,
  }
}

function typstResolveSignature(state, pos, fullName) { // lookup builtin or user/imported function signature
  if (typeof typstBuiltinSignatures !== 'undefined' && Array.isArray(typstBuiltinSignatures[fullName])) {
    const params = typstBuiltinSignatures[fullName].map(typstFormatBuiltinParam)
    const doc = typeof T_DOC !== 'undefined' ? (T_DOC[fullName] || T_DOC[fullName.split('.').pop()] || '') : ''
    return { name: fullName, params, doc, builtin: true }
  }
  if (typeof editorIndex === 'function' && !tplName && state.doc.length <= TYPST_INDEX_MAX) {
    const text = state.doc.toString()
    if (text.includes('let') || text.includes('import')) {
      const { visible } = editorIndex(state, text, pos)
      const parts = fullName.split('.')
      const sym = parts.length === 2 ? visible.get(parts[0])?.members?.get(parts[1]) : visible.get(fullName)
      if (sym?.params?.length || sym?.signature) {
        return {
          name: fullName,
          params: (sym.params || []).map(p => ({ name: p.name, named: p.named, spread: p.spread, typeStr: p.defaultVal || '' })),
          doc: sym.doc || '',
          source: sym.def?.file?.path || '',
          builtin: false,
        }
      }
    }
  }
  return null
}

// --- Floating Signature Help popup ---
let sigHelpEl = null, sigHelpTimer = 0
function sigHelpHide() {
  clearTimeout(sigHelpTimer)
  sigHelpTimer = 0
  if (sigHelpEl) { sigHelpEl.remove(); sigHelpEl = null }
}
function sigHelpSchedule(view) {
  clearTimeout(sigHelpTimer)
  if (!view.hasFocus || !view.state.selection.main.empty || view.state.readOnly) { sigHelpHide(); return }
  if (window.__booted && !/\.typ$/i.test(tplName || tabName(activeFile))) { sigHelpHide(); return }
  sigHelpTimer = setTimeout(() => sigHelpPaint(view), 90)
}
function sigHelpPaint(view) {
  if (!view.hasFocus || !view.state.selection.main.empty || $('cmWrap')?.hidden || $('pop')?.style.display !== 'none') { sigHelpHide(); return }
  const pos = view.state.selection.main.head
  const call = typstCallAt(view.state, pos)
  if (!call) { sigHelpHide(); return }
  const sig = typstResolveSignature(view.state, pos, call.name)
  if (!sig || !sig.params.length) { sigHelpHide(); return }
  // Identify active parameter
  let activeIdx = -1
  if (call.activeNamed) activeIdx = sig.params.findIndex(p => p.name === call.activeNamed)
  else {
    let seenPos = 0
    for (let i = 0; i < sig.params.length; i++) {
      if (!sig.params[i].named || sig.params[i].spread) {
        if (seenPos === call.positionalIndex || sig.params[i].spread) { activeIdx = i; break }
        seenPos++
      }
    }
  }
  const coords = view.coordsAtPos(pos)
  if (!coords) { sigHelpHide(); return }
  const box = sigHelpEl || (sigHelpEl = el('div', 'typ-sigHelp'))
  box.replaceChildren()
  const head = el('div', 'sigHead')
  head.append(el('span', 'sigFn', sig.name), document.createTextNode('('))
  const shown = sig.params.slice(0, 10)
  if (activeIdx >= 10) shown.push(sig.params[activeIdx])
  shown.forEach((p, idx) => {
    if (idx) head.append(document.createTextNode(', '))
    const isAct = (idx < 10 ? idx === activeIdx : true) && activeIdx >= 0
    const span = el('span', 'sigParam')
    if (isAct) span.classList.add('active')
    span.textContent = (p.spread ? '..' : '') + p.name + (p.named ? ':' : '') + (p.typeStr ? ' ' + p.typeStr : '')
    head.append(span)
  })
  if (sig.params.length > 10) head.append(el('span', 'sigMore', ` +${sig.params.length - 10}`))
  head.append(document.createTextNode(')'))
  box.append(head)
  const activeParam = activeIdx >= 0 ? sig.params[activeIdx] : null
  if (activeParam?.typeStr) {
    box.append(el('div', 'sigDetail', `${activeParam.name}: ${activeParam.typeStr}`))
  } else if (sig.doc) {
    box.append(el('div', 'sigDetail', sig.doc.split('\n')[0]))
  }
  if (!box.isConnected) document.body.appendChild(box)
  const w = box.offsetWidth || 320, h = box.offsetHeight || 40
  const left = Math.max(8, Math.min(coords.left, innerWidth - w - 8))
  const above = coords.top - h - 8
  const top = above >= 8 ? above : Math.min(innerHeight - h - 8, coords.bottom + 8)
  box.style.left = left + 'px'
  box.style.top = top + 'px'
}

// --- Rich Built-in Hover (covers all 194+ Typst built-ins + parameter hover) ---
function typstBuiltinHover(view, pos) {
  const { state } = view
  const w = state.wordAt(pos)
  if (!w) return null
  const word = state.doc.sliceString(w.from, w.to)
  const line = state.doc.lineAt(pos)
  const beforeWord = line.text.slice(0, w.from - line.from)
  const qualMatch = beforeWord.match(/([\p{ID_Start}_][\p{ID_Continue}_-]*)\.$/u)
  const fullName = qualMatch ? qualMatch[1] + '.' + word : word
  // Hovering a named argument key inside a call? Show that parameter's accepted types/values!
  const afterWord = state.doc.sliceString(w.to, Math.min(state.doc.length, w.to + 4))
  if (/^\s*:/.test(afterWord)) {
    const call = typstCallAt(state, w.from)
    if (call) {
      const sig = typstResolveSignature(state, w.from, call.name)
      const pm = sig?.params.find(p => p.name === word)
      if (pm) {
        return { pos: w.from, end: w.to, above: true, create() {
          const dom = el('div', 'typ-hover typ-builtinHover')
          const head = el('div', 'bhSig')
          head.append(el('code', null, `${call.name}(${pm.name}: ${pm.typeStr || 'any'})`))
          dom.append(head)
          if (pm.settable) dom.append(el('small', null, t('editor.settableParam')))
          return { dom }
        } }
      }
    }
  }
  const sig = typeof typstBuiltinSignatures !== 'undefined' && (typstBuiltinSignatures[fullName] || typstBuiltinSignatures[word])
  const doc = typeof T_DOC !== 'undefined' ? (T_DOC[fullName] || T_DOC[word] || '') : ''
  if (!sig && !doc) return null
  return { pos: qualMatch ? w.from - qualMatch[0].length : w.from, end: w.to, above: false, create() {
    const dom = el('div', 'typ-hover typ-builtinHover')
    if (Array.isArray(sig)) {
      const params = sig.map(typstFormatBuiltinParam)
      const preview = params.slice(0, 6).map(p => p.name + (p.named ? ':' : '') + (p.typeStr ? ' ' + p.typeStr.split(' | ')[0] : '')).join(', ')
      const more = params.length > 6 ? `, … (+${params.length - 6})` : ''
      const head = el('div', 'bhSig')
      head.append(el('code', null, `#${typstBuiltinSignatures[fullName] ? fullName : word}(${preview}${more})`))
      dom.append(head)
    }
    if (doc) dom.append(el('div', 'bhDoc', doc))
    return { dom }
  } }
}

// --- Smart Completions (reachable cross-file labels, true module exports, user fn params, deduplicated show selectors) ---
const typstBuiltinLabelSet = typeof typstGlobalCompletions !== 'undefined' && Array.isArray(typstGlobalCompletions)
  ? new Set(typstGlobalCompletions.map(c => c.label))
  : new Set()

let typstModExpCache = null // { path, src, filesSig, out }
function typstModuleExports(targetPath) { // actual accessible module exports (top-level #let + re-exports, never function/block locals)
  if (typeof bibReadSource !== 'function' || typeof lastFiles === 'undefined') return null
  if (!lastFiles.some(f => f.path === targetPath)) return null
  const src = bibReadSource(targetPath)
  if (!src || src.length > TYPST_INDEX_MAX) return null
  const filesSig = typeof typstProjectTypSig === 'function' ? typstProjectTypSig() : null
  if (filesSig !== null && typstModExpCache && typstModExpCache.path === targetPath && typstModExpCache.src === src && typstModExpCache.filesSig === filesSig) {
    return typstModExpCache.out
  }
  const target = { path: targetPath, text: src, folder: splitEntryPath(targetPath).dir }
  const sources = [target]
  for (const { path } of lastFiles) {
    if (path === targetPath || !/\.typ$/i.test(path)) continue
    sources.push({ path, folder: splitEntryPath(path).dir })
  }
  const idx = typstIndex(sources, target, src.length)
  const out = idx.exportsByFile.get(target) || null
  if (filesSig !== null) typstModExpCache = { path: targetPath, src, filesSig, out }
  return out
}

let typstReachLblCache = null // { doc, tab, docId, folder, main, filesSig, out }
function typstReachableLabels(state, doc) { // <label> definitions ONLY from the open file + files reachable via static #include
  const out = new Map()
  if (doc.length > TYPST_INDEX_MAX) return out
  const isTab = typeof activeFile === 'string' && !!activeFile
  const mText = isTab && docId ? (typeof mainText === 'function' ? mainText() : (typeof shadow === 'string' ? shadow : '')) : ''
  const filesSig = typeof typstProjectTypSig === 'function' ? typstProjectTypSig() : null
  const folder = isTab ? splitEntryPath(activeFile).dir : (typeof docFolder === 'string' ? docFolder : '')
  if (filesSig !== null && typstReachLblCache && typstReachLblCache.doc === doc && typstReachLblCache.tab === (isTab ? activeFile : '')
    && typstReachLblCache.docId === (docId || '') && typstReachLblCache.folder === folder
    && typstReachLblCache.main === mText && typstReachLblCache.filesSig === filesSig) {
    return typstReachLblCache.out
  }
  const curText = doc.toString()
  const current = isTab
    ? { path: activeFile, text: curText, tree: CMV.syntaxTree(state), folder }
    : { doc_id: docId || '__cur__', text: curText, tree: CMV.syntaxTree(state), folder }
  const sources = [current]
  if (isTab && docId && mText && mText.length <= TYPST_INDEX_MAX) {
    sources.push({ doc_id: docId, text: mText, folder: typeof docFolder === 'string' ? docFolder : '' })
  }
  if (typeof lastFiles !== 'undefined' && typeof bibReadSource === 'function') {
    for (const { path } of lastFiles) {
      if (path === activeFile || !/\.typ$/i.test(path)) continue
      const src = bibReadSource(path)
      if (src && src.length <= TYPST_INDEX_MAX) sources.push({ path, text: src, folder: splitEntryPath(path).dir })
    }
  }
  // Main doc only needs its own transitive #include closure; a .typ tab needs full include graph to find parent roots.
  const idx = typstIndex(sources, isTab ? null : current, curText.length)
  const { files } = idx.reachableFor(current)
  for (const l of idx.labels) {
    if (!files.has(l.file)) continue
    const fileLabel = l.file === current ? '' : (l.file.path || (typeof docTitle === 'string' ? docTitle : ''))
    if (!out.has(l.name) || (fileLabel === '' && out.get(l.name).file !== '')) {
      out.set(l.name, { name: l.name, file: fileLabel, context: l.context || '' })
    }
  }
  if (filesSig !== null) typstReachLblCache = { doc, tab: isTab ? activeFile : '', docId: docId || '', folder, main: mText, filesSig, out }
  return out
}

function typstIntelComplete(ctx, before, blocked) {
  const pos = ctx.pos, doc = ctx.state.doc
  if (doc.length > TYPST_INDEX_MAX) return null

  // 1. `#import "file.typ": a, |` -> suggest ONLY actual accessible module exports (never locals)
  const impItems = before.match(/#import\s+"([^"\n]+)"\s*:\s*([^;\n]*)$/)
  if (impItems && (!blocked || blocked === 'Error') && typeof bibRef === 'function') {
    const folder = activeFile ? splitEntryPath(activeFile).dir : docFolder
    const targetPath = bibRef(impItems[1], folder)
    const exportsMap = typstModuleExports(targetPath)
    if (exportsMap) {
      const already = new Set(impItems[2].split(',').slice(0, -1).map(s => s.trim().split(/\s+as\s+/)[0]).filter(Boolean))
      const tail = (impItems[2].split(',').pop() || '').trimStart()
      const q = tail.toLowerCase()
      const opts = []
      for (const [nm, sym] of exportsMap) {
        if (!sym || already.has(nm) || !nm.toLowerCase().includes(q)) continue
        const isFn = !!sym.signature
        const isNs = !sym.def && !!sym.members
        opts.push({
          label: nm,
          type: isFn ? 'function' : isNs ? 'namespace' : 'variable',
          detail: [sym.signature, sym.def?.file?.path || targetPath].filter(Boolean).join(' · '),
          info: sym.doc || undefined,
          boost: 85,
        })
      }
      if (!already.size && !q) opts.push({ label: '*', type: 'keyword', detail: t('editor.importAll'), boost: 70 })
      if (opts.length) return { from: pos - tail.length, options: opts.slice(0, 50) }
    }
  }

  // 2. `#show |` -> suggest Typst element selectors without duplicating vendor built-ins
  const sh = before.match(/#show[ \t]+([\p{ID_Continue}_.-]*)$/u)
  if (sh && (!blocked || blocked === 'Error')) {
    const q = sh[1].toLowerCase()
    const opts = T_SHOW_SELECTORS
      .filter(l => (!q || !typstBuiltinLabelSet.has(l)) && l.toLowerCase().includes(q)) // when typing a prefix, vendor already offers plain builtins like `heading`
      .map(label => ({ label, type: 'class', detail: t('editor.showSelector'), boost: 65 }))
    if (opts.length) return { from: pos - sh[1].length, options: opts }
  }

  // 3. Cross-file `<label>` completions for `@` (strictly scoped to reachable #include documents)
  const at = before.match(/@([\p{ID_Continue}_:.-]*)$/u)
  if (at && (!blocked || blocked === 'Ref')) {
    const q = at[1].toLowerCase()
    const opts = []
    if (typeof lastFiles !== 'undefined' && lastFiles.some(f => f.path !== activeFile && /\.typ$/i.test(f.path))) {
      const labels = typstReachableLabels(ctx.state, doc)
      for (const l of labels.values()) {
        if (!l.file || !l.name.toLowerCase().includes(q)) continue // current-file labels come from vendor
        opts.push({ label: l.name, type: 'label', detail: [l.file, l.context.slice(0, 36)].filter(Boolean).join(' · '), boost: 62 })
      }
    }
    if (opts.length) return { from: pos - at[1].length, filter: false, options: opts.slice(0, 50) }
  }

  // 4. User-defined / imported function named-parameter completions inside `#myfn(|`
  if ((!blocked || blocked === 'Error') && !/#[\p{ID_Continue}_-]*$/u.test(before)) {
    const call = typstCallAt(ctx.state, pos)
    if (call && !call.activeNamed && !call.curArg.includes(':') && !call.curArg.includes('#')) {
      const isBuiltin = typeof typstBuiltinSignatures !== 'undefined' && Array.isArray(typstBuiltinSignatures[call.name])
      if (!isBuiltin) {
        const sig = typstResolveSignature(ctx.state, pos, call.name)
        if (sig?.params?.length) {
          const wm = call.curArg.match(/([\p{ID_Continue}_-]*)$/u)
          const pre = (wm ? wm[1] : '').toLowerCase()
          const opts = sig.params
            .filter(p => p.named && !p.spread && !call.usedNamed.has(p.name) && p.name.toLowerCase().includes(pre))
            .map(p => ({
              label: p.name,
              apply: (view, completion, from, to) => {
                const hasColon = /^\s*:/.test(view.state.sliceDoc(to, to + 4))
                const ins = hasColon ? p.name : p.name + ': '
                view.dispatch({ changes: { from, to, insert: ins }, selection: { anchor: from + ins.length }, userEvent: 'input.complete' })
              },
              type: 'property',
              detail: p.typeStr || t('editor.param'),
              boost: 75,
            }))
          if (opts.length) return { from: pos - (wm ? wm[1].length : 0), filter: false, options: opts.slice(0, 30) }
        }
      }
    }
  }

  return null
}

// --- Diagnostic Quick Fixes (Typst compiler hints + fuzzy local/import/label/font suggestions) ---
function typstEditDist(a, b) { // bounded Levenshtein distance for short identifier typo fixes
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > 3) return 99
  const m = a.length, n = b.length
  let prev = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i++) {
    const cur = [i]
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
    }
    prev = cur
  }
  return prev[n]
}

function typstClosest(needle, candidates, maxDist = 2) {
  const q = needle.toLowerCase()
  let best = null, bd = maxDist + 1
  for (const c of candidates) {
    if (!c || c === needle) continue
    const d = typstEditDist(q, c.toLowerCase())
    if (d < bd) { bd = d; best = c }
  }
  return best
}

function typstQuickFixes(doc, diag, from, to) { // return [{ name, apply(view) }] for actionable Typst errors
  const msg = String(diag?.message || '')
  const hints = Array.isArray(diag?.hints) ? diag.hints.map(String) : []
  const fixes = []
  const replaceFix = (label, next, a = from, b = to) => ({
    name: label,
    apply(view) {
      view.dispatch({ changes: { from: a, to: b, insert: next }, selection: { anchor: a + next.length } })
      view.focus()
    },
  })

  // 1. Compiler hint: "did you mean `foo`?" or "did you mean 'foo'?"
  for (const h of [msg, ...hints]) {
    const m = h.match(/did you mean [`'"]?([\p{ID_Start}_][\p{ID_Continue}_.-]*)[`'"]?\??/iu)
    if (m && to > from) {
      fixes.push(replaceFix(t('editor.fixReplace', { name: m[1] }), m[1]))
      break
    }
  }

  // 2. "unknown variable: foo" -> auto-import from project module exports ONLY (never locals) OR closest builtin
  const unkVar = msg.match(/unknown variable:\s*([\p{ID_Start}_][\p{ID_Continue}_-]*)/u)
  if (unkVar) {
    const name = unkVar[1]
    if (typeof lastFiles !== 'undefined') {
      for (const { path } of lastFiles) {
        if (path === activeFile || !/\.typ$/i.test(path)) continue
        const exportsMap = typstModuleExports(path)
        if (exportsMap && exportsMap.has(name)) {
          const ref = typeof refTo === 'function' ? refTo(path) : path
          const stmt = `#import "${ref}": ${name}\n`
          fixes.push({
            name: t('editor.fixImport', { name, file: ref }),
            apply(view) { view.dispatch({ changes: { from: 0, to: 0, insert: stmt } }); view.focus() },
          })
          break
        }
      }
    }
    if (!fixes.length && typeof typstGlobalCompletions !== 'undefined' && to > from) {
      const closest = typstClosest(name, typstGlobalCompletions.map(c => c.label))
      if (closest) fixes.push(replaceFix(t('editor.fixReplace', { name: closest }), closest))
    }
  }

  // 3. "label `<foo>` does not exist" -> closest reachable label ONLY (open doc + static #includes, never unrelated files)
  const unkLbl = msg.match(/label\s+`?<([^>`]+)>`?\s+does not exist/i)
  if (unkLbl && to > from) {
    const bad = unkLbl[1]
    const span = doc.sliceString(from, to)
    const all = []
    if (typeof cm !== 'undefined' && cm?.state?.doc === doc) {
      for (const name of typstReachableLabels(cm.state, doc).keys()) all.push(name)
    } else {
      const cur = { doc_id: '__cur__', text: doc.toString(), folder: typeof docFolder === 'string' ? docFolder : '' }
      const srcs = [cur]
      if (typeof lastFiles !== 'undefined' && typeof bibReadSource === 'function') {
        for (const { path } of lastFiles) {
          if (path === activeFile || !/\.typ$/i.test(path)) continue
          const s = bibReadSource(path)
          if (s && s.length <= TYPST_INDEX_MAX) srcs.push({ path, text: s, folder: splitEntryPath(path).dir })
        }
      }
      const idx = typstIndex(srcs, cur, cur.text.length)
      const { files } = idx.reachableFor(cur)
      for (const l of idx.labels) if (files.has(l.file)) all.push(l.name)
    }
    const closest = typstClosest(bad, all, 3)
    if (closest) {
      const next = span.startsWith('@') ? '@' + closest : span.startsWith('<') ? '<' + closest + '>' : closest
      fixes.push(replaceFix(t('editor.fixReplace', { name: next }), next))
    }
  }

  // 4. "unknown font family: Foo" -> closest available font
  const unkFont = msg.match(/unknown font family:\s*([^\n]+)/i)
  if (unkFont && typeof availableFonts === 'function' && to > from) {
    const closest = typstClosest(unkFont[1].trim(), availableFonts().map(f => f.family), 3)
    if (closest) {
      const span = doc.sliceString(from, to)
      const quoted = /^["']/.test(span) ? `"${closest}"` : closest
      fixes.push(replaceFix(t('editor.fixReplace', { name: closest }), quoted))
    }
  }

  return fixes.slice(0, 3)
}

// --- Same-Symbol Occurrence Highlighting (viewport-bounded, zero lag on big docs) ---
const T_KW_SET = typeof T_KW !== 'undefined' ? new Set(T_KW) : new Set()
const SYM_HIT_MARK = Decoration.mark({ class: 'cm-symHit' })
const symHighlightPlugin = CMV.ViewPlugin.fromClass(class {
  constructor(view) { this.decos = this.build(view) }
  update(u) {
    if (u.selectionSet || u.docChanged || u.viewportChanged) this.decos = this.build(u.view)
  }
  build(view) {
    const { state } = view
    if (!state.selection.main.empty || state.doc.length > 250000) return Decoration.none
    if (window.__booted && !/\.typ$/i.test(tplName || tabName(activeFile))) return Decoration.none
    const head = state.selection.main.head
    const tree = CMV.syntaxTree(state)
    const node = tree.resolveInner(head, -1)
    let kind = node.name, name = ''
    if (kind === 'Ident') name = state.doc.sliceString(node.from, node.to)
    else if (kind === 'Label') name = state.doc.sliceString(node.from + 1, node.to - 1)
    else if (kind === 'RefMarker') name = state.doc.sliceString(node.from + 1, node.to)
    else return Decoration.none
    if (name.length < 2 || T_KW_SET.has(name)) return Decoration.none
    const isLabel = kind === 'Label' || kind === 'RefMarker'
    const nLen = name.length
    const hits = []
    for (const range of view.visibleRanges) {
      tree.iterate({ ...range, enter(n) {
        if (isLabel) {
          if (n.name === 'Label' && n.to - n.from === nLen + 2 && state.doc.sliceString(n.from + 1, n.to - 1) === name) hits.push(SYM_HIT_MARK.range(n.from, n.to))
          else if (n.name === 'RefMarker' && n.to - n.from === nLen + 1 && state.doc.sliceString(n.from + 1, n.to) === name) hits.push(SYM_HIT_MARK.range(n.from, n.to))
        } else if (n.name === 'Ident' && n.to - n.from === nLen && state.doc.sliceString(n.from, n.to) === name) {
          hits.push(SYM_HIT_MARK.range(n.from, n.to))
        }
      } })
    }
    return hits.length >= 2 ? Decoration.set(hits, true) : Decoration.none
  }
}, { decorations: v => v.decos })

if (typeof cm !== 'undefined' && typeof intelComp !== 'undefined') {
  cm.dispatch({ effects: intelComp.reconfigure(symHighlightPlugin) })
}
