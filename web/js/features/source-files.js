// PDFs of the project's sources: which entry one belongs to, adding, fetching, removing and dropping them.
const srcSide = $('srcSide') // the panel, filled by sources.js
const srcFile = el('div', 'sourceFile')
srcFile.id = 'sourceFile'; srcFile.hidden = true
$('editWrap').append(srcFile)
let srcNames = {}, srcTitles = {} // key -> title: the one its members gave a source of a Zotero file, and the ones in the .bib files
let srcPdfs = null, srcPdfProject = '', srcPdfMax = 50 * 1048576, srcPdfSeq = 0, srcPdfRev = 0, srcPdfSig = '' // rev counts every change
const srcBusy = new Set() // keys whose PDF is on its way
const srcUrl = (id = '', tail = '') => `/api/projects/${docProject}/source-pdfs${id ? '/' + id : ''}${tail}`
function isSourceTab(k) { return !!k && k.startsWith('@source/') }
const srcPdf = k => (srcPdfs || []).find(p => p.id === String(k).replace('@source/', ''))
const srcTabName = k => { const { key, title } = srcPdf(k) || {}; return srcNames[key] || srcTitles[key] || title || (key ? '@' + key : t('sources.paper')) }

const srcMarkOrder = (a, b) => a.spots[0].page - b.spots[0].page || a.spots[0].start - b.spots[0].start // as one reads
async function loadSourcePdfs() {
  if (!docProject || !srcProject) return
  const project = docProject, seq = ++srcPdfSeq
  const r = await api('GET', srcUrl())
  if (project !== docProject || seq !== srcPdfSeq) return
  srcPdfProject = project; srcPdfMax = r.max_bytes
  for (const p of r.sources) p.marks.sort(srcMarkOrder)
  const sig = project + JSON.stringify([r.sources, r.names])
  if (sig === srcPdfSig && srcPdfs) return
  srcPdfSig = sig; srcPdfs = r.sources; srcNames = r.names || {}; srcPdfRev++
  paintSourceMarks()
  tabSig = ''; paintTabs(false)
}
function forgetSourcePdfs() { closeSourceDoc(); srcPdfs = null; srcNames = {}; srcTitles = {}; srcPdfProject = ''; ++srcPdfSeq; srcBusy.clear() }
// By citation key; a PDF whose key is gone from the .bib files follows its DOI to the renamed entry.
function matchSourcePdfs(entries, pdfs) {
  const keys = new Set(entries.map(e => e.key)), used = new Set(), map = new Map()
  for (const p of pdfs) {
    const same = p.key ? entries.filter(e => e.key === p.key) : [] // several .bib files may use one key for different works
    const e = same.length < 2 ? same[0] : same.find(e => p.doi && zoteroNormDoi(e.doi) === zoteroNormDoi(p.doi)) || same.find(e => p.title && zoteroNorm(srcPlain(e.title)) === zoteroNorm(p.title)) || same[0]
    if (e) { map.set(e, p); used.add(p) }
  }
  for (const p of pdfs) {
    if (used.has(p) || keys.has(p.key) || !p.doi) continue
    const e = entries.find(e => !map.has(e) && e.doi && zoteroNormDoi(e.doi) === zoteroNormDoi(p.doi))
    if (e) { map.set(e, p); used.add(p) }
  }
  return { map, rest: pdfs.filter(p => !used.has(p)) }
}
const srcEntryOf = (entries, id) => [...matchSourcePdfs(entries, srcPdfs || []).map].find(([, p]) => p.id === id)?.[0] || null
const srcFacts = e => ({ key: e.key, doi: zoteroNormDoi(e.doi) || (citeArxiv(e) ? '10.48550/arXiv.' + citeArxiv(e) : ''), title: srcPlain(e.title).slice(0, 500) })

