// Highlights, notes and quotes in a source's PDF. A highlight is anchored to the text of its page, never to coordinates.
const SRC_COLORS = { yellow: 'sources.yellow', green: 'sources.green', blue: 'sources.blue', pink: 'sources.pink' }
const SRC_HYPHEN_FIRST = /^(\p{L}|two|three|cis|tert|self|well|near|high|low|long|short|large|small|cross|real|half|full|state|end|fine)$/u
function srcQuoteClean(raw, paper = '') { // lines joined, words split at a line end mended; paper: its text by lines, to see how it writes a word elsewhere
  const has = (a, b) => new RegExp(`(?<![\\p{L}\\p{N}])${a}${b}(?![\\p{L}\\p{N}])`, 'iu').test(paper)
  return raw.replace(/\u00ad\s*\n?/g, '')
    .replace(/(?:https?:\/\/|www\.|\b10\.\d{4,9}\/)(?:\S*(?<=[-\u2010/_=&?%#~+])[^\S\n]*\n\s*)+/gi, s => s.replace(/\s+/g, '')) // a web address or DOI goes on as it is
    .replace(/(?<=\S)([–—])[^\S\n]*\n\s*/g, '$1') // 1990–2000
    .replace(/((?:[\p{L}\p{N}]+[-\u2010])*?)([\p{L}\p{N}]+)[-\u2010][^\S\n]*\n\s*(?=([\p{L}\p{N}]+)([-\u2010](?!\s))?)/gu, (_, start, a, b, more) => {
      if (/^(und|oder|bzw|sowie|and|or|et|ou|e|y|o|i|lub)$/.test(b) || b === 'bis' && !has(a, b)) return start + a + '- '
      const keep = /^[\p{Lu}\p{N}]/u.test(b) || more || /\p{N}$/u.test(a) || has(a, '[-\u2010]' + b) || !has(a, b) && (start || SRC_HYPHEN_FIRST.test(a.toLowerCase()))
      return start + a + (keep ? '-' : '')
    }).replace(/\s+/g, ' ').trim()
}
function srcLocate(string, spot) { // where the text stands now: a replaced PDF may have shifted it
  if (string.slice(spot.start, spot.end) === spot.text) return [spot.start, spot.end]
  let best = -1
  for (let at = string.indexOf(spot.text); at >= 0; at = string.indexOf(spot.text, at + 1)) if (best < 0 || Math.abs(at - spot.start) < Math.abs(best - spot.start)) best = at
  return best < 0 ? null : [best, best + spot.text.length]
}
const SRC_PAGES = 100 // of one highlight, as on the server
function srcPicked(d) { // the selection as page spots plus readable text
  const sel = getSelection()
  if (!sel.rangeCount || sel.isCollapsed) return null
  const range = sel.getRangeAt(0)
  if (!d.panes.contains(range.startContainer) || !d.panes.contains(range.endContainer)) return null
  const spots = [], shown = d.pages.filter(p => range.intersectsNode(p.box))
  let raw = ''
  for (const p of shown) {
    if (!p.divs) { // passed over too fast to be drawn: it is selected as a whole
      if (p.string) { spots.push({ page: p.n, start: 0, end: p.string.length, text: p.string }); raw += p.lines + '\n' }
      continue
    }
    let start = -1, end = -1
    p.divs.forEach((div, i) => {
      const node = div.firstChild, { str, hasEOL } = p.items[i]
      if (!node) { if (hasEOL && start >= 0) raw += '\n'; return } // a line end can be an item of its own
      if (!range.intersectsNode(node)) return
      const from = node === range.startContainer ? range.startOffset : 0, to = node === range.endContainer ? range.endOffset : str.length
      if (to <= from) return
      if (start < 0) start = p.starts[i] + from
      end = p.starts[i] + to
      raw += str.slice(from, to) + (hasEOL && to === str.length ? '\n' : '')
    })
    if (start >= 0) { spots.push({ page: p.n, start, end, text: p.string.slice(start, end) }); raw += '\n' }
  }
  const quote = raw.length > 8000 ? '' : srcQuoteClean(raw, d.pages.map(p => p.lines || '').join('\n'))
  return { spots, quote, long: raw.length > 8000 || spots.length > SRC_PAGES }
}

// --- The bar at the selection ---
const srcMarkBar = el('div', 'pvBar srcMarkBar')
let srcBarAt = 0
srcMarkBar.hidden = true
srcMarkBar.setAttribute('role', 'toolbar'); srcMarkBar.setAttribute('aria-label', t('sources.selection'))
srcMarkBar.onpointerdown = srcMarkBar.onmousedown = e => e.preventDefault() // keeps the selection
{
  const button = (key, icon, run) => {
    const b = el('button')
    b.type = 'button'; b.innerHTML = icon
    const label = el('span', null, t(key)); label.dataset.i18n = key
    b.append(label)
    b.onclick = () => { const d = srcDoc, picked = d?.picked; hideSourceBar(); if (picked) run(d, picked) }
    srcMarkBar.append(b)
    return b
  }
  button('sources.quote', svgI('<path d="M6.6 4.4C4.4 5 3.2 6.5 3.2 8.8v2.8h3.6V8.2H4.9c.1-1.1.7-1.9 1.9-2.3zM12.8 4.4c-2.2.6-3.4 2.1-3.4 4.4v2.8H13V8.2h-1.9c.1-1.1.7-1.9 1.9-2.3z"/>'), (d, picked) => quoteSource(d, picked.quote, picked.spots.map(s => s.page))).id = 'srcQuote'
  button('sources.note', ICO_COMMENT, (d, picked) => addSourceMark(d, picked, 'yellow', true))
  for (const [color, key] of Object.entries(SRC_COLORS)) {
    const b = el('button', 'srcDot ' + color)
    b.type = 'button'; b.dataset.i18nTitle = b.dataset.i18nAria = key
    b.title = t(key); b.setAttribute('aria-label', b.title)
    b.onclick = () => { const d = srcDoc, picked = d?.picked; hideSourceBar(); if (picked) addSourceMark(d, picked, color) }
    srcMarkBar.append(b)
  }
}
function hideSourceBar() { srcMarkBar.hidden = true }
async function showSourceBar() {
  const d = srcDoc, sel = getSelection()
  if (!d || srcFile.hidden || sel.isCollapsed) return hideSourceBar()
  const unread = d.pages.filter(p => !p.divs && !p.string && sel.getRangeAt(0).intersectsNode(p.box))
  if (unread.length && unread.length <= SRC_PAGES) { await Promise.all(unread.map(p => sourcePageText(d, p))); if (d.closed || srcFile.hidden) return }
  d.picked = srcPicked(d)
  const long = d.picked?.long || unread.length > SRC_PAGES
  if (long) toast(t('sources.tooLong'))
  if (!d.picked?.quote || long) return hideSourceBar()
  if (srcMarkBar.parentNode !== srcFile) srcFile.append(srcMarkBar)
  $('srcQuote').hidden = !srcMayCite()
  srcMarkBar.hidden = false
  const host = srcFile.getBoundingClientRect(), view = d.panes.getBoundingClientRect(), rects = [...getSelection().getRangeAt(0).getClientRects()].filter(r => r.width && r.bottom > view.top && r.top < view.bottom)
  if (!rects.length) return hideSourceBar()
  const first = rects[0], last = rects.at(-1), touch = document.documentElement.classList.contains('touch-input'), h = srcMarkBar.offsetHeight
  let top = touch ? last.bottom + 26 : first.top - h - 8 // a phone's own menu sits above the selection
  if (top < view.top + 4) top = last.bottom + 8
  if (top + h > view.bottom - 4) top = Math.max(view.top + 4, view.bottom - h - 8)
  srcMarkBar.style.top = top - host.top + 'px'
  srcMarkBar.style.left = Math.max(6, Math.min((first.left + first.right) / 2 - host.left - srcMarkBar.offsetWidth / 2, host.width - srcMarkBar.offsetWidth - 6)) + 'px'
}
let srcPressed = false
srcFile.addEventListener('pointerdown', e => { if (!srcMarkBar.contains(e.target)) { srcPressed = e.pointerType === 'mouse'; hideSourceBar() } })
addEventListener('pointerup', () => { if (srcPressed) { srcPressed = false; setTimeout(showSourceBar, 0) } })
document.addEventListener('selectionchange', () => {
  clearTimeout(srcBarAt)
  if (srcFile.hidden || srcPressed) return
  srcBarAt = setTimeout(() => { if (!srcPressed) showSourceBar() }, 200)
})
srcFile.addEventListener('keydown', e => { if (e.key === 'Escape' && !srcMarkBar.hidden) { e.stopPropagation(); hideSourceBar(); getSelection().removeAllRanges() } })

// --- Highlights on the page ---
async function loadSourceMarks(d) {
  const { marks } = await api('GET', srcUrl(d.id, '/marks'))
  if (d.closed) return
  d.marksAt = Date.now()
  const same = JSON.stringify(marks) === JSON.stringify(d.marks)
  if (same && d.listed) return
  d.marks = marks
  if (!d.listed && marks.length && srcFile.clientWidth >= uiPx(640)) d.side.hidden = false
  d.listed = true
  paintSourceMarks(d)
}
function refreshSourceMarks() { // a co-author shared or changed one
  const d = srcDoc
  if (d?.listed && !srcFile.hidden && Date.now() - d.marksAt > 1500) { d.marksAt = Date.now(); loadSourceMarks(d).catch(() => {}) }
}
function paintSourceMarks(d) {
  for (const p of d.pages) if (p.divs) paintPageMarks(d, p)
  paintMarkList(d)
}
function paintPageMarks(d, p) {
  if (!p.ink) return
  const page = p.box.getBoundingClientRect(), range = document.createRange(), boxes = document.createDocumentFragment() // measured first, added at once: 300 highlights would lay out the page 300 times
  p.ink.replaceChildren()
  for (const mark of d.marks) for (const spot of mark.spots) {
    if (spot.page !== p.n) continue
    const at = srcLocate(p.string, spot)
    if (!at) continue
    const box = el('div', 'srcMark ' + mark.color + (mark.id === d.hot ? ' hot' : ''))
    box.dataset.mark = mark.id
    p.divs.forEach((div, i) => {
      const node = div.firstChild, from = Math.max(0, at[0] - p.starts[i]), to = Math.min(p.items[i].str.length, at[1] - p.starts[i])
      if (!node || to <= from || !p.items[i].str.slice(from, to).trim()) return
      range.setStart(node, from); range.setEnd(node, to)
      for (const r of range.getClientRects()) {
        const ink = el('i')
        ink.style.cssText = `left:${(r.left - page.left) / page.width * 100}%;top:${(r.top - page.top) / page.height * 100}%;width:${r.width / page.width * 100}%;height:${r.height / page.height * 100}%`
        box.append(ink)
      }
    })
    boxes.append(box)
  }
  p.ink.append(boxes)
}
function sourceMarkAt(d, x, y) { // the shortest one there: a long highlight must not hide one inside it
  const hits = new Set([...d.panes.querySelectorAll('.srcMark i')].filter(ink => { const r = ink.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom }).map(ink => ink.parentNode.dataset.mark))
  return d.marks.filter(m => hits.has(m.id)).sort((a, b) => a.quote.length - b.quote.length)[0]?.id || null
}
function selectSourceMark(d, id) {
  d.hot = id
  for (const box of d.panes.querySelectorAll('.srcMark')) box.classList.toggle('hot', box.dataset.mark === id)
  for (const card of d.side.querySelectorAll('.srcCard')) card.classList.toggle('on', card.dataset.mark === id)
}
async function srcSpotPage(d, spot) { // where its text is in the PDF of now: on its page, else on the nearest one, else null
  for (const p of [...d.pages].sort((a, b) => Math.abs(a.n - spot.page) - Math.abs(b.n - spot.page))) {
    await sourcePageText(d, p)
    if (srcLocate(p.string, spot)) return p
  }
  return null
}
async function quoteSourceMark(d, mark) {
  const pages = await Promise.all([mark.spots[0], mark.spots.at(-1)].map(spot => srcSpotPage(d, spot)))
  if (!d.closed) await quoteSource(d, mark.quote, pages.every(Boolean) ? pages.map(p => p.n) : null)
}
async function goSourceMark(d, mark) {
  const spot = mark.spots[0]
  selectSourceMark(d, mark.id)
  const p = await srcSpotPage(d, spot) || d.pages[spot.page - 1]
  if (!p || d.closed) return
  const at = srcLocate(p.string, spot)?.[0] ?? 0, item = p.items[Math.max(0, p.starts.findLastIndex(s => s <= at))]
  const y = item ? p.page.getViewport({ scale: p.scale }).convertToViewportPoint(item.transform[4], item.transform[5])[1] : 0
  goSourcePage(d, p.n, y || 1)
}
function mountSourceMarks(d) {
  d.side.hidden = true
  d.panes.addEventListener('click', e => {
    if (!getSelection().isCollapsed) return
    const id = sourceMarkAt(d, e.clientX, e.clientY)
    if (!id) return selectSourceMark(d, null)
    showSourceMarks(d, true)
    selectSourceMark(d, id)
    d.side.querySelector('.srcCard.on')?.scrollIntoView({ block: 'nearest' })
  })
}
function showSourceMarks(d, on) { d.side.hidden = !on; srcFile.querySelector('.srcListBtn')?.setAttribute('aria-pressed', String(on)) }

async function addSourceMark(d, picked, color, note = false) {
  getSelection().removeAllRanges()
  try {
    const mark = await api('POST', srcUrl(d.id, '/marks'), { ...picked, color })
    if (d.closed) return
    d.marks.push(mark)
    d.marks.sort((a, b) => a.spots[0].page - b.spots[0].page || a.spots[0].start - b.spots[0].start)
    if (note) { d.editing = mark.id; showSourceMarks(d, true) }
    d.hot = mark.id
    paintSourceMarks(d)
    d.side.querySelector('textarea')?.focus()
    sourceMarkCount(d)
  } catch (e) { toast(srcPdfError(e)) }
}
function sourceMarkCount(d) { const pdf = srcPdf(d.id); if (pdf) { pdf.marks = d.marks.length; paintSources(true) } }
async function changeSourceMark(d, mark, changes) {
  try { Object.assign(mark, await api('PATCH', srcUrl(d.id, '/marks/' + mark.id), changes)); return true } catch (e) { toast(srcPdfError(e)); return false } finally { if (!d.closed) paintSourceMarks(d) }
}
async function deleteSourceMark(d, mark) {
  if (mark.note && !await ask(t('sources.deleteAsk'), { noInput: true, ok: t('common.delete'), danger: true })) return
  try {
    await api('DELETE', srcUrl(d.id, '/marks/' + mark.id))
    d.marks = d.marks.filter(m => m.id !== mark.id)
    if (!d.closed) { paintSourceMarks(d); sourceMarkCount(d) }
  } catch (e) { toast(srcPdfError(e)) }
}

// --- The list beside the page ---
function paintMarkList(d) {
  d.count.textContent = d.marks.length || ''
  const draft = d.side.querySelector('textarea'), kept = draft && { id: draft.closest('.srcCard').dataset.mark, text: draft.value, focus: draft === document.activeElement }
  const top = d.side.scrollTop
  d.side.replaceChildren(...d.marks.map(m => markCard(d, m)))
  if (!d.marks.length) d.side.append(el('div', 'histEmpty', t('sources.noMarks')))
  const again = d.side.querySelector('textarea')
  if (kept && again?.closest('.srcCard').dataset.mark === kept.id) { again.value = kept.text; if (kept.focus) again.focus() }
  d.side.scrollTop = top
}
function markCard(d, mark) {
  const card = el('article', 'srcCard ' + mark.color + (mark.id === d.hot ? ' on' : '')), head = el('div', 'cRowMeta')
  card.dataset.mark = mark.id
  head.append(el('b', null, t('sources.pageShort', { n: d.labels[mark.spots[0].page - 1] || mark.spots[0].page })))
  if (!mark.mine) head.append(el('span', 'reviewName', mark.username))
  const more = icoBtn('srcMore', ICO_MORE)
  more.title = t('sources.markActions'); more.setAttribute('aria-label', more.title)
  more.onclick = e => { e.stopPropagation(); window.showMenuAt(more, markMenu(d, mark), 'right') }
  head.append(more)
  const quote = el('button', 'srcCardQuote', mark.quote)
  quote.type = 'button'; quote.onclick = () => goSourceMark(d, mark)
  card.append(head, quote)
  if (d.editing === mark.id && mark.mine) {
    const text = el('textarea'), row = el('div', 'srcCardRow'), save = el('button', 'btn', t('common.save')), no = el('button', 'btn ghost', t('common.cancel'))
    text.value = mark.note; text.rows = 3; text.maxLength = 5000; text.placeholder = t('sources.notePh'); text.setAttribute('aria-label', t('sources.note'))
    const done = async () => { const value = text.value.trim(); d.editing = null; if (value === mark.note) return paintMarkList(d); if (!await changeSourceMark(d, mark, { note: value })) { d.editing = mark.id; paintMarkList(d); d.side.querySelector('textarea').value = value } }
    text.onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); done() } else if (e.key === 'Escape') { e.stopPropagation(); no.onclick() } }
    save.type = no.type = 'button'; save.onclick = done; no.onclick = () => { d.editing = null; paintMarkList(d) }
    row.append(no, save); card.append(text, row)
  } else if (mark.note) card.append(el('div', 'srcCardNote', mark.note))
  if (mark.mine) {
    const label = el('label', 'srcShare'), box = el('input', 'settingSwitch')
    box.type = 'checkbox'; box.setAttribute('role', 'switch'); box.checked = mark.shared
    box.onchange = () => changeSourceMark(d, mark, { shared: box.checked })
    label.append(t('sources.share'), box)
    card.append(label)
  }
  return card
}
function markMenu(d, mark) {
  const items = []
  if (srcMayCite()) items.push({ label: t('sources.quote'), run: () => quoteSourceMark(d, mark).catch(e => toast(srcPdfError(e))) })
  if (mark.mine) {
    items.push({ label: t(mark.note ? 'sources.editNote' : 'sources.note'), run: () => { d.editing = mark.id; paintMarkList(d); d.side.querySelector('textarea')?.focus() } })
    for (const [color, key] of Object.entries(SRC_COLORS)) items.push({ label: t(key), checked: color === mark.color, run: () => changeSourceMark(d, mark, { color }) })
  }
  if (mark.mine || projects.find(p => p.id === docProject)?.role === 'owner') items.push({ sep: true }, { label: t('common.delete'), danger: true, run: () => deleteSourceMark(d, mark) })
  return items
}
