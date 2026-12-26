// Citation lookup by DOI, arXiv ID or ISBN: the .bib toolbar dialog and the third tab of the cite picker share one pane.
const CITE_LOOKUP_ICON = '<path d="M8 0v8.6M3.6 4.3h8.8"/><path class="doiMark" d="M-1.2 11v5.4h1.6q3 0 3-2.7t-3-2.7zM5.9 13.3a2.3 2.3 0 0 1 4.6 0v.8a2.3 2.3 0 0 1-4.6 0zM13 11v5.4"/>' // the plus with a small DOI below, as the Zotero plus has its Z
const citeArxiv = e => { // arXiv ID without version, from the eprint field or the DOI arXiv registers for every paper
  const own = /arxiv/i.test(e.eprinttype || e.archiveprefix || '') || !(e.eprinttype || e.archiveprefix) ? e.eprint : ''
  const id = (/^10\.48550\/arxiv\.(.+)$/i.exec(zoteroNormDoi(e.doi)) || [])[1] || String(own || '').replace(/^arxiv:/i, '')
  return id.trim().toLowerCase().replace(/v\d+$/, '').replace(/\.[a-z]{2}(?=\/)/, '') // old IDs also come with a subject class: math.GT/0309136
}
const citeIsbns = s => String(s || '').split(/[,;\s]+/).map(x => x.replace(/-/g, '').toUpperCase()).filter(x => /^(97[89]\d{10}|\d{9}[\dX])$/.test(x)).map(x => x.length === 10 ? '978' + x.slice(0, 9) : x.slice(0, 12)) // without the check digit: ISBN-10 and ISBN-13 of one book match
function citeEntriesOf(text, path) { // entries of one .bib text with what tells whether two are the same work
  return parseBib(text).filter(e => e.key && !e.invalid).map(e => {
    const v = name => bibField(e, name)?.value || ''
    return { key: e.key, path, type: e.type.toLowerCase(), title: v('title'), creators: zoteroEntryCreators(e), author: v('author') || v('editor'), year: v('year') || v('date'), doi: v('doi'),
      eprint: v('eprint'), eprinttype: v('eprinttype'), archiveprefix: v('archiveprefix'), isbn: v('isbn'), pages: v('pages') }
  })
}
function citeSameEntry(entry, found) {
  if (zoteroSameWork(entry, found)) return true
  const arxiv = citeArxiv(entry)
  if (arxiv && arxiv === citeArxiv(found)) return true
  if (!found.isbn || !['book', 'collection', 'proceedings'].includes(found.type) || !/^(mv)?(book|collection|proceedings|reference|manual)$/.test(entry.type)) return false // a chapter carries the ISBN of its book
  const wanted = citeIsbns(found.isbn)
  return citeIsbns(entry.isbn).some(x => wanted.includes(x))
}
async function citeProjectTexts() { // bibliography files as they are now: the preview's copies may be missing or old
  const files = () => lastFiles.map(f => f.path).filter(p => /\.(bib|ya?ml)$/i.test(p))
  if (window.changeSession) return new Map(files().map(p => [p, cachedText(p)])) // a proposal has its own version of the files
  filesDirty = true
  for (let i = 0; i < 3 && !await loadProjectFiles(true); i++); // false: a newer load took over and is still running
  return new Map(await Promise.all(files().map(async p => [p, (await fileRead(p)).text])))
}
const citeBibEntries = (texts, skip = '') => [...texts].filter(([p]) => p !== skip && /\.bib$/i.test(p)).flatMap(([p, text]) => citeEntriesOf(text, p))
function citeKeys(texts, skip = '') {
  return [...texts].filter(([p]) => p !== skip).flatMap(([p, text]) => {
    if (/\.bib$/i.test(p)) return parseBib(text).map(e => e.key).filter(Boolean)
    try { return Object.keys(CMV.parseYaml(text) || {}) } catch (e) { return [] }
  })
}
function citeFreeKey(base, taken) { // lecun2015, then lecun2015a, lecun2015b, …
  const used = new Set([...taken].map(k => k.toLowerCase()))
  if (!used.has(base)) return base
  for (let i = 0; i < 26; i++) { const k = base + String.fromCharCode(97 + i); if (!used.has(k)) return k }
  for (let i = 2; ; i++) if (!used.has(`${base}-${i}`)) return `${base}-${i}`
}
function citeText(found, key) { return found.biblatex.replace(/^(@\w+\{)[^,]*,/, (all, head) => head + key + ',') }
function citeAppended(text, entry) { return (text.trim() ? text + (/\n\s*\n$/.test(text) ? '' : text.endsWith('\n') ? '\n' : '\n\n') : '') + entry + '\n' }
function citeAuthors(found) {
  const names = role => found.creators.filter(c => c.role === role).map(c => c.name)
  const all = names('author').length ? names('author') : names('editor')
  return all.length > 4 ? all.slice(0, 3).join(', ') + ', …' : all.join(', ')
}
function citeLookupError(e) {
  if (navigator.onLine === false || !e.status) return t('cite.offline')
  if (e.status === 429) return t('cite.tooMany')
  const code = e.detail?.code
  return code === 'invalid' ? t('cite.invalid') : code === 'not_found' ? t('cite.notFound') : code === 'no_metadata' ? t('cite.noMetadata')
    : code === 'unsupported' ? t('cite.unsupported') : code === 'unavailable' ? t('cite.unavailable') : code === 'budget' ? t('sources.budget') : e.message
}

// ready(): refreshes what duplicate and freeKey compare with, before every lookup.
// duplicate(found): { key, path, block } or null, block = offer that entry instead of adding. add(found) and use(duplicate) may reject: the message lands in the pane.
function mountCiteLookup(pane, { state, controls, addLabel, useLabel, ready, duplicate, freeKey, add, use }) {
  pane.replaceChildren()
  const form = el('form', 'citeLookup'), inp = el('input', 'citeSearch'), go = el('button', 'btn', t('cite.lookUp')), out = el('div', 'citeResult')
  inp.type = 'text'; inp.value = state.lookup || ''; inp.placeholder = t('cite.placeholder'); inp.maxLength = 500
  inp.autocomplete = 'off'; inp.autocapitalize = 'off'; inp.spellcheck = false; inp.enterKeyHint = 'search'; inp.setAttribute('aria-label', t('cite.placeholder'))
  go.type = 'submit'
  out.setAttribute('role', 'status')
  form.append(inp, go)
  if (controls) pane.append(controls)
  pane.append(form, out)
  let seq = 0
  const hint = () => {
    const box = el('div', 'citeHint')
    box.append(el('p', null, t('cite.hint')), el('p', 'citeFine', t('cite.privacy')))
    out.replaceChildren(box)
  }
  const fail = (msg, retry) => {
    const box = el('div', 'citeNote')
    box.append(el('span', 'zoteroErr', msg))
    if (retry) { const again = el('button', 'btn', t('common.retry')); again.type = 'button'; again.onclick = retry; box.append(again) }
    return box
  }
  const run = async () => {
    const q = inp.value.trim(), my = ++seq
    if (!q) { hint(); inp.focus(); return }
    go.disabled = true
    out.replaceChildren(el('div', 'citeEmpty', t('cite.lookingUp')))
    try {
      const [found] = await Promise.all([api('GET', '/api/cite/lookup?q=' + encodeURIComponent(q.slice(0, 500))), ready()])
      if (my === seq && pane.contains(out)) show(found)
    } catch (e) {
      if (my === seq) out.replaceChildren(fail(citeLookupError(e), !e.status || e.status >= 429 ? run : null))
    } finally { if (my === seq) go.disabled = false }
  }
  const show = found => {
    const card = el('div', 'citeFound'), top = el('div', 'citeHitTop'), dup = duplicate(found), key = dup?.block ? dup.key : freeKey(found)
    top.append(el('span', 'citeKey', '@' + key), el('span', 'citeFile', found.type))
    card.append(top, el('div', 'citeFoundTitle', found.title))
    const authors = citeAuthors(found), where = [found.container, found.year].filter(Boolean).join(' · ')
    if (authors) card.append(el('div', 'citeFoundMeta', authors))
    if (where) card.append(el('div', 'citeFoundMeta', where))
    if (found.doi || found.isbn) card.append(el('div', 'citeFoundMeta', `${t(found.doi ? 'editor.field_doi' : 'editor.field_isbn')}: ${found.doi || found.isbn}`))
    const source = el('details', 'citeSource'), pre = el('pre', null, citeText(found, key))
    pre.tabIndex = 0
    source.append(el('summary', null, t('cite.showSource')), pre)
    card.append(source)
    out.replaceChildren(card)
    if (found.published_doi) {
      const note = el('div', 'citeNote'), other = el('button', 'btn', t('cite.usePublished'))
      note.append(el('span', null, t('cite.published'))); other.type = 'button'
      other.onclick = () => { inp.value = state.lookup = found.published_doi; run(); inp.focus() }
      note.append(other); out.append(note)
    }
    if (dup) { const note = el('div', 'citeNote'); note.append(el('span', null, t('cite.duplicate', { key: dup.key, path: dup.path }))); out.append(note) }
    const row = el('div', 'row citeActions'), act = el('button', null, dup?.block ? useLabel(dup) : addLabel())
    act.type = 'button'
    act.onclick = async () => {
      if (state.picking) return
      const busy = on => { state.picking = on; state.setPicking?.(on); act.disabled = go.disabled = inp.disabled = on }
      busy(true)
      row.querySelector('.zoteroErr')?.remove()
      try { await (dup?.block ? use(dup) : add(found)) } catch (e) { row.prepend(el('span', 'zoteroErr', e.shown || citeLookupError(e))) } finally { busy(false) }
    }
    row.append(act); out.append(row)
    act.focus()
  }
  form.onsubmit = e => { e.preventDefault(); run() }
  inp.oninput = () => { state.lookup = inp.value; if (seq) { ++seq; go.disabled = false } hint() } // the old result belongs to another identifier
  inp.onpaste = () => setTimeout(() => { if (pane.contains(inp) && inp.value.trim()) run() }, 0) // pasting is the whole question
  hint()
  setTimeout(() => inp.focus(), 20)
}
const citeStop = msg => Object.assign(new Error(msg), { shown: msg })

function openCiteLookup() { // the open .bib tab or global .bib module: the entry is a normal edit, so undo, live editing and proposals work as always
  if (!/\.bib$/i.test(tplName || tabName(activeFile)) || !cm.state.facet(EditorView.editable)) return
  const path = tplName || activeFile, snap = { doc: docId, project: docProject, resource: tplName, file: activeFile, epoch: openN, session: window.changeSession }
  const current = () => docId === snap.doc && docProject === snap.project && tplName === snap.resource && activeFile === snap.file && openN === snap.epoch &&
    window.changeSession === snap.session && cm.state.facet(EditorView.editable)
  let texts = new Map()
  const keys = () => [...parseBib(getT()).map(e => e.key).filter(Boolean), ...citeKeys(texts, path)]
  const duplicate = found => {
    const own = citeEntriesOf(getT(), path).find(e => citeSameEntry(e, found))
    if (own) return { ...own, block: true }
    return citeBibEntries(texts, path).find(e => citeSameEntry(e, found)) || null // in another file: worth knowing, but this file may need its own entry
  }
  const body = el('div', 'mBody citePicker'), pane = el('div', 'citePane citeLookupPane')
  body.append(pane)
  const dlg = openZoteroModal(t('cite.title'), body, { wide: true })
  const reveal = key => { dlg.close(); bibQuery = ''; window.refreshBibAfterSync?.(key) }
  mountCiteLookup(pane, {
    state: {}, duplicate,
    ready: async () => { if (!tplName) texts = await citeProjectTexts() },
    freeKey: found => citeFreeKey(found.key, keys()),
    addLabel: () => t('cite.addTo', { path: path.split('/').pop() }), useLabel: () => t('cite.showEntry'),
    use: dup => { if (current()) reveal(dup.key); else dlg.close() },
    add: found => {
      if (!current()) { dlg.close(); return }
      const before = getT(), now = duplicate(found)
      if (now?.block) { reveal(now.key); toast(t('zotero.bibEntryExists', { key: now.key, path })); return } // a co-author was faster
      if (parseBib(before).some(e => e.invalid)) throw citeStop(t('editor.bibInvalid'))
      const key = citeFreeKey(found.key, keys()), after = citeAppended(before, citeText(found, key))
      if (new TextEncoder().encode(after).length > (tplName ? TEXT_MAX : roomMax(path))) throw citeStop(t('docs.maxKb'))
      replaceBib(before.length, before.length, after.slice(before.length))
      reveal(key)
      toast(t('zotero.citedAdded', { key, path }))
    },
  })
}
window.openCiteLookup = openCiteLookup

function citeTargetSelect(state) { // which .bib file takes a new entry
  const controls = el('div', 'citeControls single'), bibSel = el('select')
  bibSel.setAttribute('aria-label', t('zotero.targetBib'))
  let picked = false
  const paintFiles = () => {
    if (!picked && !lastFiles.some(f => f.path === state.bibPath)) state.bibPath = defaultCiteBibPath()
    bibSel.replaceChildren(...[...new Set([...lastFiles.map(f => f.path).filter(zoteroCiteTarget), state.bibPath])].map(path => { const o = el('option', null, path); o.value = path; return o }))
    bibSel.value = state.bibPath
  }
  paintFiles()
  bibSel.onchange = () => { picked = true; state.bibPath = bibSel.value }
  controls.append(bibSel)
  return { controls, paintFiles }
}
// The server appends it under the project lock and as a live edit when a co-author has the file open; it checks duplicates and keys once more.
async function citeAdd(id, bibPath) {
  const res = await api('POST', `/api/projects/${docProject}/cite`, { q: id, bib_path: bibPath })
  if (res.added) { filesDirty = true; await loadProjectFiles(true); sidebarFresh().catch(() => {}) }
  return { ...res, message: t(res.added ? 'zotero.citedAdded' : 'zotero.citedExisting', { key: res.key, path: res.bib_path }) }
}

function mountCitePickerLookup(pane, { state, isCurrent, isDismissed, close, insertKey }) {
  const { controls, paintFiles } = citeTargetSelect(state)
  let texts = new Map()
  mountCiteLookup(pane, {
    state, controls,
    ready: async () => { texts = await citeProjectTexts(); paintFiles() },
    duplicate: found => { const e = citeBibEntries(texts).find(x => citeSameEntry(x, found)); return e ? { ...e, block: true } : null },
    freeKey: found => citeFreeKey(found.key, citeKeys(texts)),
    addLabel: () => t('cite.addAndCite'), useLabel: dup => t('cite.citeKey', { key: dup.key }),
    use: dup => { close(); insertKey(dup.key, dup.path) },
    add: async found => {
      if (!isCurrent()) { close(); return }
      const res = await citeAdd(found.id, state.bibPath)
      if (isDismissed()) return // closed while it was saved: the entry stays, the text is left alone
      close()
      insertKey(res.key, res.bib_path, res.message)
    },
  })
}
