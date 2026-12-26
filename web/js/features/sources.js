// Sources panel: the entries of the project's .bib files, and the paper search. The .bib files stay the only list.
const srcTabs = el('div', 'citeTabs'), srcListPane = el('div', 'srcPane'), srcFindPane = el('div', 'srcPane sbBody srcFind')
const srcList = el('div', 'sbBody srcList')
const srcFindState = {}
const srcTexts = new Map() // path -> { version, text }
let srcView = '', srcEntries = null, srcCited = {}, srcCitedAt = 0, srcTimer = 0, srcSeq = 0, srcSig = '', srcMatches = { map: new Map(), rest: [] }
const srcFolded = new Set() // closed groups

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
    for (const key of Object.keys(srcFindState)) delete srcFindState[key]
    srcQuery.value = ''
    if (srcView) srcShow('list')
  }
  const shown = on && !srcOn
  srcOn = on
  if (!on || !project) return
  if (!srcView) srcShow('list')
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

function srcRow(entry) {
  const row = el('div', 'srcRow'), more = icoBtn('srcMore', ICO_MORE), pdf = srcMatches.map.get(entry)
  row.dataset.key = entry.key
  const title = srcPlain(entry.title) || '@' + entry.key, by = [srcPeople(entry), (/\d{4}/.exec(entry.year) || [''])[0]].filter(Boolean).join(' ') // sorted and remembered by author and year
  row.append(el('div', 'srcTitle', by || title))
  const meta = el('div', 'srcMeta')
  meta.append(el('span', 'srcBy', by ? title : ''))
  if (srcBusy.has(entry.key)) meta.append(el('span', '', t('sources.pdfComing')))
  else if (pdf) meta.append(el('span', '', 'PDF'))
  row.append(meta, more)
  row.classList.toggle('on', !!pdf && activeFile === '@source/' + pdf.id)
  row.title = '@' + entry.key
  more.title = t('sources.actions'); more.setAttribute('aria-label', more.title)
  const menu = () => window.showMenuAt(more, srcRowItems(entry), 'left')
  more.onclick = e => { e.stopPropagation(); menu() }
  row.oncontextmenu = e => { e.preventDefault(); menu() }
  if (srcMayCite()) {
    const cite = icoBtn('srcMore', SRC_QUOTE_ICON); cite.classList.add('srcCite')
    cite.title = t('sources.cite'); cite.setAttribute('aria-label', cite.title)
    cite.onclick = e => { e.stopPropagation(); srcCite(entry.key, entry.path).catch(e => toast(e.message)) }
    row.insertBefore(cite, more)
  }
  const open = () => pdf ? openSourceTab(pdf.id).catch(e => toast(e.message)) : menu() // nothing to read yet: what can be done with it
  row.onclick = e => { e.stopPropagation(); open() }; kb(row, open) // the click would close the menu again
  return row
}
function srcLooseRow(pdf) { // a PDF whose entry is gone, or that never had one
  const row = el('div', 'srcRow'), more = icoBtn('srcMore', ICO_MORE), meta = el('div', 'srcMeta')
  row.dataset.pdf = pdf.id
  row.append(el('div', 'srcTitle', pdf.title || (pdf.key ? '@' + pdf.key : t('sources.paper'))))
  meta.append(el('span', 'srcBy'), el('span', '', 'PDF'))
  row.append(meta, more)
  row.classList.toggle('on', activeFile === '@source/' + pdf.id)
  more.title = t('sources.actions'); more.setAttribute('aria-label', more.title)
  more.onclick = e => { e.stopPropagation(); window.showMenuAt(more, sourceTabMenu(pdf.id), 'left') }
  const open = () => openSourceTab(pdf.id).catch(e => toast(e.message))
  row.onclick = open; kb(row, open)
  return row
}
function srcRowItems(entry) {
  const pdf = srcMatches.map.get(entry), facts = srcFacts(entry), items = []
  if (pdf) items.push({ label: t('sources.openPdf'), icon: ICO_EYE, run: () => openSourceTab(pdf.id) })
  items.push({ label: t('sources.cite'), icon: ICO_PLUS, disabled: !srcMayCite(), run: () => srcCite(entry.key, entry.path).catch(e => toast(e.message)) },
    { label: t('sources.showEntry'), icon: ICO_EDIT, run: () => openSourceEntry(entry) })
  if (!srcMayAttach()) return items
  items.push({ sep: true })
  if (pdf) items.push({ label: t('sources.replace') + ' …', run: () => pickSourcePdf({ ...facts, source_id: pdf.id }) }, { label: t('sources.removePdf'), danger: true, run: () => removeSourcePdf(pdf) })
  else items.push({ label: t('sources.getFree'), icon: ICO_SHARE_IN, disabled: !facts.doi || srcKeyTaken(entry.key), run: () => fetchSourcePdf(facts.doi, facts) }, { label: t('sources.uploadPdf'), icon: ICO_LINK, disabled: srcKeyTaken(entry.key), run: () => pickSourcePdf(facts) })
  return items
}

