function sourceLocation(hit) {
  const { file, from } = hit
  return file.label + ':' + file.text.slice(0, from).split(/\r\n?|\n/).length
}
async function waitForDocumentText() {
  if (synced || !prov) return true
  const provider = prov
  await new Promise(resolve => {
    const finish = () => { clearTimeout(timer); provider.off('synced', finish); resolve() }
    const timer = setTimeout(finish, FILE_LIVE_WAIT)
    provider.on('synced', finish)
  })
  return provider === prov && !activeFile && synced
}
async function sourceJump(project, hit) {
  const { file, from, to } = hit
  if (project !== docProject) return
  if (file.doc_id && docId !== file.doc_id) await openDoc(file.doc_id)
  if (project !== docProject || (file.doc_id && file.doc_id !== docId)) return
  if (!await switchTab(file.path || '')) return
  if (file.doc_id && !await waitForDocumentText()) return
  if (getT() !== file.text.replace(/\r\n?/g, '\n')) return toast(t('nav.stale'))
  revealDrawerFile()
  if (/\.[ct]sv$/i.test(activeFile) && !csvRaw) gridSwitch.click()
  if (document.body.classList.contains('read')) setView('split')
  const offset = pos => file.text.slice(0, pos).replace(/\r\n?/g, '\n').length
  const anchor = offset(from), head = offset(to)
  if (/\.bib$/i.test(activeFile) && !bibRaw) {
    const entries = parseBib(getT())
    let idx = entries.findIndex(e => e.from <= anchor && anchor <= e.to)
    if (idx < 0 && hit.name) idx = entries.findIndex(e => e.key === hit.name)
    if (idx >= 0) {
      bibSelected = idx; bibQuery = ''; bibSource = null; paintBib()
      const btn = bibPanel.querySelectorAll('.bibEntry')[idx]
      btn?.scrollIntoView({ block: 'nearest' }); btn?.focus()
      return
    }
    bibSwitch.click()
  }
  const deco = head > anchor
    ? Decoration.set([Decoration.mark({ class: 'cm-syncMark' }).range(anchor, head)])
    : Decoration.set([Decoration.line({ class: 'cm-syncLine' }).range(cm.state.doc.lineAt(anchor).from)])
  cm.dispatch({ selection: { anchor }, effects: [EditorView.scrollIntoView(anchor, { y: 'center' }), setSyncLine.of(deco)] })
  cm.focus()
  clearTimeout(syncFlashT)
  syncFlashT = setTimeout(() => { try { cm.dispatch({ effects: setSyncLine.of(Decoration.none) }) } catch (e) {} }, 850)
}

function goToDocumentSymbol() { // instant zero-network symbol jump for the open Typst file
  if (!docId || tplName) return
  const doc = cm.state.doc, tab = activeFile, text = getT()
  if (text.length > TYPST_INDEX_MAX) return toast(t('nav.missing'))
  const tree = CMV.syntaxTree(cm.state)
  const current = { doc_id: docId, label: tab || docTitle, text, tree: tree.length === doc.length ? tree : null, folder: tab ? splitEntryPath(tab).dir : docFolder }
  const index = typstIndex([current])
  const items = []
  const jumpLocal = from => {
    if (docId !== current.doc_id || activeFile !== tab || tplName || cm.state.doc !== doc) return toast(t('nav.stale'))
    const line = doc.lineAt(from)
    const deco = Decoration.set([Decoration.line({ class: 'cm-syncLine' }).range(line.from)])
    cm.dispatch({ selection: { anchor: from }, effects: [EditorView.scrollIntoView(from, { y: 'center' }), setSyncLine.of(deco)] })
    cm.focus()
    clearTimeout(syncFlashT)
    syncFlashT = setTimeout(() => { try { cm.dispatch({ effects: setSyncLine.of(Decoration.none) }) } catch (e) {} }, 850)
  }
  const lineNo = pos => doc.lineAt(pos).number
  for (const h of index.headings) items.push({ label: '='.repeat(Math.min(h.level, 4)) + ' ' + h.title, group: t('nav.symHeadings'), icon: navIcons.document, detail: `:${lineNo(h.from)}`, run: () => jumpLocal(h.from) })
  for (const s of index.symbols) items.push({ label: s.def.name + s.signature, group: s.signature ? t('nav.symFunctions') : t('nav.symVariables'), icon: navIcons.editor, detail: `:${lineNo(s.def.from)}` + (s.doc ? ' · ' + s.doc.split('\n')[0].slice(0, 40) : ''), run: () => jumpLocal(s.def.from) })
  for (const l of index.labels) items.push({ label: '<' + l.name + '>', group: t('nav.symLabels'), icon: navIcons.definition, detail: `:${lineNo(l.from)}` + (l.context ? ' · ' + l.context.slice(0, 40) : ''), run: () => jumpLocal(l.from) })
  navPick(t('nav.docSymbols'), items)
}

