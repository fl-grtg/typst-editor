// A pasted DOI, arXiv ID or ISBN stays as it is, with an offer to turn it into a citation. A web link pasted over text links that text.
const CITE_ARCHIVES = 'astro-ph|cond-mat|gr-qc|hep-(?:ex|lat|ph|th)|math-ph|nlin|nucl-(?:ex|th)|physics|quant-ph|math|cs|q-bio|q-fin|stat|cmp-lg|alg-geom|dg-ga|q-alg|solv-int|chao-dyn|patt-sol|adap-org|comp-gas|funct-an|chem-ph|supr-con|mtrl-th|acc-phys|ao-sci|atom-ph|bayes-an|plasm-ph'
const CITE_ARXIV = new RegExp(`^(?:(?:https?://)?(?:www\\.)?arxiv\\.org/(?:abs|pdf|html|format)/|arxiv:\\s?)?((\\d\\d)(0[1-9]|1[0-2])\\.(\\d{4,5})|(?:${CITE_ARCHIVES})(?:\\.[a-z]{2})?/\\d{7})(?:v\\d{1,3})?(?:\\.pdf)?(?:[?#]\\S*)?/?$`, 'i')
function citeIsbn(text) { // with the word ISBN any spelling, else only what cannot be a phone or account number
  const named = text.replace(/^(?:urn:)?isbn(?:-1[03])?\s*:?\s*/i, ''), s = named.replace(/[\s\u2010-\u2015-]/g, '').toUpperCase()
  if (!/^[\dX\s\u2010-\u2015-]+$/i.test(named)) return ''
  if (/^97[89]\d{10}$/.test(s)) return [...s].reduce((sum, c, i) => sum + c * (i % 2 ? 3 : 1), 0) % 10 ? '' : s
  if (!/^\d{9}[\dX]$/.test(s) || [...s].reduce((sum, c, i) => sum + (c === 'X' ? 10 : +c) * (10 - i), 0) % 11) return ''
  return named !== text || s.endsWith('X') || /^\d+-\d+-\d+-\d$/.test(named) ? s : ''
}
function citePasted(text) { // what the text identifies, in the shape citeSameEntry compares, or null; stricter than the lookup, which is asked on purpose
  const arxiv = CITE_ARXIV.exec(text)
  if (arxiv) {
    const year = +arxiv[2], bare = /^\d/.test(text)
    if (!arxiv[2] || !(year < 7) && (year < 15) === (arxiv[4].length === 4) && (!bare || year <= new Date().getFullYear() % 100)) return { type: 'article', eprint: arxiv[1].toLowerCase() }
    return null
  }
  const link = /^(?:https?:\/\/)?(?:dx\.|www\.)?doi\.org\/|^doi:\s?/i
  let doi = text.replace(link, '')
  if (link.test(text)) try { doi = decodeURIComponent(doi.replace(/[?#].*$/, '')) } catch (e) {}
  if (/^10\.\d{4,9}\/[^\s"{}\\^`|]+$/.test(doi) && !(doi === text && /^10\.(19|20)\d\d\/\d{1,4}$/.test(doi))) return { type: 'article', doi: doi.replace(/[.,;:']+$/, '') } // 10.2024/2025 is a date
  const isbn = citeIsbn(text)
  return isbn ? { type: 'book', isbn } : null
}
const pasteGuard = next => /^(?:[([]|\.[\p{L}_])/u.test(next) ? ';' : '' // what follows must not become part of the call
function pasteCiteMark(key, next) { // letters right after @key would belong to the key
  const mark = citeMark(key)
  if (mark[0] === '@' && !/^(?:[\p{L}\p{N}_[-]|[.:][\p{L}\p{N}_])/u.test(next)) return mark
  return (mark[0] === '@' ? `#cite(label(${JSON.stringify(key)}))` : mark) + pasteGuard(next)
}
function pasteLinks(state, url) { // one link per selection, or null as soon as one of them cannot be linked
  if (!/^https?:\/\/[^\s<>"]+$/i.test(url) || !URL.canParse(url)) return null
  const out = []
  for (const range of state.selection.ranges) {
    const text = state.sliceDoc(range.from, range.to)
    if (!text.trim() || /\n\s*\n/.test(text) || /^(https?:\/\/|www\.)\S*$/i.test(text.trim()) || pasteContext(state, range) !== '#') return null
    const code = `#link("${url.replaceAll('\\', '\\\\')}")[${text}]`, call = typstParser.parse(code).topNode.lastChild
    let whole = call.name === 'FuncCall' && call.to === code.length // an open bracket, formula or raw text in the selection would swallow the end
    call.cursor().iterate(n => { if (n.name === 'Error' || n.name === 'Link') whole = false })
    if (!whole) return null
    out.push(code + pasteGuard(state.sliceDoc(range.to, range.to + 2)))
  }
  return out
}

let pasteOffer = null // { from, to, caret, text, found, node, doc, busy }
const pasteOfferSay = el('div', 'sr-only')
pasteOfferSay.setAttribute('role', 'status'); document.body.append(pasteOfferSay)
function pasteOfferEnd() {
  if (!pasteOffer) return false
  pasteOffer.node.remove(); pasteOffer = null; pasteOfferSay.textContent = ''
  return true
}
function pasteOfferPlace() {
  const o = pasteOffer
  if (o) cm.requestMeasure({ key: pasteOfferSay, read() {
    const at = cm.coordsAtPos(o.from, 1), wrap = $('cmWrap').getBoundingClientRect(), view = cm.scrollDOM.getBoundingClientRect()
    if (!at || at.bottom < view.top || at.top > view.bottom) return null
    const below = cm.coordsAtPos(o.to, -1)?.bottom ?? at.bottom, high = o.node.offsetHeight, gap = uiPx(4)
    const top = below + gap + high < view.bottom ? below + gap : at.top - gap - high
    return { left: Math.max(gap, Math.min(at.left - wrap.left, wrap.width - o.node.offsetWidth - gap)), top: top - wrap.top }
  }, write(spot) {
    o.node.style.visibility = spot ? '' : 'hidden'
    if (spot) { o.node.style.left = spot.left + 'px'; o.node.style.top = spot.top + 'px' }
  } })
}
function pasteOfferShow(offer) {
  pasteOfferEnd()
  const node = el('button', 'citeOffer'), icon = el('span', 'navIcon')
  node.type = 'button'
  icon.innerHTML = navIcons.citations
  node.append(icon, el('span', 'citeOfferText', t('cite.offer')), el('kbd', null, t('shortcuts.keyEnter')))
  node.onpointerdown = e => e.preventDefault(); node.onmousedown = e => e.preventDefault() // the editor keeps the focus, and the phone its keyboard
  node.onclick = pasteOfferTake
  pasteOffer = { ...offer, node, doc: cm.state.doc }
  $('cmWrap').append(node)
  pasteOfferSay.textContent = `${t('cite.offer')}: ${t('shortcuts.keyEnter')}`
  pasteOfferPlace()
}
function pasteOfferUpdate(u) { // typing or moving away drops the offer; a co-author's edit moves it along
  const o = pasteOffer
  if (!o) return
  if (u.startState.doc !== o.doc) return pasteOfferEnd() // another file took over the editor
  o.doc = u.state.doc
  if (u.docChanged) {
    const mine = u.transactions.some(tr => tr.docChanged && !tr.annotation(Transaction.remote))
    o.from = u.changes.mapPos(o.from, 1); o.to = u.changes.mapPos(o.to, -1); o.caret = u.changes.mapPos(o.caret, -1)
    if (mine && !o.busy || u.state.sliceDoc(o.from, o.to) !== o.text) return pasteOfferEnd()
  }
  if (!o.busy && (u.docChanged || u.selectionSet) && !(u.state.selection.main.empty && [o.caret, o.to].includes(u.state.selection.main.head))) return pasteOfferEnd()
  if (u.docChanged || u.geometryChanged) pasteOfferPlace()
}
function pasteOfferTake() {
  const o = pasteOffer
  if (!o) return false
  if (o.busy) return cm.state.selection.main.head === o.caret // a second Enter; elsewhere the user is writing on
  o.busy = true
  o.node.setAttribute('aria-disabled', 'true'); o.node.classList.add('busy')
  o.node.querySelector('.citeOfferText').textContent = pasteOfferSay.textContent = t('cite.lookingUp')
  pasteOfferPlace()
  pasteCite(o).catch(e => toast(citeLookupError(e), null, null, 5000, 'error')).finally(() => { if (pasteOffer === o) pasteOfferEnd() })
  return true
}
async function pasteCite(o) {
  const same = uploadHere(), project = docProject, open = () => same() && pasteOffer === o && cm.state.facet(EditorView.editable)
  const known = citeBibEntries(await citeProjectTexts()).find(e => citeSameEntry(e, o.found))
  if (!open()) return // nothing was added yet
  // The server looks it up, compares it with the project once more and appends it, as for the cite picker.
  const res = known ? { key: known.key, bib_path: known.path, added: false } : await api('POST', `/api/projects/${project}/cite`, { q: o.text, bib_path: defaultCiteBibPath() })
  const done = t(res.added ? 'zotero.citedAdded' : 'zotero.citedExisting', { key: res.key, path: res.bib_path })
  if (res.added) { if (same()) { filesDirty = true; await loadProjectFiles(true) } sidebarFresh().catch(() => {}) }
  if (!open()) { if (res.added) toast(done, null, null, 3500); return } // the entry stays, the text is left alone
  const listed = mainBibliography(res.bib_path)
  if (!listed && !await ask(t('zotero.addBibliography', { path: refTo(res.bib_path, docFolder) }), { noInput: true, ok: t('zotero.insertAnyway') }) || !open()) return
  const { from, to } = o
  pasteOfferEnd()
  cm.dispatch({ changes: { from, to, insert: pasteCiteMark(res.key, cm.state.sliceDoc(to, to + 2)) }, userEvent: 'input.paste', scrollIntoView: true })
  cm.dispatch({ selection: cm.state.selection }) // typing right away stays a separate undo step
  cm.focus()
  if (listed) toast(done, null, null, 3500)
}
cm.scrollDOM.addEventListener('scroll', pasteOfferPlace, { passive: true })

function pasteSmart(text) { // true: the paste is done
  const state = cm.state, { main, ranges } = state.selection, given = text.trim()
  if (!given || given.length > 500 || given.includes('\n')) return false
  if (ranges.every(r => !r.empty)) {
    const links = pasteLinks(state, given)
    if (links) { pasteInserts(cm, text, links); return true }
  }
  const found = ranges.length === 1 && docId && docProject && !tplName && !openedTrashed && docRole !== 'reviewer' && !bibStaged() && citePasted(given) // a proposal cannot add to the live .bib
  if (!found || pasteContext(state, main) !== '#') return false
  cm.dispatch(state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true })
  cm.dispatch({ selection: cm.state.selection })
  const caret = cm.state.selection.main.head, from = main.from + state.toText(text).toString().indexOf(given)
  pasteOfferShow({ from, to: from + given.length, caret, text: given, found })
  return true
}
