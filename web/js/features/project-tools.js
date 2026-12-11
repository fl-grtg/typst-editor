function sourceLocation(hit) {
  const { file, from } = hit
  return file.label + ':' + (file.text.slice(0, from).split('\n').length)
}
async function sourceJump(project, hit) {
  const { file, from, to } = hit
  if (project !== docProject) return
  if (file.doc_id && docId !== file.doc_id) await openDoc(file.doc_id)
  if (project !== docProject || (file.doc_id && file.doc_id !== docId)) return
  if (!await switchTab(file.path || '')) return
  if (file.doc_id && !synced && prov) {
    const provider = prov
    await new Promise(resolve => {
      const finish = () => { clearTimeout(timer); provider.off('synced', finish); resolve() }
      const timer = setTimeout(finish, FILE_LIVE_WAIT)
      provider.on('synced', finish)
    })
    if (provider !== prov || activeFile) return
  }
  if (getT() !== file.text.replace(/\r\n?/g, '\n')) return toast(t('nav.stale'))
  if (/\.bib$/i.test(activeFile) && !bibRaw) bibSwitch.click()
  if (/\.[ct]sv$/i.test(activeFile) && !csvRaw) gridSwitch.click()
  if (document.body.classList.contains('read')) setView('split')
  const offset = pos => file.text.slice(0, pos).replace(/\r\n/g, '\n').length
  const anchor = offset(from)
  cm.dispatch({ selection: { anchor, head: offset(to) }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) })
  cm.focus()
}

async function projectTools(mode, key = '') {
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
    if (mode === 'replace') return replacePreview(project, sources, getT().slice(sel.from, sel.to))
    const index = typstIndex(sources)
    const cursor = /\r\n/.test(current?.text) ? sel.head + cm.state.doc.lineAt(sel.head).number - 1 : sel.head
    const at = hit => hit.file === current && hit.from <= cursor && cursor <= hit.to
    const link = index.links.find(at)
    if (mode === 'definition' && link) return await sourceJump(project, link.target)
    if (mode === 'rename') {
      const sym = index.symbols.find(s => s.def === link?.target)
      if (!sym) return toast(t('nav.missing'))
      return replacePreview(project, sources, sym.def.name, sym.uses, index.names)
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
    }
    const keys = new Set(entries.map(e => e.name))
    const hits = entries.concat(index.citations.filter(c => keys.has(c.name)))
    const items = hits.map(hit => ({
      label: (/\.bib$/i.test(hit.file.path) ? '' : '@') + hit.name,
      detail: sourceLocation(hit), run: () => sourceJump(project, hit),
    }))
    navPick(t('nav.citations'), items, selected || '')
  } catch (e) { toast(e.message) }
}

function replacePreview(project, sources, initial, uses = null, names = null) {
  const { dialog, head, list } = navDialog(uses ? t('nav.rename') : t('nav.replace'))
  const fields = el('div', 'navFields'), foot = el('div', 'navFields')
  const query = el('input'), replacement = el('input'), count = el('small'), apply = el('button', 'save primary', t('nav.apply'))
  const writable = projectEditable(projects.find(p => p.id === project))
  query.placeholder = t('nav.query'); query.value = initial; query.readOnly = !!uses
  replacement.placeholder = t('nav.replacement'); replacement.hidden = !writable
  for (const input of [query, replacement]) input.setAttribute('aria-label', input.placeholder)
  fields.append(query, replacement); head.after(fields); foot.append(count, apply); dialog.append(foot)
  apply.hidden = !writable
  let hits = [], busy = false
  const update = () => {
    const name = replacement.value
    const invalid = uses && (!/^[\p{ID_Start}_][\p{ID_Continue}_-]*$/u.test(name) || names.has(name) || T_KW.includes(name) ||
      ['_', 'none', 'auto', 'true', 'false'].includes(name))
    const selected = hits.filter(h => h.checked).length
    count.textContent = invalid && name ? t('nav.invalid') : t('nav.count', { selected, total: hits.length })
    apply.disabled = busy || !selected || invalid || name === query.value
  }
  function paint() {
    list.replaceChildren()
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
    let drawn = 0
    function draw() {
      for (const hit of hits.slice(drawn, drawn + 100)) {
        const { file, from, to } = hit, text = file.text
        const row = el('div', 'navHit'), check = el('input'), jump = el('button', 'navRow')
        check.type = 'checkbox'; check.checked = hit.checked; check.hidden = !writable || !!uses
        check.setAttribute('aria-label', sourceLocation(hit))
        check.onchange = () => { hit.checked = check.checked; update() }
        const line = el('code')
        line.append(text.slice(Math.max(0, from - 45), from).split('\n').pop(),
          el(writable ? 'del' : 'mark', null, needle), el('ins', null, replacement.value), text.slice(to, to + 55).split('\n')[0])
        jump.append(el('small', null, sourceLocation(hit)), line)
        jump.onclick = () => { dialog.close(); sourceJump(project, hit).catch(e => toast(e.message)) }
        row.append(check, jump); list.append(row)
        drawn++
      }
      if (drawn < hits.length) {
        const more = el('button', 'navRow', t('changes.expand', { n: Math.min(100, hits.length - drawn) }))
        more.onclick = () => { more.remove(); draw() }; list.append(more)
      }
    }
    draw(); update()
  }
  query.oninput = paint
  replacement.oninput = () => {
    list.querySelectorAll('ins').forEach(node => { node.textContent = replacement.value })
    update()
  }
  apply.onclick = async () => {
    if (busy || project !== docProject || bibStaged() || openedTrashed) return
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
      busy = false; update(); count.textContent = e.status === 409 ? t('nav.stale') : e.message
    }
  }
  paint(); dialog.showModal(); (uses ? replacement : query).focus()
}
