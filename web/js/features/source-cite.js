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

const srcTypOpen = () => /\.typ$/i.test(tabName(activeFile)) && !!docId
// At the last cursor of the last open Typst text. The .bib joins the bibliography of the document when it is not there yet.
async function srcInsert(text, bibPath, block = false) {
  if (!srcTypOpen() && !await switchTab(srcLastText)) return false
  if (!srcTypOpen() || !cm.state.facet(EditorView.editable)) { toast(t('projects.readonly')); return false }
  const listed = mainBibliography(bibPath)
  if (!listed && !await ask(t('zotero.addBibliography', { path: refTo(bibPath, docFolder) }), { noInput: true, ok: t('zotero.insertAnyway') })) return false
  const all = cm.state.doc.toString()
  let at = cm.state.selection.main.to
  if (!at) at = all.slice(0, /\n*#bibliography\([^\n]*\n*$/.exec(all)?.index ?? all.length).trimEnd().length // no cursor was ever set: the end of the text, not above its title
  const before = all.slice(0, at), after = all.slice(at)
  const insert = block ? (!before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n') + text + (after.startsWith('\n\n') || !after.trim() ? '' : after.startsWith('\n') ? '\n' : '\n\n')
    : (/[\s([{]$/.test(before) || !before ? '' : ' ') + text + (!after || /^[\s.,;:!?)\]}]/.test(after) ? '' : ' ')
  cm.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.trimEnd().length }, scrollIntoView: true, userEvent: 'input' })
  srcCitedAt = 0
  queueSources(1500) // counts the new citation once the text is saved
  return true
}
async function srcCite(key, bibPath, done = '') {
  if (!await srcInsert(srcCiteText(key), bibPath)) return
  autoCloseDrawer()
  cm.focus()
  toast(done || t('sources.citedNow', { key }), null, null, 3500)
}
async function quoteSource(d, quote, spots) {
  const from = activeFile, entry = d.entry, lang = srcTextLang(mainText())
  const text = srcQuoteText(quote, entry.key, [d.labels[spots[0].page - 1], d.labels[spots.at(-1).page - 1]], lang)
  getSelection().removeAllRanges()
  try {
    const ok = await srcInsert(text, entry.path, text.startsWith('#quote'))
    if (!ok) { if (isSourceTab(from) && activeFile !== from) await switchTab(from); return }
    const target = activeFile
    if (mobileLayout.matches) return toast(t('sources.quoted'), null, null, 3500) // a phone shows one thing: the text with the new quote
    if (isSourceTab(from)) await switchTab(from) // keep reading
    toast(t('sources.quoted'), async () => { if (await switchTab(target)) { cm.focus(); cm.dispatch({ effects: EditorView.scrollIntoView(cm.state.selection.main.head, { y: 'center' }) }) } }, t('sources.goThere'), 6000)
  } catch (e) { toast(e.message) }
}

// --- Ctrl+click on a citation ---
function srcCiteAt(line, col) { // { key, page } of the citation under a column
  const label = /@([\w:.-]*[\w])(?:\[((?:[^[\]\\]|\\.)*)\])?|#?cite\(\s*(?:<([^<>\s]+)>|label\("((?:[^"\\]|\\.)*)"\))\s*(?:,[^()]*?supplement:\s*(?:\[((?:[^[\]\\]|\\.)*)\]|"([^"]*)"))?[^()]*\)/g
  for (const m of line.matchAll(label)) {
    if (col < m.index || col > m.index + m[0].length) continue
    const page = /\d+|\b[ivxlc]+\b/i.exec((m[2] || m[5] || m[6] || '').replace(/^\s*(pp?|S|s|Seiten?|pages?)\.?\s*/, ''))
    return { key: m[1] || m[3] || m[4].replace(/\\(.)/g, '$1'), page: page ? page[0] : '' }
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
