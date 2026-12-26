// A source's PDF as a tab beside the text: pages with selectable text, zoom, and room for highlights (source-marks.js).
let srcDoc = null // the open viewer: { id, version, pdf, pages, labels, zoom, ... }; it survives a look at another tab
const srcSeen = new Map() // id -> { page, zoom, label, last, size }: where a paper was left, and its page field
let srcJump = null // { id, label | mark } to go to once the pages are there

function paintSourceFile(key) { // from updateFileView(): key of the source tab on screen, '' for any other tab
  if (!key) {
    if (srcFile.hidden) return
    srcFile.hidden = true
    if (!/\.(bib|csv|tsv)$/i.test(activeFile)) $('cmWrap').hidden = false
    return
  }
  $('cmWrap').hidden = true
  const pdf = srcPdf(key), back = srcFile.hidden
  srcFile.hidden = false
  if (!pdf) { if (srcPdfProject !== docProject) loadSourcePdfs().catch(e => srcFile.replaceChildren(el('div', 'srcNote', e.message))); return }
  if (srcDoc?.id === pdf.id && srcDoc.version === pdf.version) {
    if (back) srcDoc.panes.scrollTop = srcDoc.top || 0
    srcTryJump()
    return
  }
  openSourceDoc(pdf)
}

function closeSourceDoc(unlessOpen = false) { // a paper holds up to hundreds of MB
  if (!srcDoc || unlessOpen && openTabs.includes('s:' + srcDoc.id)) return
  srcDoc.closed = true
  srcDoc.observer?.disconnect(); srcDoc.resize?.disconnect()
  srcDoc.task?.destroy()
  srcDoc = null; srcCard = null; srcCardBox.hidden = true
  srcFile.replaceChildren()
}

async function openSourceDoc(info) {
  closeSourceDoc()
  const d = srcDoc = { id: info.id, version: info.version, zoom: srcSeen.get(info.id)?.zoom || 1, pages: [], labels: [] }
  const bar = el('div', 'srcBar'), page = el('input'), total = el('span'), out = icoBtn('ibtn', svgI('<path d="M3.5 8h9"/>')), fit = el('button', 'srcZoom', Math.round(d.zoom * 100) + '%'), inn = icoBtn('ibtn', ICO_PLUS)
  const more = icoBtn('ibtn', ICO_MORE)
  d.panes = el('div', 'srcPages'); d.total = total; d.pageField = page; d.fit = fit
  page.type = 'text'; page.className = 'srcPageNo'; page.setAttribute('aria-label', t('sources.page'))
  for (const [b, key] of [[out, 'sources.zoomOut'], [fit, 'sources.fit'], [inn, 'sources.zoomIn'], [more, 'sources.actions']]) { b.type = 'button'; b.title = t(key); b.setAttribute('aria-label', b.title) }
  const pager = el('label', 'srcPager'), sizes = el('div', 'srcSizes')
  pager.append(page, total); sizes.append(out, fit, inn); bar.append(pager, sizes, more)
  const seen = srcSeen.get(info.id) // its numbers are there from the start, so the bar stands still while the PDF loads
  page.value = seen?.label || ''; total.textContent = seen ? '/ ' + seen.last : ''; page.style.width = `calc(${seen?.size || 1}ch + 2px)`
  srcFile.replaceChildren(bar, d.panes, srcCardBox)
  mountSourceMarks(d)
  d.panes.tabIndex = 0
  d.panes.append(el('div', 'srcNote', t('sources.opening')))
  const zoom = z => setSourceZoom(d, z)
  out.onclick = () => zoom(d.zoom / 1.2); inn.onclick = () => zoom(d.zoom * 1.2); fit.onclick = () => zoom(1)
  page.onfocus = () => page.select()
  page.onkeydown = e => { if (e.key === 'Enter') { goSourcePage(d, page.value) || parseInt(page.value, 10) > 0 && goSourcePage(d, d.labels.length); d.panes.focus({ preventScroll: true }) } }
  page.onblur = () => paintSourcePager(d, true)
  more.onclick = e => { e.stopPropagation(); window.showMenuAt(more, sourceTabMenu(info.id, true), 'right') }
  d.panes.addEventListener('wheel', e => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoom(d.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)) } }, { passive: false })
  d.panes.onscroll = () => { if (!srcFile.hidden) d.top = d.panes.scrollTop; paintSourcePager(d); hideSourceBar(); srcTipHide(); placeSourceCard() }
  try {
    d.task = pdfjsLib.getDocument({ ...srcPdfOptions, url: srcUrl(info.id, '/pdf') })
    d.pdf = await d.task.promise
    const [first, stored, entries] = await Promise.all([d.pdf.getPage(1), d.pdf.getPageLabels().catch(() => null), srcProjectEntries().catch(() => [])])
    d.entry = srcEntryOf(entries, info.id)
    d.labels = srcPageLabels(d.pdf.numPages, stored, d.entry?.pages)
    d.sure = () => true // is the number of this page certain, or only a guess?
    if (!d.labels) {
      const offset = await readPrintedNumbers(d)
      d.sure = n => offset !== null && n + offset > 0
      d.labels = srcCountedLabels(d.pdf.numPages, offset)
    }
    if (d.closed) return
    layoutSourcePages(d, first.getViewport({ scale: 1 }))
    if (seen?.page > 1 && srcJump?.id !== d.id) goSourcePage(d, seen.page)
    srcTryJump()
  } catch (e) {
    d.failed = true
    if (!d.closed) d.panes.replaceChildren(el('div', 'srcNote', t('sources.cannotOpen', { msg: e.name === 'PasswordException' ? t('sources.password') : e.message })))
  }
}

