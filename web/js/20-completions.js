// Personal templates: global per account (API), all kinds in one list (.typ/.bib/.csv/...)
// myTpl = OWN shelf (editable). The open document compiles against its project files instead (see loadProjectFiles).
let myTpl = []
let docProject = '', docResReadonly = true
let tplLoadN = 0, tplLoadP = null
async function loadTpl() { // list only: never touches editor text (SSE-safe, dirty editors survive)
  const n = ++tplLoadN, who = user
  let p = tplLoadP = (async () => {
    try {
      const r = await api('GET', '/api/templates')
      if (n !== tplLoadN || who !== user) return
      myTpl = r.templates
    } catch (e) { return } // offline/error: keep the known shelf
    paintTpls()
    if (docId) queueRender()
  })()
  await p
  while (p !== tplLoadP) { p = tplLoadP; await p } // superseded: wait for the list that really lands (callers open against it)
}
const fileRefs = () => lastFiles.map(f => refTo(f.path)) // completion labels: as the open text would quote them
const RES_EXT = { template: '.typ', library: '.bib', table: '.csv', resource: '.typ', data: '.json' }
const resKind = t => (t && t.kind) || (((t || {}).name || '').toLowerCase().endsWith('.bib') ? 'library' : ((t || {}).name || '').toLowerCase().endsWith('.csv') ? 'table' : 'template')
const resOf = kind => (kind === 'resource' ? myTpl : myTpl.filter(t => resKind(t) === kind)).slice().sort((a, b) => a.name.localeCompare(b.name))
// Project-only completions (vendor typst_lezer handles the Typst language itself:
// builtins, params, let-scope, document labels). Returns null everywhere else so
// the vendor source answers alone. Triggers: file paths in "..." strings,
// #ref(<label>, #cite(<key>, @bib key, Ctrl-Space/Tab file fallback.
// Typst control keywords (stable language, not in vendor function data)
const T_KW = 'set show let import include context if else for while return break continue in and or not as'.split(' ')
// F10 snippets: Typst blocks with tabstops (additive to vendor completions)
const T_SNIP = [
  ['#fig', '#figure(caption: [${cap}])[${body}]'],
  ['#tbl', '#table(columns: (${cols}))[${body}]'],
  ['#img', '#image("${file}", width: ${w}%)'],
  ['#math', '$${x}$'],
  ['#head', '= ${title}'],
  ['#code', '```${lang}\n${body}\n```'],
].map(([label, template]) => snippetCompletion(template, { label, type: 'snippet', boost: 45 }))
// Functions insert with parens (cursor inside): vendor options carry no apply,
// but unique() keeps object refs, so enhancing the shared arrays affects the vendor source (no wrapper, no dupes)
const parenApply = (view, completion, from, to) => {
  const ins = completion.label, next = view.state.sliceDoc(to, to + 1)
  if (next === '(' || next === '[' || next === '{') { // already a call/content: keep the name only
    view.dispatch({ changes: { from, to, insert: ins }, selection: { anchor: from + ins.length }, userEvent: 'input.complete' })
    return
  }
  view.dispatch({ changes: { from, to, insert: ins + '()' }, selection: { anchor: from + ins.length + 1 }, userEvent: 'input.complete' })
}
for (const arr of [typstGlobalCompletions, typstMathCompletions])
  if (arr) for (const c of arr) if (c && c.type === 'function' && !c.apply) { c.apply = parenApply; delete c.commitCharacters } // no (-commit: apply already adds (); typed ( pairs via closeBrackets
