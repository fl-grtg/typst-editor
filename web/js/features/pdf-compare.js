// Version changes recreate the comparison. Wait for headers before aborting a stale
// download: disconnecting earlier doesn't release the server's per-user compile lock.
let pdfCompile = Promise.resolve()
async function comparisonRequest(url, job) {
  const request = pdfCompile.then(async () => {
    if (job.cancelled) return
    const controller = new AbortController()
    const response = await fetch(url, { signal: controller.signal })
    job.controller = controller
    if (job.cancelled) controller.abort()
    return response
  })
  pdfCompile = request.then(() => {}, () => {})
  const response = await request
  if (job.cancelled || response.status === 204) return
  if (!response.ok) {
    const detail = (await response.json().catch(() => null))?.detail
    throw Error(detail?.message || (typeof detail === 'string' && detail) || response.statusText || `HTTP ${response.status}`)
  }
  return response.arrayBuffer()
}

function comparePdf(box, url, versions, documents) {
  const side = el('div', 'chgFiles'), docs = el('div', 'pdfDocs'), panes = el('div', 'pdfPanes')
  const bar = el('div', 'pdfPager'), back = icoBtn('ibtn', ICO_PREV), next = icoBtn('ibtn', ICO_NEXT), status = el('span')
  back.setAttribute('aria-label', t('nav.prev')); next.setAttribute('aria-label', t('nav.next'))
  bar.append(back, status, next); side.append(docs, bar); box.replaceChildren(side, panes)
  const selected = box.dataset.doc || docId
  let page = 1, pages = 0, jobs = [], observer
  function destroy() {
    observer?.disconnect()
    panes.onscroll = null
    for (const job of jobs) {
      job.cancelled = true
      job.controller?.abort()
      job.task?.destroy()
    }
    jobs = []
  }
  function updatePager(n) {
    page = n
    back.disabled = n <= 1; next.disabled = n >= pages
    status.textContent = t('nav.page', { n, total: pages })
    bar.hidden = pages < 2
  }
  async function renderPage(side, pdf, n) {
    const canvas = el('canvas')
    side.replaceChildren(canvas)
    try {
      const p = await pdf.getPage(n)
      if (!canvas.isConnected) return
      const size = p.getViewport({ scale: 1 })
      side.style.aspectRatio = `${size.width} / ${size.height}`
      const viewport = p.getViewport({ scale: Math.min(2, 2000 / Math.max(size.width, size.height)) })
      canvas.width = viewport.width; canvas.height = viewport.height
      const render = p.render({ canvasContext: canvas.getContext('2d'), viewport })
      side.cancel = () => render.cancel()
      await render.promise
      canvas.dataset.rendered = ''
    } catch (e) {
      if (canvas.isConnected) canvas.replaceWith(el('p', null, e.message))
    }
  }
  function showPages() {
    // Keep the full scroll range, but only allocate canvases near the viewport.
    observer = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!target.isConnected) continue
        if (isIntersecting) renderPage(target, jobs[target.dataset.side].pdf, Number(target.dataset.page))
        else {
          target.cancel?.()
          target.cancel = null
          target.replaceChildren()
        }
      }
    }, { root: panes, rootMargin: '600px 0px' })
    panes.replaceChildren()
    for (let n = 1; n <= pages; n++) {
      const pair = el('div', 'pdfPair')
      for (const [i, job] of jobs.entries()) {
        const side = el('section')
        side.setAttribute('aria-label', versions[i].selectedOptions[0].text + ' · ' + t('nav.page', { n, total: pages }))
        if (!job.pdf || n > job.pdf.numPages) side.append(el('p', null, job.error || t('nav.absent')))
        else {
          side.dataset.side = i; side.dataset.page = n
          observer.observe(side)
        }
        pair.append(side)
      }
      panes.append(pair)
    }
    panes.scrollTop = 0
    updatePager(1)
    panes.onscroll = () => {
      const rows = panes.children, top = panes.scrollTop + panes.firstChild.offsetTop + 1
      let n = page
      while (n < pages && rows[n].offsetTop <= top) n++
      while (n > 1 && rows[n - 1].offsetTop > top) n--
      if (panes.scrollTop && panes.scrollTop + panes.clientHeight >= panes.scrollHeight - 1) n = pages
      if (n !== page) updatePager(n)
    }
  }
  function jump(n) {
    panes.scrollTop = panes.children[n - 1].offsetTop - panes.firstChild.offsetTop
    updatePager(n)
  }
  for (const [key, title] of Object.entries(documents)) {
    const button = el('button', 'chgItem')
    button.append(navGlyph(navIcons.document), el('span', 'nm', title))
    button.title = title; button.value = key
    button.onclick = () => load(key)
    docs.append(button)
  }
  async function load(key) {
    destroy()
    box.dataset.doc = key
    for (const button of docs.children) button.setAttribute('aria-pressed', String(button.value === key))
    bar.hidden = true
    const loading = el('div', 'pdfPair')
    loading.append(...versions.map(() => el('div', 'pdfLoading', t('nav.rendering'))))
    panes.replaceChildren(loading)
    for (const version of versions) {
      const job = {}
      jobs.push(job)
      try {
        const data = await comparisonRequest(`${url}/${version.value}/pdf/${key}`, job)
        if (data && !job.cancelled) {
          job.task = pdfjsLib.getDocument({ data })
          job.pdf = await job.task.promise
        }
      } catch (e) { job.error = e.message }
      if (job.cancelled) return
    }
    pages = Math.max(1, ...jobs.map(job => job.pdf?.numPages || 0))
    showPages()
  }
  back.onclick = () => jump(page - 1); next.onclick = () => jump(page + 1)
  bar.hidden = true
  if (docs.childElementCount) load(documents[selected] ? selected : docs.firstChild.value)
  else panes.append(el('div', 'chgEmpty', t('docs.noDocs')))
  return { destroy }
}