function srcPdfError(e) {
  const code = e.detail?.code
  return code === 'no_pdf' ? t('sources.noFreePdf') : code === 'not_pdf' ? t('sources.notPdf') : code === 'pdf_failed' ? t('sources.pdfSlow')
    : code === 'too_large' ? t('sources.pdfTooLarge', { mb: Math.round(srcPdfMax / 1048576) }) : code === 'key_taken' ? t('sources.keyTaken', { key: e.detail.key }) : e.status === 413 ? t('sources.noSpace') : citeLookupError(e)
}
const srcKeyTaken = key => !!key && !!srcPdfs?.some(p => p.key === key) // asked for an entry without a PDF: another .bib file uses the key too
async function srcWithBusy(key, work, failed = e => toast(srcPdfError(e))) {
  if (srcBusy.has(key)) return null
  srcBusy.add(key); paintSources(true)
  try { const saved = await work(); await loadSourcePdfs(); return saved } catch (e) { failed(e); return null } finally { srcBusy.delete(key); paintSources(true) }
}
async function uploadSourcePdf(file, facts, entry = null) { // facts.source_id: the PDF to replace, which may still have an older key
  const old = facts.source_id || entry && [...matchSourcePdfs(await srcProjectEntries(), srcPdfs || []).map].find(([e]) => e.key === entry.key && e.path === entry.path)?.[1].id
  if (file.size > srcPdfMax) return toast(t('sources.pdfTooLarge', { mb: Math.round(srcPdfMax / 1048576) }))
  if (!old && srcKeyTaken(facts.key)) return toast(t('sources.keyTaken', { key: facts.key }))
  if (!facts.source_id && old && !await ask(t('sources.replaceAsk', { key: facts.key }), { noInput: true, ok: t('sources.replace') })) return
  const saved = await srcWithBusy(facts.key, async () => {
    const r = await fetch(srcUrl() + '?' + new URLSearchParams({ ...facts, source_id: old || '' }), { method: 'PUT', body: file, headers: { 'Content-Type': 'application/pdf' } })
    const j = await r.json().catch(() => null)
    if (!r.ok) throw Object.assign(new Error(j?.detail?.message || j?.detail || r.statusText), { status: r.status, detail: j?.detail })
    return j
  })
  if (saved) await openSourceTab(saved.id)
  return saved?.id
}
async function fetchSourcePdf(q, facts) {
  toast(t('sources.fetching'), null, null, 2500)
  const saved = await srcWithBusy(facts.key, () => api('POST', srcUrl('fetch'), { q, ...facts }))
  if (saved) await openSourceTab(saved.id)
  return saved
}
async function addFoundSource(paper, bibPath) { // the entry, and its free PDF when there is one. The list shows it from the first moment
  srcComing.set(paper.id, paper); srcQuery.value = ''; paintSources(true)
  srcList.scrollTop = 0
  try {
    const project = docProject, res = await citeAdd(paper.id, bibPath)
    if (project !== docProject) return
    srcRecent = [res.key, ...srcRecent.filter(k => k !== res.key)]
    if (!res.added) toast(res.message, null, null, 3500)
    fetchFoundPdf(paper, res.key).catch(e => toast(e.message))
    clearTimeout(srcTimer)
    await loadSources()
  } finally { srcComing.delete(paper.id); paintSources(true) }
}
async function fetchFoundPdf(paper, key) {
  if (!srcMayAttach()) return
  if (srcPdfProject !== docProject) await loadSourcePdfs()
  if (srcKeyTaken(key)) return
  const facts = { key, doi: zoteroNormDoi(paper.doi), title: paper.title.slice(0, 500) }
  const none = e => toast(e.detail?.code === 'no_pdf' ? t('sources.addedNoPdf') : srcPdfError(e), null, null, 3500)
  await srcWithBusy(key, () => api('POST', srcUrl('fetch'), { q: paper.id, ...facts }), none)
}
// Removing needs no question: a source goes to the trash, and Ctrl+Z or the button in the message brings it back at once.
const srcGone = [] // the last removals: { project, back: brings it back, note: the message with the button }
async function srcUndoable(project, text, work, restore) { // counts from the first moment: Ctrl+Z may be faster than the server. False: already taken back
  const gone = { project, back: () => work.then(restore, () => {}) }
  srcGone.push(gone)
  try { await work } catch (e) { if (srcGone.includes(gone)) srcGone.splice(srcGone.indexOf(gone), 1); throw e }
  if (!srcGone.includes(gone)) return false
  gone.note = toast({ duration: 8000, ...text, action: { label: t('sources.undo'), onClick: () => undoSourceRemoval(gone) } })
  return true
}
async function removeSource(entry, pdf) { // the entry and its PDF with all notes, or only one of them
  const project = docProject, cited = entry && srcCited[entry.key], name = entry ? srcNameOf(entry) : srcTabName(pdf.id), stays = !entry && !!srcEntryOf(srcEntries || [], pdf.id)
  if (srcOn) srcList.focus({ preventScroll: true }) // the row goes; Ctrl+Z belongs to the list now
  try {
    const text = { title: t(entry ? 'sources.removed' : 'sources.pdfRemoved'), description: cited ? t('sources.stillCited', { key: entry.key }) : stays ? t('sources.pdfOnly', { name }) : name }
    const work = api('POST', `/api/projects/${project}/source-pdfs/remove`, { path: entry?.path || '', key: entry?.key || '', source_id: pdf?.id || '', name: name.slice(0, 500) })
    if (!await srcUndoable(project, text, work, ({ trash_id: id }) => api('POST', `/api/trash/${id}/restore`))) return
    if (entry) srcEntries = srcEntries?.filter(e => e.key !== entry.key || e.path !== entry.path) || null
    if (pdf && srcPdfs) { srcPdfs = srcPdfs.filter(p => p.id !== pdf.id); srcPdfSig = ''; srcPdfRev++ } // an undo brings back the very list from before
    paintSources(true)
    if (pdf) await closeTab('@source/' + pdf.id) // closing the last tab leaves the project
  } catch (e) { toast(srcPdfError(e)) }
  await srcAfterTrash(project)
}
async function srcAfterTrash(project) {
  sidebarFresh().catch(() => {})
  if (docProject !== project) return
  paintSources(true)
  filesDirty = true
  try { await loadSourcePdfs() } catch (e) { toast(e.message) }
  queueSources(0)
}
async function undoSourceRemoval(gone) {
  const at = srcGone.indexOf(gone)
  if (at < 0) return
  srcGone.splice(at, 1)
  gone.note?.close()
  try { await gone.back() } catch (e) { toast(srcPdfError(e)) }
  await srcAfterTrash(gone.project)
}
addEventListener('keydown', e => { // before the editor's own undo, but never in a text field
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z' || srcGone.at(-1)?.project !== docProject) return
  if (!srcOn && !srcFile.contains(e.target) || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.target.isContentEditable || e.target.closest?.('.zoteroOverlay')) return
  e.preventDefault(); e.stopImmediatePropagation()
  undoSourceRemoval(srcGone.at(-1))
}, true)
function pickSourcePdf(facts = null, picked = () => {}) { // null: ask which source each file belongs to
  const inp = el('input')
  inp.type = 'file'; inp.accept = 'application/pdf,.pdf'; inp.multiple = !facts
  inp.onchange = async () => { picked(); if (facts) { if (inp.files[0]) uploadSourcePdf(inp.files[0], facts) } else for (const file of inp.files) await placeSourcePdf(file) }
  inp.click()
}
async function openSourceTab(id, jump = null) {
  if (srcPdfProject !== docProject || !srcPdf(id)) await loadSourcePdfs()
  if (!srcPdf(id)) return false
  if (jump) srcJump = { id, ...jump }
  autoCloseDrawer()
  if (document.body.classList.contains('read')) setView(mobileLayout.matches ? 'editor' : 'split')
  const key = '@source/' + id, same = activeFile === key
  if (!await switchTab(key)) return false
  if (same) paintSourceFile(key)
  srcDoc?.panes.focus({ preventScroll: true })
  return true
}