// What a reader would cite: the numbers stored in the PDF, else the ones of the entry when its page range fits the length, else null.
function srcPageLabels(count, labels, range) {
  if (labels?.length === count && labels.every(Boolean) && labels.some((l, i) => l !== String(i + 1))) return labels
  const m = /^\s*(\d+)\s*[-–—]+\s*(\d+)\s*$/.exec(range || '')
  return m && +m[2] - +m[1] + 1 === count ? Array.from({ length: count }, (_, i) => String(+m[1] + i)) : null
}
const srcRoman = n => [[100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']].reduce((s, [value, sign]) => { while (n >= value) { s += sign; n -= value } return s }, '')
const srcCountedLabels = (count, offset) => Array.from({ length: count }, (_, i) => i + 1 + offset > 0 ? String(i + 1 + offset) : srcRoman(i + 1)) // the pages before page 1 as in a preface
function srcPrintedOffset(pages) { // [{ n, edge: texts at the top and bottom }]: printed minus counted number when three pages or more agree, else null
  const hits = new Map()
  for (const { n, edge } of pages) {
    const found = edge.flatMap(s => [/^\D?(\d{1,5})(?!\d)/.exec(s)?.[1], /(?<!\d)(\d{1,5})\D?$/.exec(s)?.[1]]).filter(Boolean)
    for (const offset of new Set(found.map(x => x - n))) hits.set(offset, (hits.get(offset) || 0) + 1)
  }
  const [best, next] = [...hits].sort((a, b) => b[1] - a[1])
  return best?.[1] >= 3 && best[1] > (next?.[1] || 0) ? best[0] : null
}
async function readPrintedNumbers(d) { // twelve pages from the middle: a cover or preface has none or others
  const count = d.pdf.numPages, from = Math.max(1, Math.min(count - 11, Math.floor(count / 2) - 5)), pages = []
  for (let n = from; n <= Math.min(count, from + 11) && !d.closed; n++) {
    const page = await d.pdf.getPage(n), [, bottom, , top] = page.view, margin = (top - bottom) * .12
    const { items } = await page.getTextContent()
    pages.push({ n, edge: items.filter(i => i.str?.trim() && (i.transform[5] < bottom + margin || i.transform[5] > top - margin)).map(i => i.str.trim()) })
  }
  return srcPrintedOffset(pages)
}
function srcPageOf(labels, wanted) { // page number (1-based) of what a citation or the page field says
  const text = String(wanted || '').trim()
  const at = labels.findIndex(l => l.toLowerCase() === text.toLowerCase())
  if (at >= 0) return at + 1
  const n = parseInt(text, 10)
  return n >= 1 && n <= labels.length ? n : 0
}

function layoutSourcePages(d, size) {
  d.width = d.height = 0
  d.panes.replaceChildren()
  d.observer = new IntersectionObserver(rows => {
    for (const { target, isIntersecting } of rows) {
      const p = d.pages[target.dataset.page - 1]
      p.near = isIntersecting
      if (isIntersecting) renderSourcePage(d, p)
    }
    for (const p of d.pages) if (!p.near && p.drawn && !srcSelected(p)) dropSourcePage(p)
  }, { root: d.panes, rootMargin: '700px 0px' })
  for (let n = 1; n <= d.pdf.numPages; n++) {
    const box = el('section', 'srcPage')
    box.dataset.page = n
    box.setAttribute('aria-label', t('nav.page', { n: d.labels[n - 1], total: d.pdf.numPages }))
    d.pages.push({ n, box, w: size.width, h: size.height, known: n === 1 })
    d.panes.append(box)
  }
  sizeSourcePages(d)
  for (const p of d.pages) d.observer.observe(p.box)
  let last = d.panes.clientWidth, timer = 0
  d.resize = new ResizeObserver(() => { // the pages follow at once, stretched; sharp again when the width rests
    const width = d.panes.clientWidth
    if (!width || width === last) return placeSourceCard()
    last = width
    hideSourceBar()
    keepSourceView(d, 0)
    clearTimeout(timer)
    timer = setTimeout(() => { if (!d.closed) for (const p of d.pages) if (p.near) renderSourcePage(d, p) }, 150)
  })
  d.resize.observe(d.panes)
  paintSourcePager(d)
}
const srcScale = (d, p) => Math.min((Math.max(80, d.panes.clientWidth) - uiPx(24)) / p.w, 2) * d.zoom
const srcWhole = size => Math.round(size * (devicePixelRatio || 1)) / (devicePixelRatio || 1) // full screen pixels: a page stretched by half of one looks blurred
function sizeSourcePages(d) {
  for (const p of d.pages) { const s = srcScale(d, p); p.scale = s; p.box.style.width = srcWhole(p.w * s) + 'px'; p.box.style.height = srcWhole(p.h * s) + 'px'; p.box.querySelector('.textLayer')?.style.setProperty('--scale-factor', s) }
}
function keepSourcePlace(d, line, change) { // the text at this height of the view stays there while the pages change size
  const { panes } = d, top = panes.scrollTop, p = d.pages.findLast(p => p.box.offsetTop <= top + line) || d.pages[0]
  const part = (top + line - p.box.offsetTop) / p.box.offsetHeight, across = (panes.scrollLeft + panes.clientWidth / 2) / panes.scrollWidth
  change()
  panes.scrollTop = top && p.box.offsetTop + part * p.box.offsetHeight - line
  panes.scrollLeft = across * panes.scrollWidth - panes.clientWidth / 2
}
function keepSourceView(d, line) { // and the highlight whose card is open stays wholly in view
  const id = srcCard?.d === d && srcCard.id, view = d.panes.getBoundingClientRect(), seen = id && srcInksOf(d, id).some(r => r.bottom > view.top && r.top < view.bottom)
  keepSourcePlace(d, line, () => sizeSourcePages(d))
  if (seen) showWholeMark(d, id)
  placeSourceCard()
}
const srcSelected = p => { const sel = getSelection(); return !sel.isCollapsed && sel.getRangeAt(0).intersectsNode(p.box) } // its text must stay while it is being picked
function dropSourcePage(p) { p.render?.cancel(); p.text?.cancel(); p.render = p.text = p.drawn = null; p.divs = p.ink = null; delete p.box.dataset.ready; p.box.replaceChildren() }
function setSourceZoom(d, z) {
  if (!d.pages.length) return
  d.zoom = Math.min(5, Math.max(.4, z))
  hideSourceBar()
  keepSourceView(d, d.panes.clientHeight / 2)
  d.fit.textContent = Math.round(d.zoom * 100) + '%'
  paintSourcePager(d)
  for (const p of d.pages) if (p.near) renderSourcePage(d, p)
}

async function sourcePageText(d, p) { // the page's text pieces; offsets of highlights count through them in this order
  p.reading ||= d.pdf.getPage(p.n).then(async page => {
    p.page = page
    p.content = await page.getTextContent()
    p.items = p.content.items.filter(i => i.str !== undefined)
    p.starts = []
    p.string = p.items.reduce((s, i) => { p.starts.push(s.length); return s + i.str }, '')
    p.lines = p.items.map(i => i.str + (i.hasEOL ? '\n' : '')).join('')
  })
  await p.reading
}
function renderSourcePage(d, p) { // resolves once the page is there, also for the second one who asks
  if (p.drawn !== p.scale) p.work = drawSourcePage(d, p)
  return p.work
}
async function drawSourcePage(d, p) {
  const scale = p.scale
  p.render?.cancel(); p.text?.cancel()
  p.drawn = scale
  try {
    await sourcePageText(d, p)
    if (d.closed || p.drawn !== scale) return
    if (!p.known) { // pages of another size than the first one
      p.known = true
      const real = p.page.getViewport({ scale: 1 })
      if (Math.abs(real.width - p.w) > 1 || Math.abs(real.height - p.h) > 1) { p.w = real.width; p.h = real.height; p.drawn = null; keepSourceView(d, 0); return renderSourcePage(d, p) }
    }
    const viewport = p.page.getViewport({ scale }), ratio = Math.min((devicePixelRatio || 1) < 2 ? 2 * (devicePixelRatio || 1) : 2, Math.sqrt(12e6 / (viewport.width * viewport.height))) // twice as fine on a coarse screen, else small letters clot; a zoomed page must not eat a phone's memory
    const canvas = el('canvas'), ink = el('div', 'srcInk'), layer = el('div', 'textLayer'), end = el('div', 'endOfContent')
    canvas.width = Math.round(srcWhole(viewport.width) * ratio); canvas.height = Math.round(srcWhole(viewport.height) * ratio)
    p.render = p.page.render({ canvasContext: canvas.getContext('2d'), viewport, transform: [canvas.width / viewport.width, 0, 0, canvas.height / viewport.height, 0, 0] })
    await p.render.promise
    layer.style.setProperty('--scale-factor', scale)
    const divs = []
    p.text = pdfjsLib.renderTextLayer({ textContentSource: p.content, container: layer, viewport, textDivs: divs })
    await p.text.promise
    if (d.closed || p.drawn !== scale) return
    layer.append(end)
    layer.onpointerdown = () => { end.classList.add('active'); addEventListener('pointerup', () => end.classList.remove('active'), { once: true }) } // a drag past the last word keeps the selection
    p.divs = divs; p.ink = ink
    p.box.replaceChildren(canvas, ink, layer)
    p.box.dataset.ready = '1'
    paintPageMarks(d, p)
  } catch (e) {
    if (p.drawn === scale) p.drawn = null
    if (!d.closed && !/cancel/i.test(e.name + e.message)) console.warn('source-page', e)
  }
}

function sourcePageAt(d) { // the page that fills the reading line, a third down
  const line = d.panes.scrollTop + d.panes.clientHeight / 3
  let n = 1
  for (const p of d.pages) { if (p.box.offsetTop > line) break; n = p.n }
  return n
}
function paintSourcePager(d, force) {
  if (!d.pages.length || srcFile.hidden) return
  if (force || document.activeElement !== d.pageField) d.pageField.value = d.labels[sourcePageAt(d) - 1]
  const last = d.labels.at(-1)
  d.total.textContent = '/ ' + last; d.size ||= d.labels.reduce((n, l) => Math.max(n, l.length), 1); d.pageField.style.width = `calc(${d.size}ch + 2px)`
  const page = sourcePageAt(d)
  srcSeen.set(d.id, { page, zoom: d.zoom, label: d.labels[page - 1], last, size: d.size })
}
function goSourcePage(d, wanted, offset = 0) { // wanted: a page as printed, or its number counted from 1; offset: a line on it
  const n = typeof wanted === 'number' ? wanted : srcPageOf(d.labels, wanted), p = d.pages[n - 1]
  if (!p) return false
  d.panes.scrollTop = p.box.offsetTop + (offset ? offset - d.panes.clientHeight / 3 : -8)
  paintSourcePager(d, true)
  return true
}
function srcTryJump() {
  const d = srcDoc
  if (!srcJump || !d?.pages.length || srcJump.id !== d.id || srcFile.hidden) return
  const jump = srcJump
  srcJump = null
  const mark = jump.mark && srcMarksOf(d).find(m => m.id === jump.mark)
  if (mark) goSourceMark(d, mark, jump.edit).catch(e => toast(e.message))
  else if (jump.label) goSourcePage(d, jump.label)
}

function sourceTabMenu(id, icons = false) { // a tab has none, like the menus of other tabs
  const pdf = srcPdf(id), entry = srcEntries ? srcEntryOf(srcEntries, id) : srcDoc?.id === id && srcDoc.entry
  return pdf ? srcMenuItems(entry || null, pdf).map(({ icon, ...item }) => icons ? { icon, ...item } : item) : []
}
async function assignSourcePdf(pdf, entry) {
  try {
    await api('PATCH', srcUrl(pdf.id), srcFacts(entry))
    await loadSourcePdfs()
    paintSources(true)
  } catch (e) { toast(e.status === 409 ? t('sources.hasPdf') : srcPdfError(e)) }
}
function downloadSourcePdf(id) {
  const a = el('a')
  a.href = srcUrl(id, '/pdf'); a.download = srcTabName(id).replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 120) + '.pdf'
  document.body.append(a); a.click(); a.remove()
}
