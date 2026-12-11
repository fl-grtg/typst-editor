function comparePdf(body, url, versions, documents) {
  const box = el('div', 'pdfCompare'), bar = el('div', 'navFields'), panes = el('div', 'pdfPanes')
  const select = el('select'), back = el('button', 'btn', '‹'), next = el('button', 'btn', '›'), status = el('span')
  select.setAttribute('aria-label', t('menu.whatDocument'))
  for (const [id, title] of Object.entries(documents)) select.add(new Option(title, id))
  if (documents[docId]) select.value = docId
  bar.append(select, back, status, next); box.append(bar, panes); body.replaceChildren(box)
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
    const views = jobs.map((job, i) => {
      const side = el('section'), label = versions[i].selectedOptions[0].text
      side.append(el('strong', null, label))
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
  async function load() {
    destroy()
    const id = generation
    back.disabled = next.disabled = true; status.textContent = '…'; panes.replaceChildren()
    if (!select.value) { status.textContent = t('docs.noDocs'); return }
    // The server serializes exports per user. Don't race the second compile against the first.
    for (const version of versions) {
      const job = { destroy: () => job.task?.destroy() }
      jobs.push(job)
      try {
        const response = await fetch(`${url}/${version.value}/pdf/${select.value}`)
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
  select.onchange = load
  back.onclick = () => show(page - 1); next.onclick = () => show(page + 1)
  load()
  return { destroy }
}
