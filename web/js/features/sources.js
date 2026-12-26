// Sources panel: the entries of the project's .bib files, and the paper search. The .bib files stay the only list.
const srcList = $('srcList'), srcQuery = $('srcQ')
const srcTexts = new Map() // path -> { version, text }
const srcPicks = { content: new Set(), people: new Set() }, srcOptions = { content: [], people: [] }, srcCounts = { content: new Map(), people: new Map() }
const srcOpen = new Set() // PDFs whose highlights are unfolded
let srcShown = 'all', srcFound = null // the catalogue search: { q, papers, page, more, busy, error, open }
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
  return texts.flatMap((text, i) => citeEntriesOf(text, paths[i].path))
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
    srcOpen.clear(); for (const set of Object.values(srcPicks)) set.clear()
    srcShown = 'all'; srcFound = null
    srcQuery.value = ''
    $('srcMenu').hidePopover()
  }
  const shown = on && !srcOn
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
function srcItems() {
  return [...srcEntries.map(entry => {
    const pdf = srcMatches.map.get(entry), title = srcPlain(entry.title) || '@' + entry.key, by = [srcPeople(entry), (/\d{4}/.exec(entry.year) || [''])[0]].filter(Boolean).join(' ')
    return { entry, pdf, id: pdf?.id || entry.path + '|' + entry.key, name: by || title, title: by ? title : '', words: srcWords(entry), cited: !!srcCited[entry.key], year: entry.year }
  }), ...srcMatches.rest.map(pdf => ({ pdf, id: pdf.id, name: pdf.title || (pdf.key ? '@' + pdf.key : t('sources.paper')), title: t('sources.looseOne'), words: (pdf.title + ' ' + pdf.key).toLowerCase(), cited: false, year: '' }))]
    .sort((a, b) => a.name.localeCompare(b.name) || a.year.localeCompare(b.year))
}
const SRC_CONTENT = { notes: m => !!m.note, marks: m => !m.note }
function srcFilter(items, words) { // what the search and the filter leave, with the counts of the menu
  const { content, people } = srcPicks, add = (counts, key) => counts.set(key, (counts.get(key) || 0) + 1)
  for (const counts of Object.values(srcCounts)) counts.clear()
  const kinds = [...content].filter(k => SRC_CONTENT[k])
  const has = (item, marks, key) => key === 'pdf' ? !!item.pdf : key === 'noPdf' ? !item.pdf : marks.some(SRC_CONTENT[key])
  return items.flatMap(item => {
    const all = item.pdf?.marks || [], own = words.every(w => item.words.includes(w))
    const found = own ? all : all.filter(m => { const text = srcMarkWords(m) + ' ' + item.words; return words.every(w => text.includes(w)) })
    if (!own && !found.length) return []
    const theirs = people.size ? found.filter(m => people.has(m.username)) : found
    const byPeople = !people.size || theirs.length > 0, byContent = !content.size || [...content].some(k => has(item, theirs, k))
    if (srcShown === 'all' || srcShown === (item.cited ? 'cited' : 'new')) {
      if (byPeople) for (const { key } of srcOptions.content) if (has(item, theirs, key)) add(srcCounts.content, key)
      if (!content.size || [...content].some(k => has(item, found, k))) for (const name of new Set(found.map(m => m.username))) add(srcCounts.people, name)
    }
    if (!byPeople || !byContent) return []
    const marks = kinds.length && !content.has('pdf') ? theirs.filter(m => kinds.some(k => SRC_CONTENT[k](m))) : theirs
    return [{ ...item, marks, unfold: words.length && !own || people.size || kinds.length }]
  })
}
const srcFilters = panelFilter('src', {
  find: 'sources.findOptions', none: 'sources.noOptions', labels: { content: 'sources.content', people: 'sources.people' },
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
function srcRow(item) {
  const { entry, pdf, marks } = item, row = el('div', 'srcRow'), top = el('div', 'srcTop'), sub = el('div', 'srcSub'), acts = el('div', 'srcActs')
  if (entry) { row.dataset.key = entry.key; row.title = '@' + entry.key }
  row.dataset.item = item.id
  top.append(el('b', null, item.name))
  if (marks.length) top.append(el('small', null, marks.length))
  sub.append(el('span', null, item.title))
  if (entry && srcBusy.has(entry.key)) sub.append(el('small', null, t('sources.pdfComing')))
  else if (pdf && entry) sub.append(el('small', null, 'PDF'))
  row.classList.toggle('on', !!pdf && activeFile === '@source/' + pdf.id)
  const more = srcButton(ICO_MORE, t('sources.actions'), b => window.showMenuAt(b, entry ? srcRowItems(entry) : sourceTabMenu(pdf.id), 'left'))
  if (entry && srcMayCite()) acts.append(srcButton(SRC_QUOTE_ICON, t('sources.cite'), () => srcCite(entry.key, entry.path).catch(e => toast(e.message)), ' srcCite'))
  acts.append(more)
  row.append(top, sub, acts)
  const open = marks.length && (item.unfold || srcOpen.has(item.id))
  if (marks.length) {
    const fold = icoBtn('srcFold', ICO_NEXT)
    fold.title = t('sources.marks'); fold.setAttribute('aria-label', fold.title); fold.setAttribute('aria-expanded', String(!!open))
    fold.onclick = e => { e.stopPropagation(); if (!srcOpen.delete(item.id)) srcOpen.add(item.id); paintSources(true) }
    row.prepend(fold)
  }
  row.oncontextmenu = e => { e.preventDefault(); more.click() }
  const go = () => {
    if (!pdf) return more.click() // nothing to read yet: what can be done with it
    if (marks.length) srcOpen.add(item.id)
    openSourceTab(pdf.id).catch(e => toast(e.message))
  }
  row.onclick = e => { e.stopPropagation(); go() }; kb(row, go) // the click would close the menu again
  return [row, ...open ? marks.map(m => srcMarkRow(pdf.id, m)) : []]
}
function srcMarkRow(id, mark) {
  const kind = srcMarkKind(mark), row = el('div', 'srcMarkRow ' + kind), acts = el('div', 'srcActs'), meta = el('small')
  row.dataset.mark = mark.id
  row.classList.toggle('on', srcCard?.id === mark.id)
  meta.append(el('i', 'srcDot'), [t('sources.pageShort', { n: mark.label }), mark.quoted && t('sources.cited')].filter(Boolean).join(' · '))
  if (srcOptions.people.length > 1 || mark.username !== user) {
    const av = el('span', 'reviewAv')
    paintAuthorAvatar(av, mark.username)
    meta.append(av, el('span', 'reviewName', mark.username))
  }
  row.append(el('div', 'srcMarkText', mark.note || mark.quote), meta)
  if (mark.note) row.title = mark.quote
  if (srcMayCite()) acts.append(srcButton(SRC_QUOTE_ICON, t('sources.quoteWords'), () => citeSourceMark(id, mark, true).catch(e => toast(e.message)), ' srcCite'))
  const items = sourceMarkItems(id, mark)
  if (items.length) {
    const more = srcButton(ICO_MORE, t('sources.markActions'), b => window.showMenuAt(b, items, 'left'))
    acts.append(more)
    row.oncontextmenu = e => { e.preventDefault(); more.click() }
  }
  row.append(acts)
  const go = () => openSourceTab(id, { mark: mark.id }).catch(e => toast(e.message))
  row.onclick = e => { e.stopPropagation(); go() }; kb(row, go)
  return row
}
function showSourceMarkRow() { // the one whose card is open
  for (const row of srcList.querySelectorAll('.srcMarkRow')) row.classList.toggle('on', srcCard?.id === row.dataset.mark)
}
function srcRowItems(entry) {
  const pdf = srcMatches.map.get(entry), facts = srcFacts(entry), items = []
  if (pdf) items.push({ label: t('sources.openPdf'), icon: ICO_EYE, run: () => openSourceTab(pdf.id) })
  items.push({ label: t('sources.cite'), icon: SRC_QUOTE_ICON, disabled: !srcMayCite(), run: () => srcCite(entry.key, entry.path).catch(e => toast(e.message)) },
    { label: t('sources.showEntry'), icon: ICO_EDIT, run: () => openSourceEntry(entry) })
  if (!srcMayAttach()) return items
  items.push({ sep: true })
  if (pdf) items.push({ label: t('sources.replace') + ' …', icon: ICO_LINK, run: () => pickSourcePdf({ ...facts, source_id: pdf.id }) }, { label: t('sources.removePdf'), icon: ICO_TRASH, danger: true, run: () => removeSourcePdf(pdf) })
  else items.push({ label: t('sources.getFree'), icon: ICO_SHARE_IN, disabled: !facts.doi || srcKeyTaken(entry.key), run: () => fetchSourcePdf(facts.doi, facts) }, { label: t('sources.uploadPdf'), icon: ICO_LINK, disabled: srcKeyTaken(entry.key), run: () => pickSourcePdf(facts) })
  return items
}

function paintSources(now = false) {
  if (!srcEntries || !srcOn) return
  const q = srcQuery.value.trim(), words = q.toLowerCase().split(/\s+/).filter(Boolean)
  $('srcQClear').hidden = !srcQuery.value
  $('srcAdd').hidden = !srcMayAdd() && !srcMayAttach()
  if (srcFound && srcFound.q !== q) srcFound = null
  const sig = JSON.stringify([q, srcEntries, srcCited, srcPdfRev, docProject, [...srcBusy], langCur, srcMayAttach(), srcMayCite(), srcMayAdd(), srcShown, Object.values(srcPicks).map(s => [...s]), isSourceTab(activeFile) && activeFile])
  if (sig === srcSig && !now) return
  srcSig = sig
  srcMatches = matchSourcePdfs(srcEntries, srcPdfs || [])
  srcOptions.content = [['notes', 'sources.withNotes'], ['marks', 'sources.withMarks'], ['pdf', 'sources.withPdf'], ['noPdf', 'sources.withoutPdf']].map(([key, label]) => ({ key, label: t(label) }))
  srcOptions.people = [...new Set((srcPdfs || []).flatMap(p => p.marks.map(m => m.username)))].sort((a, b) => a.localeCompare(b)).map(key => ({ key, label: key }))
  for (const name of srcPicks.people) if (!srcOptions.people.some(o => o.key === name)) srcPicks.people.delete(name)
  const items = srcFilter(srcItems(), words), hits = items.filter(i => srcShown === 'all' || srcShown === (i.cited ? 'cited' : 'new'))
  srcFilters.render(); srcFilters.update()
  paintSourceStatus(items)

  const held = document.activeElement, at = srcList.contains(held) ? held.closest('[data-item],[data-mark]') : null, top = srcList.scrollTop
  srcList.replaceChildren(...hits.slice(0, 300).flatMap(srcRow))
  if (hits.length > 300) srcList.append(el('div', 'histEmpty', t('sources.tooMany', { n: hits.length - 300 })))
  if (!hits.length) srcList.append(el('div', 'histEmpty', t(srcMatches.rest.length || srcEntries.length ? 'sources.noMatch' : 'sources.empty')))
  if (q && srcMayAdd()) srcList.append(...srcCatalogue(hits))
  srcList.scrollTop = top
  if (at) srcList.querySelector(at.dataset.mark ? `[data-mark="${CSS.escape(at.dataset.mark)}"]` : `[data-item="${CSS.escape(at.dataset.item)}"]`)?.focus({ preventScroll: true })
}
function paintSourceStatus(items) { // as Open/Resolved in the comments panel
  const status = $('srcStatus'), cited = items.filter(i => i.cited).length
  const options = [['all', 'sources.all', items.length, navIcons.citations], ['cited', 'sources.cited', cited, ICO_CHECK], ['new', 'sources.notCited', items.length - cited, '<span class="cRowDot" aria-hidden="true"></span>']].map(([key, label, count, icon]) => ({ key, label: t(label), count, icon }))
  const now = options.find(o => o.key === srcShown)
  status.replaceChildren(navGlyph(now.icon), now.label, el('span', 'cCnt', String(now.count)))
  status.onclick = e => {
    e.stopPropagation()
    if (status.getAttribute('aria-expanded') === 'true') return window.closeMenu(true)
    window.showMenuAt(status, options.map(({ key, ...o }) => ({ ...o, checked: key === srcShown, run: () => { srcShown = key; paintSources(); status.focus() } })), 'left', { name: 'srcStatus', focusChecked: true })
  }
}

// --- Beyond the project: the same words in the public catalogues ---
function srcCatalogue(hits) { // hits: the sources of the project that are listed above already
  if (!srcFound) {
    const go = el('button', 'srcWeb')
    go.type = 'button'
    go.append(navGlyph(navIcons.search), el('span', null, t('sources.findWeb')))
    go.title = t('sources.findPrivacy')
    go.onclick = () => searchCatalogue(1)
    return [go]
  }
  const { papers, busy, error, more } = srcFound, out = [el('div', 'srcSec', t('sources.fromWeb'))]
  if (papers.length) {
    const target = citeTargetSelect(srcFound)
    if (target.controls.querySelectorAll('option').length > 1) out.push(target.controls)
  }
  const own = srcItems()
  for (const paper of papers) { // one that is in the project, or was just added, is its row there: ready to read and cite
    const entry = paperEntry(srcEntries, paper), item = entry && own.find(i => i.entry === entry)
    if (!item) out.push(srcPaperRow(paper))
    else if (!hits.some(i => i.id === item.id)) out.push(...srcRow({ ...item, marks: item.pdf?.marks || [] }))
  }
  if (error) {
    const note = el('div', 'histEmpty', error), again = el('button', 'btn', t('common.retry'))
    again.type = 'button'; again.onclick = () => searchCatalogue(papers.length ? srcFound.page + 1 : 1)
    note.append(again); out.push(note)
  } else if (busy) out.push(el('div', 'histEmpty', t('sources.searching')))
  else if (!papers.length) out.push(el('div', 'histEmpty', t('sources.noPapers')))
  else if (more) {
    const next = el('button', 'srcWeb', t('sources.more'))
    next.type = 'button'; next.onclick = () => searchCatalogue(srcFound.page + 1)
    out.push(next)
  }
  return out
}
function srcPaperRow(paper) {
  const row = el('div', 'srcRow srcPaper'), top = el('div', 'srcTop'), names = paper.authors.map(n => n.includes(',') ? n.split(',')[0] : n.split(/\s+/).at(-1))
  const by = names.length > 2 || paper.more_authors ? t('sources.etAl', { name: names[0] }) : names.join(' & ')
  top.append(el('b', null, [by, paper.year].filter(Boolean).join(' ') || paper.title))
  const facts = [paper.container, paper.cited > 1 && t('sources.citedBy', { n: paper.cited.toLocaleString(document.documentElement.lang || undefined) }), paper.free_pdf && t('sources.freePdf')].filter(Boolean).join(' · ')
  row.append(top, el('div', 'srcPaperTitle', paper.title))
  if (facts) row.append(el('div', 'srcFacts', facts))
  const open = srcFound.open === paper.id
  if (paper.abstract && open) row.append(el('p', 'srcAbstract', paper.abstract))
  if (paper.abstract) {
    const go = () => { srcFound.open = open ? null : paper.id; paintSources(true) }
    row.setAttribute('aria-expanded', String(open)); row.title = t('sources.abstract')
    row.onclick = go; kb(row, go)
  }
  const add = srcButton(ICO_PLUS, t('sources.add'), async () => {
    add.disabled = true
    try { await addFoundSource(paper, srcFound?.bibPath || defaultCiteBibPath()) } catch (e) { toast(citeLookupError(e)); add.disabled = false }
  }, ' srcPlus')
  row.append(add)
  return row
}
async function searchCatalogue(page) {
  const q = srcQuery.value.trim(), mine = srcFound = { ...srcFound?.q === q ? srcFound : { q, papers: [], page: 0 }, busy: true, error: '' }
  paintSources(true)
  srcList.querySelector('.srcSec')?.scrollIntoView({ block: 'nearest' })
  try {
    const got = await api('GET', '/api/papers/search?' + new URLSearchParams({ q, page }))
    mine.papers.push(...got.papers.filter(p => !mine.papers.some(x => x.id === p.id)))
    Object.assign(mine, { page, more: got.more })
  } catch (e) { mine.error = citeLookupError(e) }
  mine.busy = false
  if (srcFound === mine) paintSources(true)
}

srcQuery.oninput = () => paintSources()
$('srcQClear').onclick = () => { srcQuery.value = ''; paintSources(); srcQuery.focus() }
$('srcSearch').onsubmit = e => { e.preventDefault(); if (srcQuery.value.trim() && srcMayAdd()) searchCatalogue(1) }
$('srcAdd').onclick = e => {
  e.stopPropagation()
  const items = []
  if (srcMayAdd()) items.push({ label: t('sources.addSearch'), icon: navIcons.search, run: () => { srcQuery.focus(); toast(t('sources.addHint'), null, null, 4000) } })
  if (srcMayAttach()) items.push({ label: t('sources.uploadPdf') + ' …', icon: ICO_LINK, run: () => pickSourcePdf() })
  window.showMenuAt($('srcAdd'), items, 'left')
}