async function projectTools(mode, key = null, pos = cm.state.selection.main.head) {
  if (mode === 'docSymbols') return goToDocumentSymbol()
  const project = docProject, doc = docId, tab = activeFile, sel = cm.state.selection.main
  const url = `/api/projects/${project}/sources`
  try {
    if (!await flushTab()) return
    const { sources } = await api('GET', url)
    if (project !== docProject || doc !== docId || tab !== activeFile || !window.navAvailable(mode)) return
    for (const file of sources) {
      file.label = file.path || [file.folder, file.title].filter(Boolean).join('/')
      if (file.path) file.folder = file.path.split('/').slice(0, -1).join('/')
    }
    const current = sources.find(f => tab ? f.path === tab : f.doc_id === doc)
    if (current && current.text.replace(/\r\n?/g, '\n') !== getT()) return toast(t('nav.stale'))
    if (mode === 'replace') return replacePreview(project, sources, key ?? getT().slice(sel.from, sel.to))
    const index = typstIndex(sources)
    if (mode === 'symbols') { // Go to Symbol across entire project
      const items = []
      for (const s of index.symbols) items.push({ label: s.def.name + s.signature, group: s.signature ? t('nav.symFunctions') : t('nav.symVariables'), icon: navIcons.editor, detail: sourceLocation(s.def), run: () => sourceJump(project, s.def) })
      for (const l of index.labels) items.push({ label: '<' + l.name + '>', group: t('nav.symLabels'), icon: navIcons.definition, detail: sourceLocation(l) + (l.context ? ' · ' + l.context.slice(0, 36) : ''), run: () => sourceJump(project, l) })
      for (const h of index.headings) items.push({ label: '='.repeat(Math.min(h.level, 4)) + ' ' + h.title, group: t('nav.symHeadings'), icon: navIcons.document, detail: sourceLocation(h), run: () => sourceJump(project, h) })
      return navPick(t('nav.projectSymbols'), items)
    }
    let cursor = pos
    for (const match of (current?.text || '').matchAll(/\r\n/g)) {
      if (match.index >= cursor) break
      cursor++
    }
    const at = hit => hit.file === current && hit.from <= cursor && cursor <= hit.to
    const link = index.links.find(at)
    const labelHit = index.labels.find(at) || index.labelUses.find(at)
    const lScope = labelHit && current ? index.labelScope(current, labelHit.name) : null
    if (mode === 'definition' && link && !link.isLabel) return await sourceJump(project, link.target)
    if (mode === 'definition' && lScope && lScope.defs.length) {
      if (lScope.defs.length === 1) return await sourceJump(project, lScope.defs[0])
      return navPick(t('nav.definition'), lScope.defs.map(hit => ({
        label: '<' + hit.name + '>', group: hit.file.label, icon: navIcons.definition,
        detail: sourceLocation(hit) + (hit.context ? ' · ' + hit.context.slice(0, 36) : ''),
        run: () => sourceJump(project, hit),
      })), labelHit.name)
    }
    if (mode === 'references') { // Find All References (symbol across imports; label strictly within reachable compilation units)
      const sym = link && !link.isLabel ? index.symbols.find(s => s.def === link.target) : null
      if (sym) {
        const items = sym.uses.map(hit => ({
          label: hit.file.text.slice(Math.max(0, hit.from - 24), Math.min(hit.file.text.length, hit.to + 40)).replace(/\s+/g, ' ').trim(),
          group: hit.file.label, icon: hit === sym.def ? navIcons.editor : navIcons.definition,
          detail: sourceLocation(hit), run: () => sourceJump(project, hit),
        }))
        return navPick(t('nav.refsFor', { name: sym.def.name }), items)
      }
      if (lScope && lScope.defs.length) {
        const all = [...lScope.defs, ...lScope.uses]
        const items = all.map(hit => ({
          label: hit.file.text.slice(Math.max(0, hit.from - 24), Math.min(hit.file.text.length, hit.to + 40)).replace(/\s+/g, ' ').trim(),
          group: hit.file.label, icon: lScope.defs.includes(hit) ? navIcons.editor : navIcons.definition,
          detail: sourceLocation(hit), run: () => sourceJump(project, hit),
        }))
        return navPick(t('nav.refsFor', { name: '<' + labelHit.name + '>' }), items)
      }
      const cit = index.citations.find(at)
      if (cit) return projectTools('citations', cit.name, pos)
      return toast(t('nav.missing'))
    }
    if (mode === 'rename') {
      const sym = link && !link.isLabel ? index.symbols.find(s => s.def === link.target) : null
      if (sym) return replacePreview(project, sources, sym.def.name, sym.uses, index.renameNames(sym))
      if (lScope && lScope.renameSafe) { // Rename unambiguous reachable label + its reachable references only (never unrelated docs)
        const def = lScope.defs[0]
        const labelHits = [def, ...lScope.uses]
          .map(h => ({ file: h.file, from: h.innerFrom, to: h.innerTo, name: h.name }))
        const usedLabels = new Set(index.labels.filter(l => lScope.affectedFiles.has(l.file)).map(l => l.name))
        // Typst resolves @ references against both labels and bibliography keys.
        for (const hit of index.citations) if (lScope.affectedFiles.has(hit.file)) usedLabels.add(hit.name)
        const paths = new Set()
        let dynamic = false
        for (const file of index.bibliographySources(lScope.affectedFiles)) {
          if (!file.text.includes('bibliography')) continue
          const call = bibCall(file.text)
          if (call === false) dynamic = true
          if (call) for (const ref of call.refs) paths.add(bibRef(ref, file.folder))
        }
        for (const file of sources) {
          if (!dynamic && !paths.has(file.path)) continue
          if (/\.bib$/i.test(file.path)) for (const e of parseBib(file.text)) usedLabels.add(e.key)
          if (/\.ya?ml$/i.test(file.path)) {
            for (const m of file.text.matchAll(/^["']?([\p{ID_Continue}_:.-]+)["']?\s*:(?:\s|$)/gmu)) usedLabels.add(m[1])
          }
        }
        usedLabels.delete(def.name)
        return replacePreview(project, sources, def.name, labelHits, usedLabels, true)
      }
      return toast(t('nav.missing'))
    }
    const entries = []
    for (const file of sources) {
      if (!/\.bib$/i.test(file.path)) continue
      for (const e of parseBib(file.text)) {
        if (e.key) entries.push({ file, name: e.key, from: e.keyFrom, to: e.keyTo })
      }
    }
    const selected = key || index.citations.find(at)?.name || entries.find(at)?.name
    if (mode === 'definition') {
      const matches = entries.filter(e => e.name === selected)
      if (matches.length === 1) return await sourceJump(project, matches[0])
      if (!matches.length) return toast(t('nav.missing'))
      return navPick(t('nav.openEntry'), matches.map(hit => ({
        label: hit.name, group: t('nav.entries'), icon: navIcons.citations,
        detail: sourceLocation(hit), run: () => sourceJump(project, hit),
      })), selected || '')
    }
    const keys = new Set(entries.map(e => e.name))
    const items = index.citations.filter(c => keys.has(c.name)).map(hit => ({
      label: '@' + hit.name, group: t('nav.usage'), icon: navIcons.definition,
      detail: sourceLocation(hit), run: () => sourceJump(project, hit),
    }))
    navPick(t('nav.citations'), items, selected || '')
  } catch (e) { toast(e.message) }
}

function replacePreview(project, sources, initial, uses = null, names = null, isLabel = false) {
  const { dialog, head, list, fade } = navDialog(uses ? t('nav.rename') : t('nav.replace'))
  dialog.classList.add('projectSearch')
  const foot = el('div', 'navFoot')
  const query = el('input'), replacement = el('input'), count = el('small'), apply = el('button', 'save primary', t('nav.apply'))
  const p = projects.find(p => p.id === project), writable = projectEditable(p)
  const all = el('input'); all.type = 'checkbox'; all.setAttribute('aria-label', t('nav.all')); all.title = t('nav.all')
  count.setAttribute('role', 'status')
  const replace = el('button', 'ibtn searchToggle', t('nav.expand'))
  replace.prepend(navGlyph(navIcons.replace))
  let editing = !!uses
  replace.hidden = !writable; replace.setAttribute('aria-expanded', 'false')
  query.placeholder = t('nav.query'); query.value = initial
  replacement.placeholder = uses ? t('nav.newName') : t('nav.replacement')
  query.spellcheck = replacement.spellcheck = false
  query.setAttribute('aria-label', query.placeholder); replacement.setAttribute('aria-label', replacement.placeholder)
  const projectName = el('span', 'searchProject')
  projectName.append(navGlyph(projectIcon(p)), el('span', null, p.title))
  projectName.title = t('nav.scope', { n: sources.length, project: p.title })
  head.classList.add('sTop')
  head.prepend(el('b', null, t(uses ? 'nav.rename' : 'shell.wsSearch')), projectName)
  const fields = el('div', 'navFields'), replaceField = uses ? replacement : navField(navIcons.replace, replacement)
  head.after(fields)
  if (uses) {
    const before = el('code', 'oldSymbol', initial)
    before.title = initial
    fields.append(before, navGlyph(svgI('<path d="M2 8h12m-5-5 5 5-5 5"/>')), replaceField)
  } else {
    fields.append(navField(navIcons.search, query), replace, replaceField)
    replaceField.hidden = true
  }
  foot.append(all, count, apply); dialog.append(foot)
  let hits = [], busy = false
  const groups = new Map()
  function syncCheck(check, matches) {
    check.checked = matches.every(h => h.checked)
    check.indeterminate = !check.checked && matches.some(h => h.checked)
  }
  const update = () => {
    const name = replacement.value
    const nameRe = isLabel ? /^[\p{ID_Start}_][\p{ID_Continue}_:.-]*(?<![.:])$/u : /^[\p{ID_Start}_][\p{ID_Continue}_-]*$/u
    const invalid = uses && (!nameRe.test(name) || names.has(name) || (!isLabel && (T_KW.includes(name) ||
      ['_', 'none', 'auto', 'true', 'false'].includes(name))))
    const selected = hits.filter(h => h.checked).length
    all.hidden = !editing || !!uses || !hits.length
    syncCheck(all, hits)
    for (const { check, matches } of groups.values()) if (check) syncCheck(check, matches)
    dialog.classList.toggle('hasReplacement', editing && !!name && !invalid)
    count.textContent = invalid && name && name !== initial ? t('nav.invalid') : editing && !uses
      ? t('nav.count', { selected, total: hits.length }) : t('nav.matches', { total: hits.length })
    foot.hidden = !hits.length
    apply.hidden = !editing || !hits.length
    apply.textContent = uses ? t('nav.rename') : hits.length && !name ? t('nav.remove') : t('nav.apply')
    apply.classList.toggle('remove', !uses && !!hits.length && !name)
    apply.disabled = busy || !selected || invalid || name === query.value
  }
  function paint() {
    list.replaceChildren(); groups.clear()
    const needle = query.value
    hits = uses ? uses.map(h => ({ ...h, checked: true })) : []
    if (!uses && needle) {
      for (const file of sources) {
        let from = file.text.indexOf(needle)
        while (from !== -1) {
          const to = from + needle.length
          hits.push({ file, from, to, checked: writable })
          from = file.text.indexOf(needle, to)
        }
      }
    }
    for (const hit of hits) {
      if (!groups.has(hit.file)) groups.set(hit.file, { matches: [] })
      groups.get(hit.file).matches.push(hit)
    }
    let drawn = 0
    if (needle && !hits.length) list.append(searchEmpty())
    list.hidden = !needle; list.scrollTop = 0
    function draw() {
      for (const hit of hits.slice(drawn, drawn + 100)) {
        const { file, from, to } = hit, text = file.text
        const group = groups.get(file)
        if (!group.body) {
          const section = el('section', 'searchGroup'), header = el('div', 'searchGroupHead')
          const check = el('input'), fold = el('button')
          group.check = check; group.body = el('div')
          check.type = 'checkbox'; check.hidden = !editing || !!uses
          check.setAttribute('aria-label', file.label)
          check.onchange = () => {
            for (const match of group.matches) match.checked = check.checked
            group.body.querySelectorAll('input').forEach(input => { input.checked = check.checked })
            update()
          }
          fold.append(navGlyph(ICO_NEXT), navGlyph(navIcons.document), el('span', 'searchFile', file.label), el('small', null, String(group.matches.length)))
          fold.setAttribute('aria-expanded', 'true')
          fold.onclick = () => {
            group.body.hidden = !group.body.hidden
            fold.setAttribute('aria-expanded', String(!group.body.hidden)); fade()
          }
          header.append(check, fold); section.append(header, group.body); list.append(section)
        }
        const row = el('div', 'navHit'), check = el('input'), jump = el('button', 'navRow')
        check.type = 'checkbox'; check.checked = hit.checked; check.hidden = !editing || !!uses
        check.setAttribute('aria-label', sourceLocation(hit))
        check.onchange = () => { hit.checked = check.checked; update() }
        const line = el('code')
        line.append(text.slice(Math.max(0, from - 45), from).split('\n').pop(), el('mark', null, needle))
        if (editing) line.append(el('ins', null, replacement.value))
        line.append(text.slice(to, to + 55).split('\n')[0])
        jump.append(el('small', null, sourceLocation(hit).split(':').pop()), line)
        jump.onclick = () => { dialog.close(); sourceJump(project, hit).catch(e => toast(e.message)) }
        row.append(check, jump); group.body.append(row)
        drawn++
      }
      if (drawn < hits.length) {
        const more = el('button', 'navRow', t('changes.expand', { n: Math.min(100, hits.length - drawn) }))
        more.onclick = () => { more.remove(); draw(); update(); fade() }; list.append(more)
      }
    }
    draw(); update(); fade()
  }
  replace.onclick = () => {
    editing = !editing
    replace.setAttribute('aria-expanded', String(editing))
    replaceField.hidden = !editing
    paint(); (editing ? replacement : query).focus()
  }
  all.onchange = () => {
    for (const hit of hits) hit.checked = all.checked
    list.querySelectorAll('input').forEach(check => { check.checked = all.checked })
    update()
  }
  query.oninput = paint
  query.onkeydown = e => {
    if (e.isComposing || e.key !== 'Enter') return
    e.preventDefault()
    if (editing) replacement.focus()
    else list.querySelector('.navHit .navRow')?.click()
  }
  replacement.oninput = () => {
    list.querySelectorAll('ins').forEach(node => { node.textContent = replacement.value })
    update(); fade()
  }
  apply.onclick = async () => {
    if (!editing || busy || project !== docProject || bibStaged() || openedTrashed) return
    const chosen = new Map()
    for (const hit of hits) if (hit.checked) {
      if (!chosen.has(hit.file)) chosen.set(hit.file, [])
      chosen.get(hit.file).push(hit)
    }
    const edits = []
    for (const [file, matches] of chosen) {
      let content = '', start = 0
      for (const { from, to } of matches.sort((a, b) => a.from - b.from)) {
        content += file.text.slice(start, from) + replacement.value
        start = to
      }
      edits.push({ doc_id: file.doc_id, path: file.path, base: file.text, content: content + file.text.slice(start) })
    }
    busy = true; update()
    try {
      await api('POST', `/api/projects/${project}/sources`, { edits })
      dialog.close(); toast(t('nav.done', { n: edits.length }))
      if (docProject !== project) return
      filesDirty = true; bibUsageAt = 0; queueRender()
      if (activeFile && !liveTab(activeFile) && !tabDirty && edits.some(e => e.path === activeFile)) await loadTabTheirs(docId, activeFile)
      await sidebarFresh()
    } catch (e) {
      busy = false; update(); count.textContent = e.detail?.code === 'stale_source' ? t('nav.stale') : e.message
    }
  }
  paint(); dialog.showModal(); (uses ? replacement : query).focus()
}
