// Paper search by topic: the "Find" view of the Sources panel and a tab of the cite picker share this pane.
function paperEntry(entries, paper) { // the project entry of a found paper
  const doi = zoteroNormDoi(paper.doi), title = zoteroNorm(paper.title)
  const arxiv = citeArxiv({ doi: paper.doi })
  return entries.find(e => doi && doi === zoteroNormDoi(e.doi) || arxiv && arxiv === citeArxiv(e)) ||
    entries.find(e => !(doi && e.doi) && title && title === zoteroNorm(e.title) && (!paper.year || !e.year || e.year.includes(paper.year))) || null
}
// entries(): of the project's .bib files, fresh. add(paper, cite) and cite(entry) may reject: the message lands on the card.
function mountPaperFind(pane, { state, entries, controls, canAdd, add, cite, getPdf, hasPdf }) {
  pane.replaceChildren()
  const form = el('form', 'citeLookup'), inp = el('input', 'citeSearch'), go = el('button', 'btn', t('sources.search'))
  inp.type = 'search'; inp.value = state.q || ''; inp.placeholder = t('sources.findPh'); inp.maxLength = 300; inp.autocomplete = 'off'; inp.enterKeyHint = 'search'
  inp.setAttribute('aria-label', inp.placeholder)
  go.type = 'submit'
  form.append(inp, go)
  const filters = el('div', 'paperFilters'), since = el('input', 'citeSearch'), freeLabel = el('label'), free = el('input'), out = el('div', 'paperList')
  since.type = 'text'; since.inputMode = 'numeric'; since.maxLength = 4; since.placeholder = t('sources.since'); since.setAttribute('aria-label', since.placeholder); since.value = state.since || ''
  free.type = 'checkbox'; free.checked = !!state.free
  freeLabel.append(free, t('sources.freePdf'))
  filters.append(since, freeLabel)
  out.setAttribute('aria-live', 'polite')
  pane.append(form, filters)
  if (controls) pane.append(controls)
  pane.append(out)

  let known = [], seq = 0
  const card = paper => {
    const box = el('article', 'paperCard'), entry = paperEntry(known, paper)
    box.append(el('div', 'paperTitle', paper.title))
    if (paper.authors.length) box.append(el('div', 'paperMeta', paper.authors.join(', ') + (paper.more_authors ? ', …' : '')))
    const facts = [paper.year, paper.container, t('sources.citedBy', { n: paper.cited.toLocaleString(document.documentElement.lang || undefined) })].filter(Boolean)
    box.append(el('div', 'paperMeta', facts.join(' · ')))
    if (paper.abstract) {
      const more = el('details', 'paperAbstract')
      more.append(el('summary', null, t('sources.abstract')), el('p', null, paper.abstract))
      box.append(more)
    }
    const row = el('div', 'paperActions'), run = (button, action) => {
      button.type = 'button'
      button.onclick = async () => {
        if (state.picking) return
        const busy = on => { state.picking = on; state.setPicking?.(on); for (const b of out.querySelectorAll('.paperActions button')) b.disabled = on }
        busy(true)
        box.querySelector('.zoteroErr')?.remove()
        try { await action() } catch (e) { box.append(el('span', 'zoteroErr', e.shown || citeLookupError(e))) } finally { busy(false) }
      }
      row.append(button)
    }
    if (entry) {
      const mark = el('span', 'paperHas')
      mark.innerHTML = ICO_CHECK
      mark.append(t('sources.inProject')); mark.title = '@' + entry.key
      row.prepend(mark)
      if (cite) run(el('button', 'btn', t('sources.cite')), () => cite(entry))
      if (paper.free_pdf && getPdf && !hasPdf(entry)) run(el('button', 'btn', t('sources.getPdf')), () => getPdf(paper, entry).then(refresh))
    } else if (canAdd()) {
      if (!add.citeOnly) run(el('button', 'btn', t('sources.add')), () => add(paper, false).then(refresh))
      if (cite) run(el('button', 'btn', t('sources.addCite')), () => add(paper, true).then(refresh))
    }
    if (paper.free_pdf && !entry) row.append(el('span', 'paperFree', t('sources.freePdf')))
    if (row.childElementCount) box.append(row)
    return box
  }
  const paint = () => {
    const kept = new Set([...out.querySelectorAll('.paperAbstract[open]')].map(d => d.dataset.id))
    if (!state.papers) {
      const hint = el('div', 'citeHint')
      hint.append(el('p', null, t('sources.findHint')), el('p', 'citeFine', t('sources.findPrivacy')))
      return out.replaceChildren(hint)
    }
    out.replaceChildren(...state.papers.map(paper => {
      const box = card(paper), abstract = box.querySelector('.paperAbstract')
      if (abstract) { abstract.dataset.id = paper.id; abstract.open = kept.has(paper.id) }
      return box
    }))
    if (!state.papers.length) out.append(el('div', 'citeEmpty', t('sources.noPapers')))
    if (state.more) {
      const more = el('button', 'btn paperMore', t('sources.more'))
      more.type = 'button'; more.onclick = () => search(state.page + 1, more)
      out.append(more)
    }
  }
  const refresh = async () => { known = await entries(); if (pane.contains(out)) paint() }
  const search = async (page, button = go) => {
    const my = ++seq
    button.disabled = true
    if (page === 1) out.replaceChildren(el('div', 'citeEmpty', t('sources.searching')))
    const ask = new URLSearchParams({ q: state.q, page })
    if (/^\d{4}$/.test(state.since || '')) ask.set('since', state.since)
    if (state.free) ask.set('free', 'true')
    try {
      const [found, now] = await Promise.all([api('GET', '/api/papers/search?' + ask), entries()])
      if (my !== seq) return
      known = now
      const shown = page === 1 ? [] : state.papers
      Object.assign(state, { page, more: found.more, papers: [...shown, ...found.papers.filter(p => !shown.some(x => x.id === p.id))] })
      paint()
    } catch (e) {
      if (my !== seq) return
      const note = el('div', 'citeNote'), again = el('button', 'btn', t('common.retry'))
      again.type = 'button'; again.onclick = () => { note.remove(); search(page) }
      note.append(el('span', 'zoteroErr', e.detail?.code === 'invalid' ? t('sources.findPh') : citeLookupError(e)), again)
      if (page === 1) { state.papers = null; out.replaceChildren(note) } else out.append(note)
    } finally { if (my === seq || button !== go) button.disabled = false; if (my === seq) go.disabled = false }
  }
  const start = () => {
    Object.assign(state, { q: inp.value.trim(), since: since.value.trim(), free: free.checked })
    if (state.q) return search(1)
    ++seq; go.disabled = false; state.papers = null; paint(); inp.focus()
  }
  form.onsubmit = e => { e.preventDefault(); start() }
  since.onchange = free.onchange = () => { if (state.papers && inp.value.trim()) start(); else Object.assign(state, { since: since.value.trim(), free: free.checked }) }
  since.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); start() } }
  inp.oninput = () => { state.q = inp.value }
  paint()
  if (state.papers) refresh().catch(() => {})
  return { focus: () => inp.focus(), refresh }
}
function mountCitePickerFind(pane, { state, isCurrent, isDismissed, close, insertKey }) {
  const target = citeTargetSelect(state)
  mountPaperFind(pane, {
    state, controls: target.controls, canAdd: () => true,
    entries: async () => { const list = await srcProjectEntries(); target.paintFiles(); return list },
    cite: async entry => { close(); await insertKey(entry.key, entry.path) },
    add: Object.assign(async paper => {
      if (!isCurrent()) return close()
      const res = await citeAdd(paper.id, state.bibPath)
      if (isDismissed()) return // closed while it was saved: the entry stays, the text is left alone
      close()
      await insertKey(res.key, res.bib_path, res.message)
    }, { citeOnly: true }),
  }).focus()
}