function srcGroup(name, label, rows, count = rows.length) { // folds like the files in the comments panel
  const group = el('details', 'reviewGroup'), head = el('summary', 'reviewFile')
  group.open = !srcFolded.has(name)
  head.onclick = () => { srcFolded[group.open ? 'add' : 'delete'](name) } // before it folds: the toggle event comes late, the list may be painted anew by then
  head.append(navGlyph(ICO_NEXT), el('span', 'reviewPath', label), el('small', null, count))
  group.append(head, ...rows)
  return group
}
function paintSources(now = false) {
  if (!srcEntries || !srcOn) return
  const q = srcQuery.value.trim().toLowerCase(), words = q.split(/\s+/).filter(Boolean)
  srcClear.hidden = !srcQuery.value
  srcMatches = matchSourcePdfs(srcEntries, srcPdfs || [])
  const sig = JSON.stringify([q, srcEntries, srcCited, srcPdfs, [...srcBusy], langCur, srcMayAttach(), srcMayCite(), isSourceTab(activeFile) && activeFile])
  if (sig === srcSig && !now) return
  srcSig = sig
  const label = e => (srcPeople(e) || e.title || e.key).toLowerCase()
  const hits = srcEntries.filter(e => { const text = srcWords(e); return words.every(w => text.includes(w)) })
    .sort((a, b) => label(a).localeCompare(label(b)) || a.year.localeCompare(b.year))
  const top = srcList.scrollTop, focus = srcList.contains(document.activeElement) ? document.activeElement.closest('.srcRow')?.dataset.key : null
  srcList.replaceChildren()
  let room = 300
  for (const [name, key, group] of [['cited', 'sources.cited', hits.filter(e => srcCited[e.key])], ['new', 'sources.notCited', hits.filter(e => !srcCited[e.key])]]) {
    if (!group.length) continue
    const rows = group.slice(0, room)
    room -= rows.length
    srcList.append(srcGroup(name, t(key), rows.map(srcRow), group.length))
  }
  const loose = srcMatches.rest.filter(p => words.every(w => (p.title + ' ' + p.key).toLowerCase().includes(w)))
  if (loose.length) srcList.append(srcGroup('loose', t('sources.loose'), loose.map(srcLooseRow)))
  if (hits.length > 300) srcList.append(el('div', 'histEmpty', t('sources.tooMany', { n: hits.length - 300 })))
  if (!hits.length && !loose.length) {
    const empty = el('div', 'histEmpty', t(srcEntries.length ? 'sources.noMatch' : 'sources.empty'))
    if (!srcEntries.length) {
      const find = el('button', 'btn', t('sources.find'))
      find.onclick = () => srcShow('find')
      empty.append(find)
    }
    srcList.append(empty)
  }
  srcList.scrollTop = top
  if (focus != null) srcList.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true })
}

const srcSearch = document.querySelector('#modSearch').cloneNode(true)
srcSearch.id = 'srcSearch'
const srcQuery = srcSearch.querySelector('input'), srcClear = srcSearch.querySelector('button')
srcSearch.querySelector('.qFilter')?.remove()
for (const node of srcSearch.querySelectorAll('[id^="modQ"]')) node.id = node.id.replace('mod', 'src')
srcSearch.querySelector('label').htmlFor = 'srcQ'
srcSearch.querySelector('label').dataset.i18n = 'sources.filter'; srcQuery.dataset.i18nPh = 'sources.filter'
srcSearch.querySelector('label').textContent = srcQuery.placeholder = t('sources.filter')
srcQuery.name = 'source-filter'; srcQuery.value = ''; srcQuery.disabled = false; srcClear.hidden = true
srcQuery.oninput = () => paintSources()
srcSearch.onsubmit = e => e.preventDefault()
srcClear.onclick = () => { srcQuery.value = ''; paintSources(); srcQuery.focus() }
srcListPane.append(srcSearch, srcList)

for (const [view, key] of [['list', 'sources.inProject'], ['find', 'sources.find']]) {
  const tab = el('button', 'citeTab', t(key))
  tab.type = 'button'; tab.dataset.view = view; tab.dataset.i18n = key; tab.setAttribute('role', 'tab')
  tab.onclick = () => srcShow(view, true)
  srcTabs.append(tab)
}
srcTabs.setAttribute('role', 'tablist')
srcTabs.onkeydown = e => { if (/^Arrow(Left|Right)$/.test(e.key)) { srcShow(srcView === 'list' ? 'find' : 'list'); srcTabs.querySelector('.on').focus() } }
srcListPane.setAttribute('role', 'tabpanel'); srcFindPane.setAttribute('role', 'tabpanel')
srcSide.append(srcTabs, srcListPane, srcFindPane)

function srcShow(view, focus) {
  srcView = view
  for (const tab of srcTabs.children) { tab.classList.toggle('on', tab.dataset.view === view); tab.setAttribute('aria-selected', String(tab.dataset.view === view)); tab.tabIndex = tab.dataset.view === view ? 0 : -1 }
  srcListPane.hidden = view !== 'list'; srcFindPane.hidden = view !== 'find'
  if (view === 'list') return queueSources(0)
  const target = citeTargetSelect(srcFindState)
  const showTarget = () => { target.controls.hidden = !srcMayAdd() || target.controls.querySelectorAll('option').length < 2 } // one file: no choice to make
  const find = mountPaperFind(srcFindPane, {
    state: srcFindState, controls: target.controls, canAdd: srcMayAdd, cite: srcMayCite() ? e => srcCite(e.key, e.path) : null,
    entries: async () => { const list = await srcProjectEntries(); target.paintFiles(); showTarget(); return list },
    getPdf: (paper, entry) => fetchSourcePdf(paper.id, srcFacts(entry)), hasPdf: entry => !srcMayAttach() || !!matchSourcePdfs([entry], srcPdfs || []).map.size,
    add: async paper => { await citeAdd(paper.id, srcFindState.bibPath); queueSources(0) }, // its card then offers to cite it and to get the PDF
  })
  showTarget()
  if (focus && !mobileLayout.matches) find.focus()
}
