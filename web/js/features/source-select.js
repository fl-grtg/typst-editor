// Text picked in a source's PDF: cleaned up for a quote, and the bar to highlight it, note something or cite it.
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
const SRC_PAGES = 100 // of one selection, as on the server
function srcPicked(d) { // the selection as spots on its pages plus readable text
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
const srcQuoteBar = el('div', 'pvBar srcQuoteBar')
let srcBarAt = 0
srcQuoteBar.hidden = true
srcQuoteBar.setAttribute('role', 'toolbar'); srcQuoteBar.setAttribute('aria-label', t('sources.selection'))
srcQuoteBar.onpointerdown = srcQuoteBar.onmousedown = e => e.preventDefault() // keeps the selection
const SRC_QUOTE_ICON = svgI('<path d="M6.6 4.4C4.4 5 3.2 6.5 3.2 8.8v2.8h3.6V8.2H4.9c.1-1.1.7-1.9 1.9-2.3zM12.8 4.4c-2.2.6-3.4 2.1-3.4 4.4v2.8H13V8.2h-1.9c.1-1.1.7-1.9 1.9-2.3z"/>')
const SRC_MARK_ICON = svgI('<path d="M9.6 2.6 13.400 6.400 8 11.500H5.200L4.500 10.800V8zM4.700 11.200 3 13.500h3.600l1-1.800M9.500 13.500h4"/>')
for (const [kind, icon, key, run] of [
  ['mark', SRC_MARK_ICON, 'sources.mark', (d, picked) => addSourceMark(d, picked)],
  ['note', ICO_COMMENT, 'sources.note', (d, picked) => noteSource(d, picked)],
  ['quoted', SRC_QUOTE_ICON, 'sources.quote', (d, picked) => quoteSource(d, picked.quote, picked.spots.map(s => s.page), () => {
    const saved = addSourceMark(d, picked, { quoted: true })
    return async () => { const mark = await saved; if (mark) await dropSourceMark(d.id, mark) }
  })],
]) {
  const button = el('button'), label = el('span', null, t(key))
  button.type = 'button'; button.dataset.kind = kind; label.dataset.i18n = key
  button.innerHTML = icon
  button.append(label)
  button.onclick = () => { const d = srcDoc, picked = d?.picked; hideSourceBar(); if (picked) run(d, picked) }
  srcQuoteBar.append(button)
}
function hideSourceBar() { srcQuoteBar.hidden = true }
async function showSourceBar() {
  const d = srcDoc, sel = getSelection()
  if (!d || srcFile.hidden || sel.isCollapsed) return hideSourceBar()
  const unread = d.pages.filter(p => !p.divs && !p.items && sel.getRangeAt(0).intersectsNode(p.box))
  if (unread.length && unread.length <= SRC_PAGES) { await Promise.all(unread.map(p => sourcePageText(d, p))); if (d.closed || srcFile.hidden) return }
  d.picked = srcPicked(d)
  const long = d.picked?.long || unread.length > SRC_PAGES
  if (long) toast(t('sources.tooLong'))
  if (!d.picked?.quote || long) return hideSourceBar()
  if (srcQuoteBar.parentNode !== srcFile) srcFile.append(srcQuoteBar)
  srcQuoteBar.lastChild.hidden = !srcMayCite()
  srcQuoteBar.hidden = false
  const host = srcFile.getBoundingClientRect(), view = d.panes.getBoundingClientRect(), rects = [...getSelection().getRangeAt(0).getClientRects()].filter(r => r.width && r.bottom > view.top && r.top < view.bottom)
  if (!rects.length) return hideSourceBar()
  const first = rects[0], last = rects.at(-1), touch = document.documentElement.classList.contains('touch-input'), h = srcQuoteBar.offsetHeight
  let top = touch ? last.bottom + 26 : first.top - h - 8 // a phone's own menu sits above the selection
  if (top < view.top + 4) top = last.bottom + 8
  if (top + h > view.bottom - 4) top = Math.max(view.top + 4, view.bottom - h - 8)
  srcQuoteBar.style.top = top - host.top + 'px'
  srcQuoteBar.style.left = Math.max(6, Math.min((first.left + first.right) / 2 - host.left - srcQuoteBar.offsetWidth / 2, host.width - srcQuoteBar.offsetWidth - 6)) + 'px'
}
let srcPressed = false
srcFile.addEventListener('pointerdown', e => { if (!srcQuoteBar.contains(e.target)) { srcPressed = e.pointerType === 'mouse'; hideSourceBar() } })
addEventListener('pointerup', () => { if (srcPressed) { srcPressed = false; setTimeout(showSourceBar, 0) } })
document.addEventListener('selectionchange', () => {
  clearTimeout(srcBarAt)
  if (getSelection().isCollapsed) hideSourceBar()
  if (srcFile.hidden || srcPressed) return
  srcBarAt = setTimeout(() => { if (!srcPressed) showSourceBar() }, 200)
})
srcFile.addEventListener('keydown', e => { if (e.key === 'Escape' && !srcQuoteBar.hidden) { e.stopPropagation(); hideSourceBar(); getSelection().removeAllRanges() } })
