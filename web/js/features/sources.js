// Sources panel: the entries of the project's .bib files. The .bib files stay the only list.
const srcList = $('srcList'), srcQuery = $('srcQ')
const srcTexts = new Map() // path -> { version, text }
const srcPicks = { used: new Set(), content: new Set(), people: new Set() }, srcOptions = { used: [], content: [], people: [] }, srcCounts = { used: new Map(), content: new Map(), people: new Map() }
const srcOpen = new Set(), srcShut = new Set() // sources unfolded by hand, and folded ones among those a search or filter unfolds
let srcAsked = '' // that search and filter
const srcComing = new Map() // paper id -> paper just added in the search, until its entry is in the list
let srcRecent = [] // keys added while the panel is open: they stay on top
let srcEntries = null, srcCited = {}, srcCitedAt = 0, srcTimer = 0, srcSeq = 0, srcSig = '', srcMatches = { map: new Map(), rest: [] }

async function srcProjectEntries(fresh = false) { // of every .bib file as it is now; an open one counts with its unsaved text
  if (!docId || !docProject) return []
  await loadProjectFiles(fresh)
  const paths = lastFiles.filter(f => /\.bib$/i.test(f.path))
  const texts = await Promise.all(paths.map(async f => {
    if (f.path === activeFile) return getT()
    if (window.changeSession) return cachedText(f.path)
    const held = srcTexts.get(f.path)
    if (held && held.version === f.version && held.project === docProject) return held.text
    const project = docProject, { text } = await fileRead(f.path)
    srcTexts.set(f.path, { project, version: f.version, text })
    return text
  }))
  const entries = texts.flatMap((text, i) => citeEntriesOf(text, paths[i].path)), names = Object.fromEntries(entries.filter(e => e.own).map(e => [e.key, srcPlain(e.own)]))
  if (JSON.stringify(names) !== JSON.stringify(srcOwnNames)) { srcOwnNames = names; tabSig = ''; paintTabs(false) }
  return entries
}

function syncSources(project, on) { // from syncWs(): the member's open project, and whether the panel is on screen
  if (project !== srcProject) srcLastText = ''
  if (docId && !tplName && /\.typ$/i.test(tabName(activeFile))) srcLastText = activeFile
  if (project !== srcProject) {
    forgetSourcePdfs()
    srcProject = project
    srcSide.hidden = !project
    srcEntries = null; srcCited = {}; srcCitedAt = 0; srcSig = ''
    srcTexts.clear()
    srcOpen.clear(); srcShut.clear(); for (const set of Object.values(srcPicks)) set.clear()
    srcComing.clear(); srcRecent = []; srcFindState = {}
    srcQuery.value = ''
    $('srcMenu').hidePopover()
  }
  const shown = on && !srcOn
  if (shown) srcRecent = []
  srcOn = on
  if (project && !on && srcDoc) { clearTimeout(srcTimer); srcTimer = setTimeout(() => loadSourcePdfs().catch(() => {}), 1500) } // only the paper is on screen: notes of others still appear
  if (!on || !project) return
  paintSources() // the paper on screen is marked in the list
  queueSources(shown ? 0 : 400)
}
function queueSources(wait = 400) { clearTimeout(srcTimer); srcTimer = setTimeout(loadSources, wait) }

async function loadSources() {
  if (!srcOn || !srcProject || !docId) return
  const project = srcProject, seq = ++srcSeq
  try {
    let usage = null
    if (Date.now() - srcCitedAt > 10000) {
      srcCitedAt = Date.now()
      usage = api('GET', `/api/projects/${project}/bib-usage`).then(r => { if (project === srcProject) { srcCited = r.usage || {}; paintSources() } }, () => {})
    }
    const [entries] = await Promise.all([srcProjectEntries(), loadSourcePdfs(), srcEntries ? null : usage]) // the first list is grouped right from the start
    if (seq !== srcSeq || project !== srcProject) return
    srcEntries = entries
    paintSources()
  } catch (e) { if (seq === srcSeq) { console.warn('sources', e); if (!srcEntries) srcList.replaceChildren(el('div', 'histEmpty', e.message)) } }
}

