// Sources panel: the entries of the project's .bib files, and the paper search. The .bib files stay the only list.
const srcSide = $('srcSide'), srcTabs = el('div', 'citeTabs'), srcListPane = el('div', 'srcPane'), srcFindPane = el('div', 'srcPane sbBody srcFind')
const srcList = el('div', 'sbBody srcList')
const srcFindState = {}
const srcTexts = new Map() // path -> { version, text }
let srcView = '', srcEntries = null, srcCited = {}, srcCitedAt = 0, srcTimer = 0, srcSeq = 0, srcSig = ''

const srcMayAdd = () => !!docId && !docResReadonly && !window.changeSession && !window.suggestionDraft // a proposal does not touch the live .bib, as in the cite picker

async function srcProjectEntries() { // of every .bib file as it is now; an open one counts with its unsaved text
  if (!docId || !docProject) return []
  await loadProjectFiles()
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
  if (/\.typ$/i.test(tabName(activeFile)) && docId && !tplName) srcLastText = activeFile
  if (project !== srcProject) {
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
  queueSources(shown ? 0 : 400)
}
function queueSources(wait = 400) { clearTimeout(srcTimer); srcTimer = setTimeout(loadSources, wait) }

async function loadSources() {
  if (!srcOn || !srcProject || !docId) return
  const project = srcProject, seq = ++srcSeq
  try {
    if (Date.now() - srcCitedAt > 10000) {
      srcCitedAt = Date.now()
      api('GET', `/api/projects/${project}/bib-usage`).then(r => { if (project === srcProject) { srcCited = r.usage || {}; paintSources() } }, () => {})
    }
    const entries = await srcProjectEntries()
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
  const row = el('div', 'srcRow'), cited = srcCited[entry.key] || 0, more = icoBtn('srcMore', ICO_MORE)
  row.dataset.key = entry.key
  row.append(el('div', 'srcTitle', srcPlain(entry.title) || '@' + entry.key))
  row.append(el('div', 'srcMeta', [srcPeople(entry), (/\d{4}/.exec(entry.year) || [''])[0]].filter(Boolean).join(' · ')))
  const facts = el('div', 'srcFacts')
  facts.append(el('span', cited ? '' : 'srcNew', cited ? t(cited === 1 ? 'sources.citedOne' : 'sources.cited', { n: cited }) : t('sources.notCited')))
  row.append(facts, more)
  row.title = '@' + entry.key
  more.title = t('sources.actions'); more.setAttribute('aria-label', more.title)
  const items = () => srcRowItems(entry)
  more.onclick = e => { e.stopPropagation(); window.showMenuAt(more, items(), 'left') }
  row.oncontextmenu = e => { e.preventDefault(); window.showMenuAt(more, items(), 'left') }
  kb(row, () => openSourceEntry(entry))
  return row
}
function srcRowItems(entry) {
  return [
    { label: t('sources.cite'), icon: ICO_PLUS, disabled: !srcMayCite(), run: () => srcCite(entry.key, entry.path).catch(e => toast(e.message)) },
    { label: t('sources.showEntry'), icon: ICO_EDIT, run: () => openSourceEntry(entry) },
  ]
}

function paintSources() {
  if (!srcEntries) return
  const q = srcQuery.value.trim().toLowerCase(), words = q.split(/\s+/).filter(Boolean)
  srcClear.hidden = !srcQuery.value
  const sig = JSON.stringify([q, srcEntries, srcCited, langCur])
  if (sig === srcSig) return
  srcSig = sig
  const label = e => (srcPeople(e) || e.title || e.key).toLowerCase()
  const hits = srcEntries.filter(e => { const text = srcWords(e); return words.every(w => text.includes(w)) })
    .sort((a, b) => label(a).localeCompare(label(b)) || a.year.localeCompare(b.year))
  const top = srcList.scrollTop, focus = srcList.contains(document.activeElement) ? document.activeElement.closest('.srcRow')?.dataset.key : null
  srcList.replaceChildren(...hits.slice(0, 300).map(srcRow))
  if (hits.length > 300) srcList.append(el('div', 'histEmpty', t('sources.tooMany', { n: hits.length - 300 })))
  if (!hits.length) {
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
srcQuery.oninput = paintSources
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
srcSide.append(srcTabs, srcListPane, srcFindPane)

function srcShow(view, focus) {
  srcView = view
  for (const tab of srcTabs.children) { tab.classList.toggle('on', tab.dataset.view === view); tab.setAttribute('aria-selected', String(tab.dataset.view === view)) }
  srcListPane.hidden = view !== 'list'; srcFindPane.hidden = view !== 'find'
  if (view === 'list') return queueSources(0)
  const target = citeTargetSelect(srcFindState)
  const showTarget = () => { target.controls.hidden = !srcMayAdd() || target.controls.querySelectorAll('option').length < 2 } // one file: no choice to make
  const find = mountPaperFind(srcFindPane, {
    state: srcFindState, controls: target.controls, canAdd: srcMayAdd, cite: srcMayCite() ? e => srcCite(e.key, e.path) : null,
    entries: async () => { const list = await srcProjectEntries(); target.paintFiles(); showTarget(); return list },
    add: async (paper, cite) => {
      const res = await citeAdd(paper.id, srcFindState.bibPath)
      queueSources(0)
      if (cite) await srcCite(res.key, res.bib_path, res.message); else toast(res.message, null, null, 3500)
    },
  })
  showTarget()
  if (focus && !mobileLayout.matches) find.focus()
}

// --- Writing into the text from beside it ---
const srcMayCite = () => !!docId && docRole !== 'reviewer' && !openedTrashed && !window.suggestionDraft
const srcCiteText = key => /^[A-Za-z0-9_:-]+(?:\.[A-Za-z0-9_:-]+)*$/.test(key) ? '@' + key : `#cite(label(${JSON.stringify(key)}))`
// At the last cursor of the last open Typst text. The .bib joins the bibliography of the document when it is not there yet.
async function srcInsert(text, bibPath) {
  if (!/\.typ$/i.test(tabName(activeFile)) && !await switchTab(srcLastText)) return false
  if (!/\.typ$/i.test(tabName(activeFile)) || !cm.state.facet(EditorView.editable)) { toast(t('projects.readonly')); return false }
  const listed = mainBibliography(bibPath)
  if (!listed && !await ask(t('zotero.addBibliography', { path: refTo(bibPath, docFolder) }), { noInput: true, ok: t('zotero.insertAnyway') })) return false
  const at = cm.state.selection.main.to, before = cm.state.sliceDoc(Math.max(0, at - 1), at), after = cm.state.sliceDoc(at, at + 1)
  const insert = (before && !/[\s([{"'“„]/.test(before) ? ' ' : '') + text + (after && !/[\s.,;:!?)\]}"'”]/.test(after) ? ' ' : '')
  cm.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.trimEnd().length }, scrollIntoView: true, userEvent: 'input' })
  return true
}
async function srcCite(key, bibPath, done = '') {
  if (!await srcInsert(srcCiteText(key), bibPath)) return
  autoCloseDrawer()
  cm.focus()
  toast(done || t('sources.citedNow', { key }), null, null, 3500)
}
