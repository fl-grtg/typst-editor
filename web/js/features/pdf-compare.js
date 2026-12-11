function comparePdf(box, url, versions, documents) {
  const side = el('div', 'chgFiles'), docs = el('div', 'pdfDocs'), panes = el('div', 'pdfPanes')
  const bar = el('div', 'pdfPager'), back = icoBtn('ibtn', ICO_PREV), next = icoBtn('ibtn', ICO_NEXT), status = el('span')
  back.setAttribute('aria-label', t('nav.prev')); next.setAttribute('aria-label', t('nav.next'))
  bar.append(back, status, next); side.append(docs, bar); box.replaceChildren(side, panes)
  const selected = box.dataset.doc || docId
  let page = 1, pages = 0, jobs = [], generation = 0
  function destroy() {
    generation++
    for (const job of jobs) job.destroy()
    jobs = []
  }
  function show(n) {
    page = n
    back.disabled = n <= 1; next.disabled = n >= pages
    status.textContent = t('nav.page', { n, total: pages })
    bar.hidden = pages < 2 && jobs.every(job => job.pdf)
    const views = jobs.map((job, i) => {
      const side = el('section'), label = versions[i].selectedOptions[0].text
      side.setAttribute('aria-label', label)
      if (!job.pdf || n > job.pdf.numPages) side.append(el('p', null, job.error || t('nav.absent')))
      else {
        const canvas = el('canvas')
        canvas.setAttribute('aria-label', label)
        side.append(canvas)
        job.pdf.getPage(n).then(p => {
          if (!canvas.isConnected) return
          const size = p.getViewport({ scale: 1 })
          const viewport = p.getViewport({ scale: Math.min(2, 2000 / Math.max(size.width, size.height)) })
          canvas.width = viewport.width; canvas.height = viewport.height
          return p.render({ canvasContext: canvas.getContext('2d'), viewport }).promise
        }).catch(e => canvas.replaceWith(el('p', null, e.message)))
      }
      return side
    })
    panes.replaceChildren(...views); panes.scrollTop = 0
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
    const id = generation
    box.dataset.doc = key
    for (const button of docs.children) button.setAttribute('aria-pressed', String(button.value === key))
    bar.hidden = true
    panes.replaceChildren(...versions.map(() => el('div', 'pdfLoading', t('nav.rendering'))))
    // The server serializes exports per user. Don't race the second compile against the first.
    for (const version of versions) {
      const job = { destroy: () => job.task?.destroy() }
      jobs.push(job)
      try {
        const response = await fetch(`${url}/${version.value}/pdf/${key}`)
        if (!response.ok) throw Error((await response.json()).detail || response.statusText)
        if (response.status !== 204) {
          const data = await response.arrayBuffer()
          if (id !== generation) return
          job.task = pdfjsLib.getDocument({ data })
          job.pdf = await job.task.promise
        }
      } catch (e) { job.error = e.message }
      if (id !== generation) return
    }
    pages = Math.max(1, ...jobs.map(job => job.pdf?.numPages || 0))
    show(1)
  }
  back.onclick = () => show(page - 1); next.onclick = () => show(page + 1)
  bar.hidden = true
  if (docs.childElementCount) load(documents[selected] ? selected : docs.firstChild.value)
  else panes.append(el('div', 'chgEmpty', t('docs.noDocs')))
  return { destroy }
}
