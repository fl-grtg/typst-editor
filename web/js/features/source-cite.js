// Sources and the text: citations and quotes written into the last open Typst text, and the way back from a citation to its page.
const srcMayAdd = () => !!docId && !docResReadonly && !window.changeSession && !window.suggestionDraft // a proposal does not touch the live .bib, as in the cite picker
const srcMayAttach = () => !!docId && !!srcProject && !docResReadonly
const srcMayCite = () => !!docId && docRole !== 'reviewer' && !openedTrashed && !window.suggestionDraft
const srcPlainKey = key => /^[A-Za-z0-9_:-]+(?:\.[A-Za-z0-9_:-]+)*$/.test(key)
const srcCiteText = (key, page = '') => srcPlainKey(key) ? '@' + key + (page && `[${page}]`) : `#cite(label(${JSON.stringify(key)})${page && `, supplement: [${page}]`})`

const SRC_PAGE_WORDS = { de: ['S.', 'S.'], pl: ['s.', 's.'], fr: ['p.', 'p.'] } // one page, several
function srcPageText(labels, lang) {
  const [one, many] = SRC_PAGE_WORDS[lang] || ['p.', 'pp.']
  const [a, b] = [labels[0], labels.at(-1)].map(typstCellText)
  return a === b ? `${one} ${a}` : `${many} ${a}–${b}`
}
const srcTextLang = text => /#set\s+text\s*\([^)]*\blang:\s*"([a-z]{2,3})"/.exec(text)?.[1] || /\blang:\s*"([a-z]{2,3})"/.exec(text)?.[1] || ''
function srcQuoteText(quote, key, labels, lang) { // short: "…" @key[p. 4]; long (over 40 words): a block quote
  const long = quote.split(/\s+/).length > 40
  const text = typstCellText(quote.replace(/‘‘|’’|''|["“”„‟«»]/g, '\u0001').replace(/'/g, '’')).replaceAll('\u0001', long ? '"' : "'") // Typst sets them for the language; single ones inside a quote in the text
  const cite = srcCiteText(key, srcPageText(labels, lang))
  return long ? `#quote(block: true, attribution: [${cite}])[${text}]` : `"${text}" ${cite}`
}

const SRC_CITE = /@([\w:.-]*[\w])(?:\[((?:[^[\]\\]|\\.|\[[^[\]]*\])*)\])?|#?cite\(\s*(?:<([^<>\s]+)>|label\("((?:[^"\\]|\\.)*)"\))\s*(?:,[^()]*?supplement:\s*(?:\[((?:[^[\]\\]|\\.)*)\]|"([^"]*)"))?[^()]*\)/g
const SRC_BLOCK = /#quote\(block: true, attribution: \[.*?\]\)\[.*\]/g // as srcQuoteText writes it
function srcOutside(all, at) { // never into a citation or a quoted block, for example where a page number was just corrected
  for (const pattern of [SRC_CITE, SRC_BLOCK]) for (const m of all.matchAll(pattern)) if (m.index < at && at < m.index + m[0].length) at = m.index + m[0].length
  return at
}
const srcTouched = new Set() // texts where a cursor was set
for (const type of ['pointerdown', 'keydown']) $('cm').addEventListener(type, () => srcTouched.add(docId + '|' + activeFile), true)
const srcTypOpen = () => /\.typ$/i.test(tabName(activeFile)) && !!docId
// At the last cursor of the last open Typst text. The .bib joins the bibliography of the document when it is not there yet.
async function srcInsert(text, bibPath, block = false) { // the inserted range, or null
  if (!lastFiles.some(f => f.path === bibPath)) { toast(t('sources.noEntry')); return null }
  const gone = srcLastText && !srcLastText.startsWith('@') && !lastFiles.some(f => f.path === srcLastText) ? srcLastText : ''
  if (gone) srcLastText = '' // deleted, or renamed by a co-author: the document takes it, and the message says so
  if (!srcTypOpen() && !await switchTab(srcLastText)) return null
  if (!srcTypOpen() || !cm.state.facet(EditorView.editable)) { toast(t('projects.readonly')); return null }
  const listed = mainBibliography(bibPath)
  if (!listed && !await ask(t('zotero.addBibliography', { path: refTo(bibPath, docFolder) }), { noInput: true, ok: t('zotero.insertAnyway') })) return null
  const all = cm.state.doc.toString()
  let at = cm.state.selection.main.to
  if (!at && !srcTouched.has(docId + '|' + activeFile)) at = all.slice(0, /\n*#bibliography\([^\n]*\n*$/.exec(all)?.index ?? all.length).trimEnd().length // no cursor was ever set: the end of the text, not above its title
  at = srcOutside(all, at)
  const before = all.slice(0, at), after = all.slice(at)
  const insert = block ? (!before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n') + text + (after.startsWith('\n\n') || !after.trim() ? '' : after.startsWith('\n') ? '\n' : '\n\n')
    : (/[\s([{]$/.test(before) || !before ? '' : ' ') + text + (!after || /^[\s.,;:!?)\]}]/.test(after) ? '' : ' ')
  cm.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.trimEnd().length }, scrollIntoView: true, userEvent: 'input' })
  srcCitedAt = 0
  queueSources(1500) // counts the new citation once the text is saved
  const room = tabRoom(activeFile), from = at + insert.indexOf(text)
  return { doc: docId, file: activeFile, gone, at, insert, from, rel: room && room.ytext.length === cm.state.doc.length ? relPos(at, room.ytext) : null }
}
async function srcUndo(done) { // switching tabs starts a new undo history, so the message offers this one step
  if (docId !== done.doc || !await switchTab(done.file)) return
  const room = tabRoom(done.file), at = (done.rel && room ? absPos(done.rel, room.ydoc) : null) ?? done.at, to = at + done.insert.length
  if (cm.state.sliceDoc(at, to) !== done.insert || !cm.state.facet(EditorView.editable)) return toast(t('sources.undoLate'))
  cm.dispatch({ changes: { from: at, to }, selection: { anchor: at }, userEvent: 'delete' })
  cm.focus()
  return true
}
async function srcCite(key, bibPath) {
  const from = activeFile, cited = await srcInsert(srcCiteText(key), bibPath)
  if (!cited) return
  const said = cited.gone ? t('sources.textGone', { file: cited.gone }) : t('sources.citedNow', { key })
  if (isSourceTab(from) && !mobileLayout.matches) return srcKeepReading(from, cited, said)
  autoCloseDrawer()
  cm.focus()
  toast(said, null, null, 3500)
}
async function srcKeepReading(from, done, said, then = () => {}) { // back to the paper; the message leads to what was inserted
  if (isSourceTab(from)) await switchTab(from)
  toast(said, async () => { if (docId === done.doc && await switchTab(done.file)) { cm.focus(); cm.dispatch({ effects: EditorView.scrollIntoView(cm.state.selection.main.head, { y: 'center' }) }); then() } }, t('sources.goThere'), 6000)
}
async function quoteSource(d, quote, pages, noted = null) { // quote: '' for a citation without its words; noted: marks the passage as cited, returns how to take that back
  const doc = docId, from = activeFile, lang = srcTextLang(mainText())
  getSelection().removeAllRanges()
  try {
    const [entries] = await Promise.all([srcProjectEntries(true), loadSourcePdfs()]), entry = srcEntryOf(entries, d.id) // as they are now: key and file may have changed since the paper was opened
    if (docId !== doc) return
    if (!entry) return toast(t('sources.noEntry'))
    const labels = [pages[0], pages.at(-1)].map(n => d.labels[n - 1]), sure = pages.every(d.sure), text = quote ? srcQuoteText(quote, entry.key, labels, lang) : srcCiteText(entry.key, srcPageText(labels, lang))
    const done = await srcInsert(text, entry.path, text.startsWith('#quote'))
    if (!done) { if (isSourceTab(from) && activeFile !== from) await switchTab(from); return }
    const said = done.gone ? t('sources.textGone', { file: done.gone }) : sure ? quote ? t('sources.quoted') : t('sources.citedNow', { key: entry.key }) : t('sources.checkPage'), back = noted?.(), undo = () => toast(said, () => srcUndo(done).then(undone => undone && back?.()), t('sources.undo'), 8000)
    if (!sure) { // the PDF does not say its page numbers: the number waits selected
      const page = srcPageText(labels, lang), at = done.from + text.lastIndexOf(page) + page.search(/\s/) + 1
      cm.dispatch({ selection: { anchor: at, head: done.from + text.lastIndexOf(page) + page.length } })
    }
    if (mobileLayout.matches) return undo() // a phone shows one thing: the text with the new quote
    await srcKeepReading(from, done, said, undo)
  } catch (e) { toast(e.message) }
}

// --- Ctrl+click on a citation ---
function srcCiteAt(line, col) { // { key, page } of the citation under a column
  for (const m of line.matchAll(SRC_CITE)) {
    if (col < m.index || col > m.index + m[0].length) continue
    const extra = m[2] || m[5] || m[6] || '', page = /(?:^|[^\p{L}])(?:pp?|S|s|Seiten?|pages?)\.?\s*(\d+|[ivxlc]+\b)/u.exec(extra) || /(\d+|\b[ivxlc]+\b)/i.exec(extra)
    return { key: m[1] || m[3] || m[4].replace(/\\(.)/g, '$1'), page: page ? page[1] : '' }
  }
  return null
}
function openCitedSource(pos) { // true when the click belongs to a citation whose source has a PDF
  if (!srcProject || !srcTypOpen()) return false
  const line = cm.state.doc.lineAt(pos), hit = srcCiteAt(line.text, pos - line.from)
  if (!hit) return false
  const open = async () => {
    if (srcPdfProject !== docProject) await loadSourcePdfs()
    if (!srcPdfs?.length) return false
    let pdf = srcPdfs.find(p => p.key === hit.key)
    if (!pdf) { const entries = await srcProjectEntries(), entry = entries.find(e => e.key === hit.key); pdf = entry && matchSourcePdfs(entries, srcPdfs).map.get(entry) }
    return !!pdf && openSourceTab(pdf.id, { label: hit.page })
  }
  open().catch(() => false).then(ok => { if (!ok && window.navAvailable?.('definition')) projectTools('definition', '', pos) })
  return true
}