const SRC_ACCENTS = { '"': '\u0308', "'": '\u0301', '`': '\u0300', '^': '\u0302', '~': '\u0303', '=': '\u0304', '.': '\u0307', c: '\u0327', v: '\u030c', H: '\u030b', r: '\u030a', k: '\u0328', u: '\u0306' }
const srcPlain = raw => String(raw || '').replace(/\\(?:(["'`^~=.])\s*|([cvHrku])(?:\s+|(?=\{)))\{?\\?([A-Za-z])\}?/g, (all, mark, name, letter) => letter + SRC_ACCENTS[mark || name]) // a BibTeX value as people read it
  .replace(/\\ss\b\s?/g, 'ß').replace(/\\([&%$#_])/g, '$1').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim().normalize('NFC')
const srcPeople = e => { // Kim & Park, Kim et al.
  const names = zoteroSplitTop(e.author, ' and ').map(p => zoteroOuterBraced(p) ? p : p.includes(',') ? zoteroSplitTop(p, ',')[0] : p.split(/\s+/).at(-1)).map(srcPlain)
  return names.length > 2 || /^others$/i.test(names[1]) ? t('sources.etAl', { name: names[0] }) : names.join(' & ')
}
const srcWords = e => srcPlain([e.key, e.title, e.year, e.author].join(' ')).toLowerCase()

async function openSourceEntry(entry) { // the entry in its .bib file
  if (!await switchTab(entry.path) || activeFile !== entry.path) return
  bibQuery = ''
  window.refreshBibAfterSync?.(entry.key)
  autoCloseDrawer()
}

// --- The list: one row per source, its highlights and notes unfold below ---
const srcMarkWords = m => (m.quote + ' ' + m.note).toLowerCase()
function srcNaming(entry) { // the name its members gave it, else as a citation names it: author and year, or the title without an author
  const title = srcPlain(entry.title) || '@' + entry.key, own = srcPlain(entry.own) || srcNames[entry.key] || '', by = [srcPeople(entry) || title, (/\d{4}/.exec(entry.year) || [''])[0]].filter(Boolean).join(' ')
  return { own, by, name: own || by, title: own || srcPeople(entry) ? title : '' }
}
const srcRank = item => { const at = item.entry ? srcRecent.indexOf(item.entry.key) : -1; return at < 0 ? srcRecent.length : at }
function srcItems() {
  return [...srcEntries.map(entry => {
    const pdf = srcMatches.map.get(entry), names = srcNaming(entry)
    return { entry, pdf, id: pdf?.id || entry.path + '|' + entry.key, ...names, words: srcWords(entry) + ' ' + names.own.toLowerCase(), cited: !!srcCited[entry.key], year: entry.year }
  }), ...srcMatches.rest.map(pdf => ({ pdf, id: pdf.id, name: pdf.title || (pdf.key ? '@' + pdf.key : t('sources.paper')), title: t('sources.looseOne'), words: (pdf.title + ' ' + pdf.key).toLowerCase(), cited: false, year: '' }))]
    .sort((a, b) => srcRank(a) - srcRank(b) || a.name.localeCompare(b.name) || a.year.localeCompare(b.year))
}
const ICO_GET = svgI('<path d="M8 2.5v7.5M4.8 7L8 10.2 11.2 7M3 13.2h10"/>'), ICO_PUT = svgI('<path d="M8 10.5V3M4.8 6L8 2.8 11.2 6M3 13.2h10"/>')
const SRC_GET_ICON = svgI('<path d="M9 1.8H4.6a1.1 1.1 0 0 0-1.1 1.1v10.2a1.1 1.1 0 0 0 1.1 1.1h6.8a1.1 1.1 0 0 0 1.1-1.1V5.3z"/><path d="M8 7.2v4M6 9.2h4"/>')
const SRC_CONTENT = { notes: m => !!m.note, marks: m => !m.note }
function srcFilter(items, words) { // what the search and the filter leave, with the counts of the menu
  const { used, content, people } = srcPicks, add = (counts, key) => counts.set(key, (counts.get(key) || 0) + 1)
  for (const counts of Object.values(srcCounts)) counts.clear()
  const kinds = [...content].filter(k => SRC_CONTENT[k])
  const has = (item, marks, key) => key === 'pdf' ? !!item.pdf : key === 'noPdf' ? !item.pdf : marks.some(SRC_CONTENT[key])
  return items.flatMap(item => {
    const all = item.pdf?.marks || [], own = words.every(w => item.words.includes(w))
    const found = own ? all : all.filter(m => { const text = srcMarkWords(m) + ' ' + item.words; return words.every(w => text.includes(w)) })
    if (!own && !found.length) return []
    const theirs = people.size ? found.filter(m => people.has(m.username)) : found
    const byPeople = !people.size || theirs.length > 0, byContent = !content.size || [...content].some(k => has(item, theirs, k))
    const use = item.cited ? 'cited' : 'new', byUse = !used.size || used.has(use)
    if (byUse && byPeople) for (const { key } of srcOptions.content) if (has(item, theirs, key)) add(srcCounts.content, key)
    if (byUse && (!content.size || [...content].some(k => has(item, found, k)))) for (const name of new Set(found.map(m => m.username))) add(srcCounts.people, name)
    if (byPeople && byContent) add(srcCounts.used, use)
    if (!byUse || !byPeople || !byContent) return []
    const marks = kinds.length && !content.has('pdf') ? theirs.filter(m => kinds.some(k => SRC_CONTENT[k](m))) : theirs
    return [{ ...item, marks, unfold: words.length && !own || people.size || kinds.length }]
  })
}
const srcFilters = panelFilter('src', {
  find: 'sources.findOptions', none: 'sources.noOptions', labels: { used: 'sources.used', content: 'sources.content', people: 'sources.people' },
  options: srcOptions, selected: srcPicks, counts: srcCounts, changed: () => paintSources(),
  face: (group, { key, label }) => {
    if (group !== 'people') return [el('span', 'reviewName', label)]
    const av = el('span', 'reviewAv')
    paintAuthorAvatar(av, key)
    return [av, el('span', 'reviewName', label)]
  },
})

function srcButton(icon, label, run, extra = '') {
  const b = icoBtn('srcAct' + extra, icon)
  b.title = label; b.setAttribute('aria-label', label)
  b.onclick = e => { e.stopPropagation(); run(b) }
  return b
}
function srcSpinner() {
  const icon = el('span', 'srcIcon')
  icon.append(el('span', 'spin'))
  return icon
}
function srcComingRow(paper) { // added a moment ago: on its way into the .bib file
  const row = el('div', 'srcRow'), top = el('div', 'srcTop'), name = el('b')
  row.setAttribute('aria-busy', 'true'); row.title = paper.title
  name.append(el('span', null, paperBy(paper))); top.append(name)
  if (paper.free_pdf) top.append(el('small', null, t('sources.pdfComing')))
  row.append(srcSpinner(), top)
  return row
}
function srcRow(item) { // a click folds its notes; without any it opens the PDF, or else the entry. The icon always opens the PDF
  const { entry, pdf, marks } = item, row = el('div', 'srcRow'), top = el('div', 'srcTop'), acts = el('div', 'srcActs')
  if (entry) row.dataset.key = entry.key
  row.dataset.item = item.id
  row.title = [item.name, item.own && item.by, item.title, entry && '@' + entry.key].filter(Boolean).join('\n')
  const read = () => openSourceTab(pdf.id).catch(e => toast(e.message)), folds = marks.length > 0, open = folds && (item.unfold ? !srcShut.has(item.id) : srcOpen.has(item.id))
  if (entry && srcBusy.has(entry.key)) row.append(srcSpinner())
  else if (pdf) {
    const icon = srcButton('<span class="ti" data-kind="pdf" aria-hidden="true"></span>', t('sources.openPdf'), read, ' srcPdf')
    icon.classList.add('srcIcon'); row.append(icon)
  } else {
    const ways = srcMayAttach() ? srcPdfWays(entry).filter(i => !i.disabled) : [], icon = ways.length ? srcButton(navIcons.citations + SRC_GET_ICON, t('sources.addPdf'), b => ways.length > 1 ? window.showMenuAt(b, ways) : ways[0].run(), ' srcGet') : el('span')
    icon.classList.add('srcIcon'); row.append(icon)
    if (!ways.length) icon.innerHTML = navIcons.citations
  }
  const [, who, year] = /^(.+)( \d{4})$/.exec(item.name) || [, item.name], name = el('b') // the year stays in sight behind a long name
  name.append(el('span', null, who)); if (year) name.append(year)
  top.append(name)
  if (entry && srcBusy.has(entry.key)) top.append(el('small', null, t('sources.pdfComing')))
  else if (marks.length) top.append(el('small', null, marks.length))
  row.append(top)
  row.classList.toggle('on', !!pdf && activeFile === '@source/' + pdf.id)
  const more = srcButton(ICO_MORE, t('sources.actions'), b => window.showMenuAt(b, srcMenuItems(entry, pdf, row), 'left'))
  if (entry && srcMayCite()) acts.append(srcButton(SRC_QUOTE_ICON, t('sources.cite'), () => srcCite(entry.key, entry.path).catch(e => toast(e.message)), ' srcCite'))
  acts.append(more)
  row.append(acts)
  if (folds) {
    const arrow = el('span', 'srcFold')
    arrow.innerHTML = ICO_NEXT
    row.classList.add('folds'); row.setAttribute('aria-expanded', String(open))
    row.append(arrow)
  }
  row.oncontextmenu = e => { e.preventDefault(); more.click() }
  const go = () => {
    if (!folds) return pdf ? read() : openSourceEntry(entry)
    const set = item.unfold ? srcShut : srcOpen
    if (!set.delete(item.id)) set.add(item.id)
    const on = row.getAttribute('aria-expanded') !== 'true' // here and not by a new list: the arrow turns
    row.setAttribute('aria-expanded', String(on))
    if (on) return row.after(...marks.map(m => srcMarkRow(pdf.id, m)))
    while (row.nextElementSibling?.classList.contains('srcMarkRow')) row.nextElementSibling.remove()
  }
  row.onclick = e => { e.stopPropagation(); window.closeMenu?.(); go() }; kb(row, go)
  return [row, ...!open ? [] : marks.map(m => srcMarkRow(pdf.id, m))]
}
const SRC_KIND_ICONS = { 'is-note': ICO_COMMENT, 'is-mark': SRC_MARK_ICON, 'is-quoted': SRC_QUOTE_ICON }
function srcMarkRow(id, mark) {
  const kind = srcMarkKind(mark), row = el('div', 'srcSubRow srcMarkRow ' + kind), acts = el('div', 'srcActs'), meta = el('small', null, t('sources.pageShort', { n: mark.label }))
  row.dataset.mark = mark.id
  row.classList.toggle('on', srcCard?.id === mark.id)
  row.innerHTML = SRC_KIND_ICONS[kind]
  if (srcOptions.people.length > 1 || mark.username !== user) {
    const av = el('span', 'reviewAv')
    paintAuthorAvatar(av, mark.username)
    meta.append(av)
  }
  row.append(el('span', 'srcMarkText', mark.note || mark.quote), meta)
  row.title = [mark.note, mark.quote, [t('sources.pageShort', { n: mark.label }), mark.username, mark.quoted && t('sources.cited')].filter(Boolean).join(' · ')].filter(Boolean).join('\n')
  if (srcMayCite()) acts.append(srcButton(SRC_QUOTE_ICON, t('sources.quoteWords'), () => citeSourceMark(id, mark, true).catch(e => toast(e.message)), ' srcCite'))
  const items = sourceMarkItems(id, mark)
  if (items.length) {
    const more = srcButton(ICO_MORE, t('sources.markActions'), b => window.showMenuAt(b, items, 'left'))
    acts.append(more)
    row.oncontextmenu = e => { e.preventDefault(); more.click() }
  }
  row.append(acts)
  const go = () => openSourceTab(id, { mark: mark.id }).catch(e => toast(e.message))
  row.onclick = e => { e.stopPropagation(); window.closeMenu?.(); go() }; kb(row, go)
  return row
}
function showSourceMarkRow() { // the one whose card is open
  for (const row of srcList.querySelectorAll('.srcMarkRow')) row.classList.toggle('on', srcCard?.id === row.dataset.mark)
}
function srcPdfWays(entry) { // how a source without a PDF gets one
  const facts = srcFacts(entry), taken = srcKeyTaken(entry.key)
  return [{ label: t('sources.getFree'), icon: ICO_GET, disabled: !facts.doi || taken, run: () => fetchSourcePdf(facts.doi, facts) }, { label: t('sources.uploadPdf') + ' …', icon: ICO_PUT, disabled: taken, run: () => pickSourcePdf(facts) }]
}
function srcMenuItems(entry, pdf, row = null) { // one menu for the row (row), the tab and the bar of the paper: same names, same order
  const items = []
  if (row && pdf) items.push({ label: t('sources.openPdf'), icon: ICO_EYE, run: () => openSourceTab(pdf.id) })
  if (srcMayAttach()) items.push({ label: t('sources.rename'), icon: ICO_EDIT, run: () => renameSource(entry, pdf) })
  if (entry) items.push({ label: t('sources.cite'), quote: true, icon: SRC_QUOTE_ICON, disabled: !srcMayCite(), run: () => srcCite(entry.key, entry.path).catch(e => toast(e.message)) },
    { label: t('sources.showEntry'), icon: navIcons.citations, run: () => openSourceEntry(entry) })
  if (items.length && (pdf || srcMayAttach())) items.push({ sep: true })
  if (pdf) items.push({ label: t('sources.download'), icon: ICO_GET, run: () => downloadSourcePdf(pdf.id) })
  if (srcMayAttach()) items.push(...!pdf ? srcPdfWays(entry) : [
    { label: t('sources.replace') + ' …', icon: ICO_PUT, run: () => pickSourcePdf({ ...entry ? srcFacts(entry) : { key: pdf.key, doi: pdf.doi, title: pdf.title }, source_id: pdf.id }) },
    { label: t('sources.moveTo'), icon: ICO_LINK, run: async () => chooseSource(await srcProjectEntries(), e => assignSourcePdf(pdf, e)) },
    { label: t('sources.removePdf'), icon: ICO_TRASH, danger: true, run: () => removeSourcePdf(pdf) }])
  return items
}
async function renameSource(entry, pdf) { // in its row, for everyone in the project; its .bib file keeps the name
  try {
    entry ||= srcEntryOf(await srcProjectEntries(), pdf.id)
    const id = pdf?.id || entry.path + '|' + entry.key, rowOf = () => [...srcList.querySelectorAll('.srcRow')].find(r => r.dataset.item === id)
    if (!srcOn) window.setSide(false, false, 'sources')
    if (!srcEntries) { clearTimeout(srcTimer); await loadSources() }
    if (!rowOf()) { srcQuery.value = ''; for (const set of Object.values(srcPicks)) set.clear(); paintSources(true) }
    const row = rowOf(), names = entry ? srcNaming(entry) : { name: pdf.title || t('sources.paper') }
    if (!row) return
    row.scrollIntoView({ block: 'nearest' })
    const typed = await sidebarInlineRename(row, row.querySelector('.srcTop b'), names.name, { label: t('sources.rename'), maxLen: 200, empty: !!entry })
    if (typed !== null) { // an emptied name is author and year again
      const name = typed === names.by ? '' : typed
      if (entry) {
        await api('PUT', srcUrl('names'), { path: entry.path, key: entry.key, name })
        for (const e of srcEntries || []) if (e.key === entry.key && e.path === entry.path) e.own = name.replace(/[{}\\]/g, ' ')
        queueSources(1000) // an open .bib gets the change a moment later
      } else await api('PATCH', srcUrl(pdf.id), { key: pdf.key, doi: pdf.doi, title: typed })
      await loadSourcePdfs()
    }
  } catch (e) { toast(e.message) }
  paintSources(true)
  srcList.querySelector('.srcRow:focus')?.scrollIntoView({ block: 'nearest' }) // its new name may sort it elsewhere
}

function paintSources(now = false) {
  if (!srcEntries || !srcOn || srcList.querySelector('.renameInput')) return // renameSource() paints when it is done
  const q = srcQuery.value.trim(), words = q.toLowerCase().split(/\s+/).filter(Boolean)
  $('srcQClear').hidden = !srcQuery.value
  $('srcAdd').hidden = !srcMayAdd() && !srcMayAttach()
  const sig = JSON.stringify([q, srcEntries, srcCited, srcPdfRev, docProject, [...srcBusy], langCur, srcMayAttach(), srcMayCite(), srcMayAdd(), Object.values(srcPicks).map(s => [...s]), isSourceTab(activeFile) && activeFile])
  if (sig === srcSig && !now) return
  srcSig = sig
  srcMatches = matchSourcePdfs(srcEntries, srcPdfs || [])
  srcOptions.used = [['cited', 'sources.cited'], ['new', 'sources.notCited']].map(([key, label]) => ({ key, label: t(label) }))
  srcOptions.content = [['notes', 'sources.withNotes'], ['marks', 'sources.withMarks'], ['pdf', 'sources.withPdf'], ['noPdf', 'sources.withoutPdf']].map(([key, label]) => ({ key, label: t(label) }))
  srcOptions.people = [...new Set((srcPdfs || []).flatMap(p => p.marks.map(m => m.username)))].sort((a, b) => a.localeCompare(b)).map(key => ({ key, label: key }))
  for (const name of srcPicks.people) if (!srcOptions.people.some(o => o.key === name)) srcPicks.people.delete(name)
  const asked = JSON.stringify([q, Object.values(srcPicks).map(s => [...s])])
  if (asked !== srcAsked) { srcAsked = asked; srcShut.clear() }
  const all = srcItems(), hits = srcFilter(all, words)
  $('srcShown').textContent = !all.length ? '' : hits.length < all.length ? t('sources.shown', { n: hits.length, all: all.length }) : t('sources.all', { n: all.length })
  srcFilters.render(); srcFilters.update()

  const held = document.activeElement, at = srcList.contains(held) ? held.closest('[data-item],[data-mark]') : null, top = srcList.scrollTop
  const coming = [...srcComing.values()].filter(paper => !paperEntry(srcEntries, paper)).reverse()
  srcList.replaceChildren(...coming.map(srcComingRow), ...hits.slice(0, 300).flatMap(srcRow))
  if (hits.length > 300) srcList.append(el('div', 'histEmpty', t('sources.tooMany', { n: hits.length - 300 })))
  if (!hits.length && !coming.length) {
    const none = el('div', 'histEmpty', t(all.length ? 'sources.noMatch' : 'sources.empty')), go = el('button', 'btn', t('sources.findWeb'))
    go.type = 'button'; go.onclick = () => openPaperSearch(q)
    if (srcMayAdd()) none.append(go)
    srcList.append(none)
  }
  srcList.scrollTop = top
  if (at) srcList.querySelector(at.dataset.mark ? `[data-mark="${CSS.escape(at.dataset.mark)}"]` : `[data-item="${CSS.escape(at.dataset.item)}"]`)?.focus({ preventScroll: true })
}
// --- The paper search: what is added lands on top of the list at once ---
let srcFindState = {} // { q, papers, page, more, since, free, bibPath }, kept while the project is open
function openPaperSearch(q = '') {
  if (q && q !== srcFindState.q) srcFindState = { q }
  const state = srcFindState, target = citeTargetSelect(state), files = target.controls, body = el('div', 'mBody')
  const entries = async () => { const list = await srcProjectEntries(); target.paintFiles(); files.hidden = files.querySelectorAll('option').length < 2; return list }
  files.hidden = true
  const dlg = openZoteroModal(t('sources.addSource'), body), project = docProject
  dlg.overlay.classList.add('paperFind')
  const pane = mountPaperFind(body, { state, controls: files, entries, canAdd: srcMayAdd, coming: paper => srcComing.has(paper.id), add: paper => {
    if (docProject !== project) { dlg.close(); return Promise.resolve() }
    if (state.papers.length === 1) dlg.close() // asked for this one, by its DOI
    return addFoundSource(paper, state.bibPath)
  } })
  pane.focus()
  if (q && !state.papers) pane.start()
}

srcQuery.oninput = () => paintSources()
$('srcQClear').onclick = () => { srcQuery.value = ''; paintSources(); srcQuery.focus() }
$('srcSearch').onsubmit = e => e.preventDefault()
$('srcAdd').onclick = e => {
  e.stopPropagation()
  const items = []
  if (srcMayAdd()) items.push({ label: t('sources.addSearch') + ' …', icon: navIcons.search, run: () => openPaperSearch() })
  if (srcMayAttach()) items.push({ label: t('sources.uploadPdf') + ' …', icon: ICO_PUT, run: () => pickSourcePdf() })
  window.showMenuAt($('srcAdd'), items, 'left')
}