// --- Which source is this PDF? ---
function srcIdOfText(text) { // the first DOI or arXiv number printed on the first pages
  const flat = text.replace(/\s+/g, ' '), arxiv = /arXiv:\s?(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})/i.exec(flat)
  if (arxiv) return '10.48550/arXiv.' + arxiv[1]
  const doi = /\b10\.\d{4,9}\/[^\s"<>{}|\\^`]+/.exec(flat)
  return doi ? doi[0].replace(/[.,;:'\])]+$/, m => m[0] === ')' && doi[0].includes('(') ? ')' : '') : ''
}
function srcGuess(entries, doi, text) {
  const wanted = zoteroNormDoi(doi), arxiv = citeArxiv({ doi })
  const page = zoteroNorm(text.slice(0, 6000))
  return entries.find(e => wanted && zoteroNormDoi(e.doi) === wanted || arxiv && citeArxiv(e) === arxiv) ||
    entries.filter(e => zoteroNorm(srcPlain(e.title)).length > 14 && page.includes(zoteroNorm(srcPlain(e.title)))).sort((a, b) => b.title.length - a.title.length)[0] || null
}
const srcPdfOptions = { isEvalSupported: false, enableXfa: false } // strangers' files: pdf.js 3.11 would run code hidden in a font otherwise (CVE-2024-4367)
async function readPdfStart(file) {
  const task = pdfjsLib.getDocument({ ...srcPdfOptions, data: new Uint8Array(await file.arrayBuffer()) })
  try {
    const pdf = await task.promise, info = (await pdf.getMetadata().catch(() => null))?.info || {}
    let text = ''
    for (let n = 1; n <= Math.min(2, pdf.numPages); n++) text += (await (await pdf.getPage(n)).getTextContent()).items.map(i => (i.str || '') + (i.hasEOL ? '\n' : '')).join('') + '\n'
    const meta = Object.values(info).filter(v => typeof v === 'string').join('\n')
    return { text, doi: srcIdOfText(meta) || srcIdOfText(text), title: String(info.Title || '').trim() }
  } finally { task.destroy() }
}
async function placeSourcePdf(file) { // on no source in particular: asks for the one it belongs to, with the likely one chosen
  const [seen, entries] = await Promise.all([readPdfStart(file).catch(() => ({ text: '', doi: '', title: '' })), srcProjectEntries()])
  if (srcPdfProject !== docProject) await loadSourcePdfs()
  const guess = srcGuess(entries, seen.doi, seen.text), title = (seen.title || file.name.replace(/\.pdf$/i, '')).slice(0, 500)
  const entry = entries.length ? await new Promise(done => {
    const { dialog } = chooseSource(entries, done, { title, guess })
    dialog.addEventListener('close', () => done(null)) // comes after a choice
  }) : 'new'
  if (!entry) return
  if (entry !== 'new') return uploadSourcePdf(file, srcFacts(entry), entry)
  const facts = { key: '', doi: seen.doi, title }
  if (!guess && seen.doi && srcMayAdd()) try {
    const res = await citeAdd(seen.doi, defaultCiteBibPath())
    if (!srcKeyTaken(res.key)) facts.key = res.key
    queueSources(0)
  } catch { /* nobody knows this DOI: it stays without an entry */ }
  if (await uploadSourcePdf(file, facts) && !facts.key) toast(t('sources.pdfLoose', { name: title }), null, null, 4000)
}
async function dropSourcePdfs(files, entry = null) {
  const pdfs = files.filter(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf')
  if (!pdfs.length) return toast(t('sources.notPdf'))
  if (entry && pdfs.length === 1) return uploadSourcePdf(pdfs[0], srcFacts(entry), entry)
  for (const file of pdfs) await placeSourcePdf(file)
}
function chooseSource(entries, run, fresh = null) { // fresh: { title, guess } of a new PDF, which may also be a new source: run('new')
  const sorted = fresh?.guess ? [fresh.guess, ...entries.filter(e => e !== fresh.guess)] : entries
  const items = sorted.map(e => ({ label: srcNameOf(e), group: t('sources.inProject'), detail: '@' + e.key, icon: navIcons.citations, chosen: e === fresh?.guess, run: () => run(e) }))
  const own = fresh && { label: t('sources.newSource'), detail: fresh.title, icon: ICO_PLUS, run: () => run('new') }
  return navPick(t('sources.choose'), q => { const found = navMatches(items, q.toLowerCase(), true); return !own ? found : q ? [...found, own] : [own, ...found] })
}
{
  const carries = e => e.dataTransfer?.types?.includes('Files')
  const over = e => {
    if (!carries(e)) return
    e.preventDefault(); e.stopPropagation()
    const ok = srcMayAttach(), row = ok && e.target.closest?.('.srcRow[data-key]')
    e.dataTransfer.dropEffect = ok ? 'copy' : 'none'
    for (const r of srcSide.querySelectorAll('.srcRow.drop')) r.classList.toggle('drop', r === row)
    if (row) row.classList.add('drop')
    srcSide.classList.toggle('dropping', ok && !row)
  }
  const clear = () => { srcSide.classList.remove('dropping'); for (const r of srcSide.querySelectorAll('.srcRow.drop')) r.classList.remove('drop') }
  srcSide.addEventListener('dragenter', over, true)
  srcSide.addEventListener('dragover', over, true)
  srcSide.addEventListener('dragleave', e => { if (!srcSide.contains(e.relatedTarget)) clear() })
  srcSide.addEventListener('drop', async e => {
    if (!carries(e)) return
    e.preventDefault(); e.stopPropagation()
    const row = e.target.closest?.('.srcRow[data-key]'), entry = row && srcEntries?.find(x => x.key === row.dataset.key), files = [...e.dataTransfer.files]
    clear()
    if (!srcMayAttach()) return toast(t('projects.readonly'))
    await dropSourcePdfs(files, entry)
  }, true)
}