const T_BLOCKED = new Set(['Shebang', 'LineComment', 'BlockComment', 'Raw', 'Str', 'Link', 'Label', 'Ref', 'Error']) // mirror of vendor blockedNodes + Error
function typstComplete(ctx) {
  if (window.__booted && !/\.typ$/i.test(tplName || tabName(activeFile))) return null
  const pos = ctx.pos
  const doc = ctx.state.doc, before = doc.sliceString(Math.max(0, pos - 1024), pos)
  const tree = CMV.syntaxTree(ctx.state)
  let blocked = null
  for (let n = tree.resolveInner(pos, -1); n; n = n.parent) {
    if (['LineComment', 'BlockComment', 'Raw', 'Link', 'Shebang'].includes(n.name)) return null
    if (T_BLOCKED.has(n.name)) blocked = n.name
  }
  const ranked = (items, query, preferred) => {
    const q = query.toLowerCase(), matches = []
    for (const label of new Set(items)) {
      const s = label.toLowerCase(), base = s.slice(s.lastIndexOf('/') + 1)
      let rank = s === q ? 0 : s.startsWith(q) ? 1 : base.startsWith(q) ? 2 : s.includes(q) ? 3 : 4
      if (rank === 4) {
        if (q.length < 3) continue
        let i = 0
        for (const ch of s) if (ch === q[i]) i++
        if (i < q.length) continue
      }
      if (preferred && !preferred.test(s)) rank += 2
      matches.push({ label, rank })
    }
    return matches.sort((a, b) => a.rank - b.rank).slice(0, 50).map(m => m.label)
  }
  const quoted = before.match(/\b(import|include|image|bibliography|read|csv|json|yaml|toml|xml)(?:\s*\(\s*|\s+)"([^"\n]*)$/)
  const imp = quoted || before.match(/#(import|include)[ \t]+([\p{ID_Continue}./-]*)$/u)
  if (imp && (quoted || !blocked || blocked === 'Error')) {
    const ext = { import: /\.typ$/, include: /\.typ$/, image: /\.(png|jpe?g|gif|svg|webp|pdf)$/, bibliography: /\.(bib|ya?ml)$/, csv: /\.csv$/, json: /\.json$/, yaml: /\.ya?ml$/, toml: /\.toml$/, xml: /\.xml$/ }
    const files = ranked(fileRefs(), imp[2], ext[imp[1]])
    const after = doc.sliceString(pos, pos + 1024)
    // A missing closing quote must not consume the next command's opening quote.
    const from = pos - imp[2].length
    const start = quoted ? from - 1 : from
    const token = tree.resolveInner(start, 1)
    const suffix = token?.name === 'Str' && token.from === start && token.to >= pos ? doc.sliceString(pos, token.to) : ''
    const recovery = token?.nextSibling || token?.parent?.nextSibling
    const borrowedQuote = /\/\/|\/\*/.test(suffix) || (recovery?.name === 'Error' && recovery.from === token.to &&
      (/#[\p{ID_Start}_][\p{ID_Continue}.-]*(?:\s|\(|\[)/u.test(suffix) || /(?:,\s*(?:[\w-]+\s*:\s*)?|[)\]}]\s*\+\s*)"$/.test(suffix)))
    const to = suffix && !borrowedQuote ? token.to : pos + after.match(/^"?(?:[\p{ID_Continue}.-]|\/(?![/*]))*/u)[0].length
    const options = files.map(label => {
      const path = typstStr(label)
      return { label, type: 'file', apply: quoted ? path.slice(1) : path }
    })
    if (!quoted && !imp[2] && !options.length) options.push(snippetCompletion('"${}"', { label: '"..."', type: 'file' }))
    return options.length ? { from, to, filter: false, options } : null
  }
  const labelEnd = () => pos + doc.sliceString(pos, pos + 1024).match(/^[\p{ID_Continue}:.-]*>?/u)[0].length
  const rf = before.match(/#ref\s*\(\s*(<?)([\p{ID_Continue}_:.-]*)$/u)
  if (rf) { // after #ref(: labels from doc (vendor covers @label, not the #ref( form)
    const labels = [], out = []
    tree.iterate({ enter(n) {
      if (n.name !== 'Label') return
      const parent = n.node.parent
      // An unfinished #ref(< can absorb later definitions into its argument list.
      const recovered = parent.name === 'Args' && parent.from < pos && n.from > pos && parent.firstChild?.name === 'Error'
      if (recovered || parent.name === 'Typst' || parent.name === 'Markup') labels.push(doc.sliceString(n.from + 1, n.to - 1))
    } })
    for (const name of ranked(labels, rf[2])) out.push({ label: '<' + name + '>', type: 'label' })
    return out.length ? { from: pos - rf[2].length - rf[1].length, to: labelEnd(), filter: false, options: out } : null
  }
  const ct = before.match(/#cite\w*\(\s*<([^>\s]*)$/) // #cite(<: keys from all .bib (see shadowAll; vendor has no .bib view)
  if (ct) {
    if (!bibKeys.length) return null
    const out = ranked(bibKeys, ct[1]).map(k => ({ label: k, type: 'citation', detail: t('editor.citation'), apply: k + '>' }))
    return out.length ? { from: pos - ct[1].length, to: labelEnd(), filter: false, options: out } : null
  }
  const fc = matchFontContext(before, pos)
  const sr = (() => { // innermost unclosed `#set FUNC(` (nesting-aware; parens in strings ignored)
    const re = /#set\s+([\w.]+)\s*\(/g
    let m, last = null
    while ((m = re.exec(before))) last = m
    if (!last) return null
    const args = before.slice(last.index + last[0].length)
    const pairs = { ')': '(', ']': '[', '}': '{' }, stack = []
    for (const ch of args.replace(/"(\\.|[^"\\\n])*"?/g, '')) { // strings (escapes aware) don't count
      if (ch === '(' || ch === '[' || ch === '{') stack.push(ch)
      else if (pairs[ch]) {
        if (!stack.length) return null // call already closed
        if (stack[stack.length - 1] === pairs[ch]) stack.pop() // matched; stray closers in content ignored
      }
    }
    return stack.length ? null : { name: last[1], args }
  })()
  const at = before.match(/@([\p{ID_Continue}_:.-]*)$/u) // @: keys from all .bib (vendor's label list is document-only)
  const kwm = before.match(/#([\p{ID_Continue}_-]*)$/u)
  const member = before.match(/#([\p{ID_Continue}_-]+)\.([\p{ID_Continue}_-]*)$/u)
  if (fc) {
    const fonts = availableFonts()
    if (fonts.length) {
      const q = fc.query.toLowerCase()
      const srcDetail = s => s === 'project' ? t('editor.fontProject') : s === 'server' ? t('editor.fontServer') : t('editor.fontBuiltin')
      const srcBoost = s => s === 'project' ? 2 : s === 'server' ? 1 : 0
      const out = []
      for (const f of fonts) {
        if (fc.used.has(f.family.toLowerCase())) continue
        if (!f.family.toLowerCase().includes(q)) continue
        const quotedVal = typstStr(f.family)
        const pre = q && f.family.toLowerCase().startsWith(q) ? 10 : 0
        out.push({
          label: f.family,
          type: 'enum',
          detail: srcDetail(f.source),
          boost: 55 + pre + srcBoost(f.source),
          apply: (view, completion, from, to) => { // auto-quote with straight quotes (Typst strings) and consume an existing closing quote
            const end = /["“”]/.test(view.state.sliceDoc(to, to + 1)) ? to + 1 : to
            view.dispatch({ changes: { from, to: end, insert: quotedVal }, selection: { anchor: from + quotedVal.length }, userEvent: 'input.complete' })
          },
        })
      }
      if (out.length) {
        out.sort((a, b) => (b.boost - a.boost) || a.label.localeCompare(b.label))
        return { from: fc.from, filter: false, options: out.slice(0, 80) }
      }
    }
  }
  if (at && (!blocked || blocked === 'Ref') && bibKeys.length) { // refs and citations share .bib keys; vendor adds the document's <labels>
    const out = ranked(bibKeys, at[1]).map(k => ({ label: k, type: 'citation', detail: t('editor.citation') }))
    if (out.length) return { from: pos - at[1].length, filter: false, options: out }
  }
  if (sr && typeof typstBuiltinSignatures !== 'undefined') { // set-rule gaps: vendor hides non-settable flags (paper, gutter, radius...) although valid
    const sig = typstBuiltinSignatures[sr.name]
    if (Array.isArray(sig)) {
      let flat = sr.args.replace(/"(\\.|[^"\\\n])*"?/g, '""') // strings blanked: commas/colons inside don't split
      const grpRe = /\([^()]*\)|\[[^\[\]]*\]|\{[^{}]*\}/g
      for (let k = 0; k < 6; k++) { const nx = flat.replace(grpRe, ''); if (nx === flat) break; flat = nx } // nested groups stripped for analysis (positions stay original)
      const cur = flat.split(',').pop()
      const trail = (sr.args.match(/("[^"\n]*|[\p{ID_Continue}_:.-]*)$/u) || [])[1] || '' // full partial incl. `:` (vendor-token level): `a:b` matches nothing instead of corrupting via truncated `b`
      const vmName = (cur.match(/([\p{ID_Start}_][\p{ID_Continue}_-]*)\s*:[^:]*$/u) || [])[1]
      const pm = vmName && sig.find(p => p[0] === vmName && (p[1] & 16) === 0 && Array.isArray(p[2])) // gap params only: settable values come from the vendor (no dupes)
      if (pm) { // value after `name:`: paper sizes etc. (vendor shows nothing here for gap params)
        const quoted = trail.charCodeAt(0) === 34, q = (quoted ? trail.slice(1) : trail).toLowerCase(), out = []
        const quoteApply = v => (view, completion, from, to) => { // consume existing closing `"` instead of duplicating it
          const end = view.state.sliceDoc(to, to + 1) === '"' && v.endsWith('"') ? to + 1 : to
          view.dispatch({ changes: { from, to: end, insert: v }, selection: { anchor: from + v.length }, userEvent: 'input.complete' })
        }
        for (const part of pm[2]) {
          if (part.startsWith('value:')) { const v = part.slice(6); if (v.toLowerCase().includes(q)) out.push({ label: quoted ? v : v.replace(/^"([\s\S]*)"$/, '$1'), apply: quoteApply(v), type: 'enum', detail: t('editor.acceptedValue'), boost: 55 }) }
          else if (part === 'type:bool' || part === 'bool') { for (const b of ['true', 'false']) if (b.includes(q)) out.push({ label: b, type: 'constant', detail: t('editor.boolValue'), boost: 55 }) }
          else if (part === 'type:auto' || part === 'auto' || part === 'type:none' || part === 'none') { const v = part.includes('none') ? 'none' : 'auto'; if (v.includes(q)) out.push({ label: v, type: 'constant', detail: t('editor.typstValue', { v }), boost: 55 }) }
        }
        if (out.length) {
          const qn = q
          out.sort((a, b) => (b.label.replace(/^"/, '').toLowerCase().startsWith(qn) ? 1 : 0) - (a.label.replace(/^"/, '').toLowerCase().startsWith(qn) ? 1 : 0))
          return { from: pos - trail.length, filter: false, options: out.slice(0, 50) }
        }
      } else if (!cur.includes(':')) { // param name (no colon yet): only params vendor hides
        const used = new Set([...flat.matchAll(/([\p{ID_Start}_][\p{ID_Continue}_-]*)\s*:/gu)].map(m => m[1]))
        const wm = sr.args.match(/([\p{ID_Continue}_-]*)$/u), pre = (wm ? wm[1] : '').toLowerCase()
        const gap = sig.filter(p => p[0] !== 'body' && (p[1] & 2) && !(p[1] & 16) && !used.has(p[0]) && p[0].toLowerCase().includes(pre))
        if (gap.length) {
          return { from: pos - (wm ? wm[1].length : 0), filter: false, options: gap.slice(0, 20).map(p => {
            const accepts = (Array.isArray(p[2]) ? p[2] : []).map(s => s.replace(/^(?:type|value):/, '')).join(' | ')
            return { label: p[0], apply: p[0] + ': ', type: 'property', detail: accepts ? t('editor.paramWith', { accepts }) : t('editor.param'), boost: 50 }
          }) }
        }
      }
    }
  }
  if (member && doc.length <= 100000 && (!blocked || blocked === 'Error')) {
    const options = importedOptions(ctx.state, pos, member[2], member[1])
    if (options.length) return { from: pos - member[2].length, options }
  }
  if (kwm && (!blocked || blocked === 'Error')) { // keywords + snippets share one range incl. # (templates carry # or are markup)
    const q = kwm[1].toLowerCase()
    const out = T_KW.filter(k => k.startsWith(q)).map(k => {
      const path = (k === 'include' || k === 'import') && !/^[ \t"]/.test(doc.sliceString(pos, pos + 1))
      return { label: '#' + k, detail: T_EXAMPLE[k], type: 'keyword', apply: '#' + k + (path ? ' ' : '') }
    })
    if (window.__booted && doc.length <= 100000) out.unshift(...importedOptions(ctx.state, pos, q))
    const prefix = '#' + q
    for (const s of T_SNIP) if (s.label.startsWith(prefix)) out.push(s)
    if (out.length) {
      const rank = o => o.label.toLowerCase() === prefix ? 0 : o.label.toLowerCase().startsWith(prefix) ? 1 : 2
      out.sort((a, b) => rank(a) - rank(b))
      return { from: pos - prefix.length, filter: false, options: out.slice(0, 50),
        getMatch: o => q && rank(o) < 2 ? [1, prefix.length] : [] }
    }
  }
  if (kwm && blocked === 'Error' && typeof typstGlobalCompletions !== 'undefined') {
    // broken syntax (##, unclosed forms): vendor is tree-based and silent -> text fallback from vendor data
    const q = kwm[1].toLowerCase(), out = []
    for (const c of typstGlobalCompletions) { if (out.length >= 50) break; if (c.label.toLowerCase().includes(q)) out.push(c) }
    if (out.length) return { from: pos - kwm[1].length, filter: false, options: out }
  }
  if (ctx.explicit) { // Ctrl-Space/Tab without context: files/templates only, no language noise
    if (blocked || fc || sr || at || kwm || member || emptyTypstArgument(ctx.state, pos)) return null
    const w = ctx.matchBefore(/[\p{ID_Continue}.\-/]*$/u)
    const pre = (w ? w.text : '').toLowerCase()
    const files = ranked(fileRefs(), pre)
    return files.length ? { from: w ? w.from : pos, filter: false, options: files.slice(0, 50).map(n => ({ label: n, type: 'file' })) } : null
  }
  return null
}
// Continue a list of named options, but don't interrupt positional data with parameter names.
function afterPositionalComma(state, pos) {
  const tree = CMV.syntaxTree(state), trivia = /^(Space|LineComment|BlockComment)$/
  let token = tree.resolveInner(pos, -1)
  // In incomplete calls the parser places trailing whitespace outside the argument list.
  while (token.from > 0 && trivia.test(token.name)) token = tree.resolveInner(token.from, -1)
  if (token.name !== 'Comma' || !/^(Args|MathArgs)$/.test(token.parent.name)) return false
  let arg = token.prevSibling
  while (arg && trivia.test(arg.name)) arg = arg.prevSibling
  return arg?.name !== 'Named'
}
function emptyTypstArgument(state, pos) {
  const left = state.doc.sliceString(Math.max(0, pos - 256), pos)
  const right = state.doc.sliceString(pos, pos + 256)
  const space = left.match(/\s*$/)[0].length
  const token = CMV.syntaxTree(state).resolveInner(pos - space, -1)
  if (token.name === 'Str' && token.from === pos - 1 && right.startsWith('"')) return true
  if (!/^[ \t]*(?:[,)\n]|$)/.test(right)) return false
  if (space && (token.name === 'Include' || token.name === 'Import')) return true
  if (!/[(,:]\s*$/.test(left)) return false
  const parent = token.parent
  return parent?.name === 'Args' || (parent?.name === 'Named' && parent.parent?.name === 'Args')
}
// On navigation only resume a named option list or a missing value, not every empty call.
function completeArgument(u) {
  const { state, view } = u, { head, empty } = state.selection.main
  if (!view.hasFocus || state.readOnly || !empty || state.selection.ranges.length !== 1 || CMV.completionStatus(state)) return
  if (!u.transactions.some(tr => tr.isUserEvent('input.complete') || tr.isUserEvent('select') || tr.isUserEvent('delete'))) return
  if (!u.docChanged && !/[,:]\s*$/.test(state.sliceDoc(Math.max(0, head - 256), head))) return
  if (CMV.syntaxTree(state).topNode.name !== 'Typst' || !emptyTypstArgument(state, head) || afterPositionalComma(state, head)) return
  queueMicrotask(() => {
    // Presence and decoration updates can replace the state without moving the caret.
    if (view.hasFocus && view.state.doc === state.doc && view.state.selection.eq(state.selection) && !CMV.completionStatus(view.state)) startCompletion(view)
  })
}
function matchFontContext(before, pos) { // innermost unclosed text(... font: <str | tuple | (name: str)>)
  const matches = [...before.matchAll(/(?<![\p{ID_Continue}_-])text\s*\(/gu)]
  if (!matches.length) return null
  const splitTop = str => {
    const parts = []
    let start = 0, inStr = false, esc = false
    const stack = []
    const pairs = { ')': '(', ']': '[', '}': '{' }
    for (let i = 0; i < str.length; i++) {
      const ch = str[i]
      if (inStr) {
        if (esc) { esc = false; continue }
        if (ch === '\\') { esc = true; continue }
        if (ch === '"') inStr = false
        continue
      }
      if (ch === '"') { inStr = true; continue }
      if (ch === '(' || ch === '[' || ch === '{') { stack.push(ch); continue }
      if (pairs[ch]) {
        if (!stack.length) return null // enclosing parens already closed
        if (stack[stack.length - 1] === pairs[ch]) stack.pop()
        continue
      }
      if (ch === ',' && !stack.length) { parts.push(str.slice(start, i)); start = i + 1 }
    }
    parts.push(str.slice(start))
    return parts
  }
  const parseTail = s => {
    const qm = s.match(/^\s*(["„“”]([^"„“”\n\\]*))$/) // German/typographic quotes (keyboard autocorrect) count as the opening quote
    if (qm) return { trail: qm[1], query: qm[2] }
    const bm = s.match(/^\s*([\p{ID_Continue}_-]*)$/u)
    return bm ? { trail: bm[1], query: bm[1] } : null
  }
  let topArgs = null
  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i]
    const parts = splitTop(before.slice(m.index + m[0].length))
    if (parts) { topArgs = parts; break }
  }
  if (!topArgs) return null
  const curArg = topArgs[topArgs.length - 1]
  const fm = curArg.match(/^\s*font\s*:\s*([\s\S]*)$/)
  if (!fm) return null
  const val = fm[1], used = new Set()
  const done = s => { const tail = s == null ? null : parseTail(s); return tail ? { from: pos - tail.trail.length, query: tail.query, used } : null }
  const dictName = part => part.match(/^\s*name\s*:\s*([\s\S]*)$/)?.[1]
  if (!val.startsWith('(')) return done(val)
  const inner = splitTop(val.slice(1))
  if (!inner) return null // tuple already closed
  for (let i = 0; i < inner.length - 1; i++) {
    const s = inner[i].trim()
    const sm = s.match(/^["„“”]([^"„“”\n\\]+)["“”]$/) || s.match(/^\(\s*name\s*:\s*["„“”]([^"„“”\n\\]+)["“”]/)
    if (sm) used.add(sm[1].toLowerCase())
  }
  const last = inner[inner.length - 1], trimmed = last.trimStart()
  if (trimmed.startsWith('(')) { // nested dict in fallback array: font: ((name: "A"), (name: "B
    const dictParts = splitTop(trimmed.slice(1))
    return dictParts ? done(dictName(dictParts[dictParts.length - 1])) : null
  }
  if (splitTop(last) && /^[^"]*:/s.test(last)) return done(dictName(last)) // direct dict form: font: (name: "A", covers: ...)
  return done(last)
}
function typstHover(view, pos) {
  if (view.domAtPos(pos).node.parentElement?.closest('.cm-errLine')) return null
  if (urlAt(view.state.doc, pos)) return null // words inside web links: the link preview owns the hover
  const w = view.state.wordAt(pos)
  if (!w) return null
  if (!tplName && (!activeFile || /\.typ$/i.test(activeFile)) && window.navAvailable('definition')) {
    const hover = symbolHover(view.state, pos)
    if (hover) return hover
  }
  const d = T_DOC[view.state.doc.sliceString(w.from, w.to)]
  if (!d) return null
  return { pos: w.from, end: w.to, above: false, create: () => {
    const div = document.createElement('div'); div.className = 'typ-hover'; div.textContent = d; return { dom: div } } }
}
function docNear(view, pos, a, b) { // command docs for nearest word (also at brackets/spaces)
  for (let o = 0; o <= 8; o++) {
    for (const p of o ? [pos - o, pos + o] : [pos]) {
      if (p < a || p > b) continue
      const w = view.state.wordAt(p)
      if (w) { const d = T_DOC[view.state.doc.sliceString(w.from, w.to)]; if (d) return d }
    }
  }
  return null
}
function commentHover(view, pos) { // full comment view + command docs below, click opens card
  const list = threads.filter(th => {
    if (th.a == null || th.b == null) return false
    const r = threadEditorRange(th)
    return r.to > r.from && pos >= r.from && pos <= r.to
  })
  if (!list.length) return null
  const rs = list.map(threadEditorRange)
  const a = Math.min(...rs.map(r => r.from)), b = Math.max(...rs.map(r => r.to))
  return { pos: a, end: b, above: true, create: () => {
    const div = document.createElement('div'); div.className = 'typ-hover full'
    for (const th of list.slice(0, 3)) {
      const h = document.createElement('div'); h.style.marginBottom = '6px'
      const nm = document.createElement('b'); nm.textContent = commentAuthor(th); nm.style.color = colOf(th.username)
      h.appendChild(nm); h.appendChild(document.createTextNode(' · ' + ago(th.created_at)))
      if (th.suggestion_status === 'pending') {
        const span = tokenSafeSpan(th.suggestion_old, diffSpan(th.suggestion_old, th.replacement))
        const old = th.suggestion_old.slice(span.a, th.suggestion_old.length - span.b)
        const next = th.replacement.slice(span.a, th.replacement.length - span.b)
        const d = document.createElement('div'); d.className = 'hvSug'
        if (old) { const s = document.createElement('span'); s.className = 'suggestionDeleted'; s.textContent = old.slice(0, 60); d.appendChild(s) }
        if (old && next) d.appendChild(document.createTextNode(' → '))
        if (next) { const s = document.createElement('span'); s.className = 'hvAdd'; s.textContent = next.slice(0, 60); d.appendChild(s) }
        h.appendChild(d)
      }
      if (th.text) { const p = document.createElement('div'); appendMentionNodes(p, th.text, false); h.appendChild(p) }
      if (th.replies && th.replies.length) {
        const r = document.createElement('div'); r.style.color = 'var(--sub)'; r.style.fontSize = '12px'
        r.textContent = th.replies.length === 1 ? t('comments.repliesOne', { n: th.replies.length }) : t('comments.repliesMany', { n: th.replies.length }); h.appendChild(r)
      }
      div.appendChild(h)
    }
    if (list.length > 3) {
      const m = document.createElement('div'); m.style.color = 'var(--sub)'; m.style.fontSize = '12px'
      m.textContent = t('comments.moreHover', { n: list.length - 3 }); div.appendChild(m)
    }
    const d = docNear(view, pos, a, b)
    if (d) {
      const s = document.createElement('div')
      s.style.borderTop = '1px solid var(--line)'; s.style.marginTop = '6px'; s.style.paddingTop = '6px'; s.style.color = 'var(--sub)'
      s.textContent = d; div.appendChild(s)
    }
    div.style.cursor = 'pointer'; div.onclick = () => openThreadCard(view.state.doc.lineAt(a).number, list[0])
    return { dom: div } } }
}
let errTipEl = null, errTipTimer, errTipLeaveTimer, errTipHover = null
function errTipHide() {
  clearTimeout(errTipTimer)
  clearTimeout(errTipLeaveTimer)
  errTipLeaveTimer = null
  errTipHover = null
  errTipEl?.remove()
  errTipEl = null
}
function caretErrorLine() {
  const { head } = cm.state.selection.main
  if (!cm.hasFocus || head < cm.viewport.from || head > cm.viewport.to) return null
  const { node } = cm.domAtPos(head)
  return node.closest?.('.cm-errLine') || node.parentElement?.closest('.cm-errLine')
}
function errTipLeave() {
  if (!errTipHover || errTipLeaveTimer) return
  if (!errTipEl) { scheduleErrTip(); return }
  // Let the pointer cross the gap. A caret-anchored error stays until the user moves or edits.
  errTipLeaveTimer = setTimeout(() => {
    errTipLeaveTimer = null
    if (!errTipEl?.matches(':hover') && errTipHover !== caretErrorLine()) scheduleErrTip()
  }, 300)
}
function scheduleErrTip(line = null) {
  errTipHide()
  if (!cm.state.selection.main.empty || CMV.completionStatus(cm.state)) return
  if (!line && (!cm.hasFocus || !cm.state.field(errLineField).size)) return
  errTipHover = line
  errTipTimer = setTimeout(() => {
    if ($('cmWrap').hidden || $('pop').style.display !== 'none' || CMV.completionStatus(cm.state)) return
    if (!line) line = caretErrorLine()
    const mark = line?.querySelector('.cm-errMark')
    if (!mark?.isConnected) return
    const anchor = line.querySelector('.cm-lintRange-error, .cm-lintPoint-error') || mark
    const r = anchor.getBoundingClientRect(), bounds = cm.scrollDOM.getBoundingClientRect()
    if (r.bottom < bounds.top || r.top > bounds.bottom) return
    errTipHover = line
    const tip = errTipEl = el('div', 'typ-hover err', mark.dataset.err)
    tip.onmouseleave = errTipLeave
    document.body.appendChild(tip)
    const vv = window.visualViewport
    const vw = vv ? Math.min(innerWidth, vv.width) : innerWidth
    const vh = vv ? Math.min(innerHeight, vv.height) : innerHeight
    const ox = vv ? vv.offsetLeft : 0, oy = vv ? vv.offsetTop : 0
    tip.style.left = Math.max(ox + 8, Math.min(r.left, ox + vw - tip.offsetWidth - 8)) + 'px'
    const below = r.bottom + 6
    tip.style.top = Math.max(oy + 8, below + tip.offsetHeight < oy + vh - 8 ? below : r.top - tip.offsetHeight - 6) + 'px'
  }, line ? 300 : 1200)
}
let lastPointerType = 'mouse'
document.addEventListener('pointerdown', e => {
  lastPointerType = e.pointerType || 'mouse'
  if (e.pointerType === 'touch' && errTipEl && !errTipEl.contains(e.target)) errTipHide()
}, { capture: true, passive: true })
document.addEventListener('pointermove', e => { if (e.pointerType) lastPointerType = e.pointerType }, { capture: true, passive: true })
function errTipMove(ev) {
  const line = ev.target.closest('.cm-errLine')
  if (!line) { errTipLeave(); return }
  if (line !== errTipHover) scheduleErrTip(line)
  else { clearTimeout(errTipLeaveTimer); errTipLeaveTimer = null }
}
const hoverAll = (v, p) => (typeof lastPointerType !== 'undefined' && lastPointerType === 'touch') || CMV.completionStatus(v.state) || $('pop').style.display !== 'none' ? null : commentHover(v, p) || typstHover(v, p)
const editableComp = new Compartment(), hlComp = new Compartment()
const tabComp = new Compartment() // F25: tab width (settings, persisted)
const setHl = StateEffect.define() // mark comment ranges, follow edits via mapping
const hlField = StateField.define({
  create: () => Decoration.none,
  update: (v, tr) => { for (const e of tr.effects) if (e.is(setHl)) v = e.value; return v.map(tr.changes) },
  provide: f => EditorView.decorations.from(f),
})
const setFind = StateEffect.define() // search hits, follow edits via mapping
const findField = StateField.define({
  create: () => Decoration.none,
  update: (v, tr) => { for (const e of tr.effects) if (e.is(setFind)) v = e.value; return v.map(tr.changes) },
  provide: f => EditorView.decorations.from(f),
})
const setErrLine = StateEffect.define() // error lines: full-line red tint (old look), follows edits via mapping
const errLineField = StateField.define({
  create: () => Decoration.none,
  update: (v, tr) => { for (const e of tr.effects) if (e.is(setErrLine)) v = e.value; return v.map(tr.changes) },
  provide: f => EditorView.decorations.from(f),
})
const setSyncLine = StateEffect.define() // preview -> editor jump: brief highlight of the target line
const syncLineField = StateField.define({
  create: () => Decoration.none,
  update: (v, tr) => { for (const e of tr.effects) if (e.is(setSyncLine)) v = e.value; return v.map(tr.changes) },
  provide: f => EditorView.decorations.from(f),
})
const setDropPreview = StateEffect.define() // editor drop: a short glow on the text a drop wrote
const dropField = StateField.define({
  create: () => Decoration.none,
  update: (v, tr) => { for (const e of tr.effects) if (e.is(setDropPreview)) v = e.value; return v.map(tr.changes) },
  provide: f => EditorView.decorations.from(f),
})
const setPeer = StateEffect.define() // remote cursor: colored bar, no blink
const peerField = StateField.define({
  create: () => Decoration.none,
  update: (v, tr) => { for (const e of tr.effects) if (e.is(setPeer)) v = e.value; return v.map(tr.changes) },
  provide: f => EditorView.decorations.from(f),
})
const setMarks = StateEffect.define() // gutter dots per comment line
const markField = StateField.define({
  create: () => RangeSet.empty,
  update: (v, tr) => { for (const e of tr.effects) if (e.is(setMarks)) v = e.value; return v.map(tr.changes) },
  provide: f => gutterLineClass.from(f),
})
class ThreadDot extends GutterMarker {
  constructor(suggestion = false) { super(); this.suggestion = suggestion }
  get elementClass() { return this.suggestion ? 'hasThread hasSuggestion' : 'hasThread' }
  eq(o) { return o instanceof ThreadDot && o.suggestion === this.suggestion }
}
class PeerCaret extends WidgetType {
  constructor(c, n) { super(); this.c = c; this.n = n }
  eq(o) { return o.c === this.c && o.n === this.n }
  toDOM() {
    const w = document.createElement('span'); w.className = 'peerW'; w.title = this.n
    const bar = document.createElement('span'); bar.className = 'peer'; bar.style.borderLeftColor = this.c
    const lab = document.createElement('span'); lab.className = 'peerName'; lab.textContent = this.n
    lab.style.color = this.c; lab.style.borderColor = this.c
    w.append(bar, lab); return w
  }
}
const posOfLine = (t, line) => { // char pos of 1-based line
  let p = 0
  for (let l = 1; l < line; l++) { p = t.indexOf('\n', p) + 1; if (!p) return t.length }
  return p
}
function exactQuotePos(t, q, hintLine) { // exact match nearest to hintLine (line distance first, then char distance), else -1
  if (!q) return -1
  const hint = posOfLine(t, hintLine)
  const before = hint ? t.lastIndexOf(q, hint - 1) : -1
  const after = t.indexOf(q, hint)
  if (before < 0) return after
  if (after < 0) return before
  const left = t.slice(before, hint).split('\n').length
  const right = t.slice(hint, after).split('\n').length
  return left < right || (left === right && hint - before <= after - hint) ? before : after
}
function commentCovers(from, to) {
  return threads.some(th => {
    if (th.suggestion_status || th.a == null || th.b == null) return false
    const r = threadEditorRange(th)
    return r.to > r.from && (from === to ? r.from <= from && r.to >= to : r.from < to && r.to > from)
  })
}
function threadHighlights() {
  const rs = [], segs = []
  for (const th of threads) {
    if (th.suggestion_status && th.suggestion_status !== 'pending') continue
    if (th.a == null || th.b == null) continue
    const pending = th.suggestion_status === 'pending'
    if (pending && th.conflict) {
      const { from: a, to: b } = threadEditorRange(th)
      if (b > a) segs.push({ a, b, kind: 'conflict', id: String(th.id) })
      continue
    }
    let source = th, span = null
    if (pending) {
      span = tokenSafeSpan(th.suggestion_old, diffSpan(th.suggestion_old, th.replacement))
      const a = Math.min(th.b, th.a + span.a)
      source = { ...th, a, b: Math.max(a, th.b - span.b) }
    }
    const { from: a, to: b } = threadEditorRange(source)
    if (b > a) segs.push({ a, b, kind: pending ? 'sug' : th.resolved ? 'resolved' : 'open', id: String(th.id) })
    if (pending && (b > a || source.a === source.b)) { // old text deleted in the open draft: its replacement has nothing to replace
      const widget = new SuggestionReplacement(th, span)
      if (widget.text) rs.push(Decoration.widget({ widget, side: 1 }).range(b))
    }
  }
  if (!segs.length) return rs
  const pts = [...new Set(segs.flatMap(s => [s.a, s.b]))].sort((x, y) => x - y)
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1]
    if (b <= a) continue
    let open = 0, resolved = null, sug = null, conflict = null, openId = null
    for (const s of segs) {
      if (s.a > a || s.b < b) continue
      if (s.kind === 'conflict') conflict = s.id
      else if (s.kind === 'sug') sug = s.id
      else if (s.kind === 'open') { open++; openId = s.id }
      else if (s.kind === 'resolved') resolved = s.id
    }
    if (!conflict && !sug && !open && !resolved) continue
    const cls = conflict ? 'cm-hl cm-suggestion cm-suggestion-conflict'
      : sug ? (open ? 'cm-hl cm-suggestion cm-live-suggestion suggestionDeleted cm-hl-mix' : 'cm-hl cm-suggestion cm-live-suggestion suggestionDeleted')
      : open > 1 ? 'cm-hl cm-hl-multi'
      : open && resolved ? 'cm-hl cm-hl-mix-res'
      : open ? 'cm-hl'
      : 'cm-hl cm-hl-resolved'
    const attrs = (conflict || sug) ? { 'data-suggestion-id': conflict || sug } : { 'data-comment-id': openId || resolved }
    rs.push(Decoration.mark({ class: cls, attributes: attrs }).range(a, b))
  }
  return rs
}
function tokenCut(text, cut, from) { // snap a char cut out of the strict inside of math/raw/string tokens (from: keep the token's left edge)
  try {
    let best = cut
    typstParser.parse(text).iterate({ enter(node) {
      if (node.from < cut && cut < node.to && /^(Raw|RawInline|Equation|Math|Str|String)$/.test(node.name)) best = from ? Math.min(best, node.from) : Math.max(best, node.to)
    } })
    return best
  } catch (e) { return cut } // no parser in scope (tests): plain char trim
}
function tokenSafeSpan(old, { a, b }) { // tokenCut + word-boundary snap so a pending mark never slices mid-word or mid-formula
  if (a + b > old.length || a < 0 || b < 0) return { a, b }
  let na = a ? tokenCut(old, a, true) : a
  let nb = b ? old.length - tokenCut(old, old.length - b, false) : b
  const isW = ch => /[\p{L}\p{N}_]/u.test(ch)
  while (na > 0 && na < old.length && isW(old[na - 1]) && isW(old[na])) na--
  let end = old.length - nb
  while (end > na && end < old.length && isW(old[end - 1]) && isW(old[end])) end++
  nb = old.length - end
  return { a: na, b: nb }
}
function refreshHl() {
  if (window.suggestionDraft) { paintDraftSuggestions(); return }
  cm.dispatch({ effects: setHl.of(RangeSet.of(threadHighlights(), true)) })
}
let threads = [], marks = new Set(), markStyle = '', popAnchor = null // null = closed (anchors are 1-based)
let applying = false // remote sync writes: triggers no push
const typstSupport = typst_lezer()
// Both vendor labels and bibliography keys filter on the prefix, but replace the entire @reference.
const replaceReference = CMV.EditorState.transactionFilter.of(tr => {
  if (!tr.isUserEvent('input.complete') || !tr.docChanged) return tr
  const { startState, changes } = tr
  const suffixes = []
  changes.iterChangedRanges((from, to, newFrom, newTo) => {
    const marker = CMV.syntaxTree(startState).resolveInner(to, -1)
    if (marker.name === 'RefMarker' && marker.from + 1 === from && to < marker.to)
      suffixes.push({ from: newTo, to: changes.mapPos(marker.to) })
  })
  return suffixes.length ? [tr, { changes: suffixes, sequential: true }] : tr
})
// At the exact end of a closed group the vendor still aligns to its first argument.
const afterTypstGroup = CMV.indentService.of((context, pos) => {
  if (context.simulatedBreak !== pos) return
  const token = CMV.syntaxTree(context.state).resolveInner(pos, -1)
  if (!/^Right(Paren|Bracket|Brace)$/.test(token.name)) return
  for (let group = token.parent.parent; group; group = group.parent) {
    if (group.name === 'Args' && group.lastChild?.name === 'ContentBlock' && group.lastChild.to === pos) continue
    if (!/^(CodeBlock|ContentBlock|Args|Array|Dict|Parenthesized|Params|Destructuring)$/.test(group.name)) continue
    const base = context.lineIndent(group.from, -1)
    const close = { '(': ')', '[': ']', '{': '}' }[context.state.sliceDoc(group.from, group.from + 1)]
    if (close && context.textAfterPos(pos).trimStart().startsWith(close)) return base
    if (context.state.doc.lineAt(group.from).to >= pos) return base + context.unit
    break
  }
  return context.lineIndent(token.parent.from, -1)
})
const [builtinComplete] = CMV.EditorState.create({ extensions: typstSupport.language }).languageDataAt('autocomplete', 0)
const typstCompletion = CMV.autocompletion({ override: [ctx => typstComplete(ctx), builtinComplete].map(source =>
  ctx => !ctx.explicit && afterPositionalComma(ctx.state, ctx.pos) ? null : source(ctx)
) })
// The bundled delayed linter replaces all compiler diagnostics, including warnings.
const projectTypst = [typstSupport.language, typstCompletion, afterTypstGroup, replaceReference, ...typstSupport.support.filter(ext => ext !== CMV.typstLezerLinter)]
const standaloneTypst = [projectTypst, linter(view => syntaxErrors(view.state))]
