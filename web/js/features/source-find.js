// Paper search by topic: the Sources panel and a tab of the cite picker share this pane.
function paperBy(paper) { // Kim et al. 2021
  const names = paper.authors.map(n => n.includes(',') ? n.split(',')[0] : n.split(/\s+/).at(-1))
  return [names.length > 2 || paper.more_authors ? t('sources.etAl', { name: names[0] }) : names.join(' & '), paper.year].filter(Boolean).join(' ')
}
function paperEntry(entries, paper) { // the project entry of a found paper
  const doi = zoteroNormDoi(paper.doi), title = zoteroNorm(paper.title)
  const arxiv = citeArxiv({ doi: paper.doi })
  return entries.find(e => doi && doi === zoteroNormDoi(e.doi) || arxiv && arxiv === citeArxiv(e)) ||
    entries.find(e => !(doi && e.doi) && title && title === zoteroNorm(e.title) && (!paper.year || !e.year || e.year.includes(paper.year))) || null
}
const PAPER_KINDS = { article: 'sources.kindArticle', review: 'sources.kindReview', preprint: 'sources.kindPreprint', book: 'sources.kindBook', 'book-chapter': 'sources.kindChapter', dissertation: 'sources.kindThesis', report: 'sources.kindReport' }
const PAPER_SORTS = { '': 'sources.sortBest', cited: 'sources.sortCited', new: 'sources.sortNew' }
const PAPER_LANGS = ['en', 'de', 'fr', 'es', 'it', 'nl', 'pl', 'pt', 'zh', 'ja']
const paperNumber = n => n.toLocaleString(document.documentElement.lang || undefined)
const paperLang = code => new Intl.DisplayNames([document.documentElement.lang || 'en'], { type: 'language' }).of(code)
const paperNarrowed = f => !!(f.from || f.to || f.kinds?.length || f.author || f.cited || f.lang || f.titleOnly || f.free)
const paperAsk = f => new URLSearchParams(Object.entries({ q: f.q, year_from: f.from, year_to: f.to, type: f.kinds?.join(','), author: f.author, cited: f.cited, language: f.lang, title: f.titleOnly, free: f.free, sort: f.sort }).filter(([, v]) => v))

// The funnel beside the field, as in the side panels, with everything that narrows or sorts. A finished change searches again.
function mountPaperFilters(state, changed) {
  const button = icoBtn('paperTune', '<svg class="funnel" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h12l-4.5 5.4V13l-3 1.5V8.4L2 3z"/></svg>')
  const pop = el('aside', 'panelMenu'), box = el('div', 'panelOptions'), none = el('div', 'histEmpty', t('sources.noOptions')), parts = [], paints = []
  const paint = () => {
    for (const run of paints) run()
    const on = paperNarrowed(state) || !!state.sort
    frame.reset.disabled = !on; button.classList.toggle('has-filters', on)
  }
  const done = () => { paint(); changed() }
  const part = (name, ...rows) => { // rows: [what the search field finds, node]
    const group = el('div', 'paperPart')
    group.setAttribute('role', 'group'); group.setAttribute('aria-label', t(name))
    group.append(el('div', 'mh', t(name)), ...rows.map(r => r[1])); box.append(group); parts.push({ group, name: t(name).toLowerCase(), rows })
  }
  const field = (key, name, hint, number = true) => { // key: in state
    const inp = el('input')
    inp.type = number ? 'number' : 'text'; inp.placeholder = t(hint); inp.setAttribute('aria-label', t(name) + (hint === name ? '' : ': ' + inp.placeholder))
    if (number) inp.min = 0; else inp.maxLength = 100
    inp.onchange = () => {
      const value = number ? Math.max(0, Math.min(key === 'cited' ? 1e7 : 2200, Math.floor(+inp.value) || 0)) : inp.value.trim()
      if (value !== (state[key] || (number ? 0 : ''))) { state[key] = value; done() }
    }
    paints.push(() => { inp.value = state[key] || '' })
    return inp
  }
  const fields = (...inputs) => { const r = el('div', 'sideSearch'); r.append(...inputs); return ['', r] }
  const option = (label, on, pick, hint = '') => {
    const b = filterOption(el('span', 'reviewName', label))
    if (hint) b.title = t(hint)
    b.onclick = () => { pick(!on()); done() }
    paints.push(() => b.setAttribute('aria-pressed', String(on())))
    return [label.toLowerCase(), b]
  }
  part('sources.sort', ...Object.entries(PAPER_SORTS).map(([value, label]) => option(t(label), () => (state.sort || '') === value, () => { state.sort = value })))
  part('sources.year', fields(field('from', 'sources.year', 'sources.fromYear'), field('to', 'sources.year', 'sources.toYear')))
  part('sources.author', fields(field('author', 'sources.author', 'sources.authorPh', false)))
  part('sources.content', option(t('sources.titleOnly'), () => !!state.titleOnly, on => { state.titleOnly = on }, 'sources.titleOnlyHint'), option(t('sources.onlyFree'), () => !!state.free, on => { state.free = on }, 'sources.onlyFreeHint'))
  part('sources.kind', ...Object.entries(PAPER_KINDS).map(([kind, label]) => option(t(label), () => !!state.kinds?.includes(kind), on => { state.kinds = Object.keys(PAPER_KINDS).filter(k => k === kind ? on : state.kinds?.includes(k)) })))
  part('sources.citations', fields(field('cited', 'sources.citations', 'sources.leastPh')))
  part('sources.language', ...PAPER_LANGS.map(code => option(paperLang(code), () => state.lang === code, on => { state.lang = on ? code : '' })))
  box.append(none); pop.append(box)
  pop.popover = 'auto'; pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', t('docs.sfTitle'))
  button.type = 'button'; button.title = t('docs.sfTitle'); button.setAttribute('aria-label', button.title); button.setAttribute('aria-haspopup', 'dialog'); button.setAttribute('aria-expanded', 'false')
  button.popoverTargetElement = pop
  const frame = filterMenu(pop, button, 'sources.findFilter', {
    render: q => {
      for (const { group, name, rows } of parts) {
        const all = name.includes(q)
        for (const [words, row] of rows) row.hidden = !all && !(words && words.includes(q))
        group.hidden = rows.every(r => r[1].hidden)
      }
      none.hidden = parts.some(p => !p.group.hidden)
    },
    clearAll: () => { Object.assign(state, { from: 0, to: 0, kinds: [], author: '', cited: 0, lang: '', titleOnly: false, free: false, sort: '' }); done() },
  })
  paint()
  return { button, pop }
}

// entries(): of the project's .bib files, fresh. add(paper) and cite(entry) may reject: the message lands at the paper.
// Without cite the pane stays open and add() shows the paper elsewhere at once; coming(paper): it is still on its way.
function mountPaperFind(pane, { state, entries, controls, canAdd, coming = () => false, add, cite, upload }) {
  pane.replaceChildren()
  pane.classList.add('paperPane')
  const form = el('form', 'paperHead'), inp = el('input'), total = el('span', 'paperTotal'), out = el('div', 'paperList'), foot = el('div', 'paperFoot'), wrong = el('span', 'zoteroErr'), pick = el('button', 'btn')
  inp.type = 'search'; inp.value = state.q || ''; inp.placeholder = t('sources.findPh'); inp.maxLength = 300; inp.autocomplete = 'off'; inp.enterKeyHint = 'search'
  inp.setAttribute('aria-label', inp.placeholder)
  const filters = mountPaperFilters(state, () => { if (state.papers || inp.value.trim() || state.author) start() })
  form.append(navGlyph(navIcons.search), inp, filters.button)
  out.setAttribute('aria-live', 'polite'); total.setAttribute('role', 'status')
  const first = el('div', 'paperStart') // before the first search: only the field, and a place for a PDF one already has
  first.append(el('span', null, t('sources.findPrivacy')))
  if (upload) {
    const drop = el('button', 'galDrop'), info = el('span', 'galInfo'), icon = el('span', 'galIco')
    drop.type = 'button'; drop.onclick = () => upload(); icon.innerHTML = welcomeIcon(wIco('upload'), 20)
    info.append(el('b', null, t('sources.uploadPdf')), el('span', null, t('sources.dropPdf')))
    drop.append(icon, info); first.append(drop)
    pane.ondragover = e => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy' } }
    pane.ondrop = e => { if (e.dataTransfer?.files.length) { e.preventDefault(); e.stopPropagation(); upload([...e.dataTransfer.files]) } }
  }
  pick.type = 'button'; pick.classList.add('primary')
  if (controls) foot.append(controls)
  wrong.setAttribute('role', 'alert'); foot.append(total, wrong)
  foot.append(pick)
  pane.append(form, first, out, foot, filters.pop)

  let known = [], seq = 0, asking = '', failed = null, moved = false, typing = false, timer = 0 // typing: this search came by itself, so Enter does not take its only paper yet
  const paperOf = id => state.papers?.find(p => p.id === id), cardOf = id => [...out.querySelectorAll('.paperCard')].find(card => card.dataset.id === id)
  const act = paper => { // what the button does with it now: { label, run }
    const entry = paperEntry(known, paper)
    if (cite && entry) return { label: t('sources.cite'), run: () => cite(entry) }
    if (entry || coming(paper)) return { label: t('sources.inProject') }
    return canAdd() ? { label: t(cite ? 'sources.addCite' : 'sources.addSource'), run: () => cite ? add(paper).then(refresh) : add(paper) } : null
  }
  const paintPick = () => {
    const paper = paperOf(state.open), action = paper && act(paper)
    pick.textContent = action?.label || t(cite ? 'sources.addCite' : 'sources.addSource')
    pick.disabled = !action?.run || !!state.picking
    wrong.textContent = failed && failed.id === state.open ? failed.text : ''
  }
  const run = async paper => {
    const action = act(paper)
    if (!action?.run || state.picking) return
    failed = null
    if (cite) { state.picking = true; state.setPicking?.(true) }
    try { const work = action.run(); paint(); await work } catch (e) { failed = { id: paper.id, text: e.shown || citeLookupError(e) } } finally {
      if (cite) { state.picking = false; state.setPicking?.(false) }
      if (pane.isConnected) { if (!cite) await refresh().catch(() => {}); paint() }
    }
  }
  pick.onclick = () => { const paper = paperOf(state.open); if (paper) run(paper) }
  const detail = paper => {
    const box = el('div', 'paperDetail')
    box.append(el('div', null, [paper.authors.join(', ') + (paper.more_authors ? ' …' : ''), PAPER_KINDS[paper.type] && t(PAPER_KINDS[paper.type])].filter(Boolean).join(' · ')))
    if (paper.doi) {
      const link = el('a', null, paper.doi)
      link.href = 'https://doi.org/' + encodeURI(paper.doi); link.target = '_blank'; link.rel = 'noopener noreferrer'
      box.append(link)
    }
    if (paper.abstract) {
      const text = el('p', 'paperAbstract', paper.abstract), more = el('button', 'paperClear', t('sources.more'))
      more.type = 'button'; more.onclick = () => { text.classList.add('all'); more.remove() }
      box.append(text, more)
      requestAnimationFrame(() => { if (text.scrollHeight <= text.clientHeight + 1) more.remove() })
    }
    return box
  }
  const select = (id, scroll = false) => { // the one that was clicked stays under the pointer
    const shown = !scroll && cardOf(id || state.open), before = shown && shown.offsetTop - out.scrollTop
    state.open = id
    for (const card of out.querySelectorAll('.paperCard')) {
      const on = card.dataset.id === id
      card.classList.toggle('on', on); card.firstChild.setAttribute('aria-expanded', String(on))
      card.querySelector('.paperDetail')?.remove()
      if (on) card.firstChild.after(detail(paperOf(id)))
      if (on && scroll) card.scrollIntoView({ block: 'nearest' })
    }
    if (shown) out.scrollTop = shown.offsetTop - before
    paintPick()
  }
  const card = paper => {
    const box = el('article', 'paperCard'), text = el('div', 'paperText'), action = act(paper), title = el('div', 'paperTitle')
    box.dataset.id = paper.id
    title.append(el('span', null, paper.title))
    if (action && !action.run || cite && paperEntry(known, paper)) { const has = el('span', 'paperHas'); has.innerHTML = ICO_CHECK; has.title = t('sources.inProject'); has.append(has.title); title.append(has) }
    text.append(title, el('div', 'paperMeta', [paperBy(paper), paper.cited > 1 && t('sources.citedBy', { n: paperNumber(paper.cited) }), paper.free_pdf && t('sources.freePdf'), paper.container].filter(Boolean).join(' · ')))
    const open = () => { if (!getSelection().isCollapsed) return; moved = true; select(state.open === paper.id ? '' : paper.id) }
    text.addEventListener('keydown', e => { // Enter opens it and then takes it; the space bar folds it again
      if (e.key !== 'Enter' || state.open !== paper.id) return
      e.preventDefault(); e.stopImmediatePropagation(); run(paper)
    }, true)
    text.onclick = open; kb(text, open)
    box.append(text)
    return box
  }
  const idle = text => { const box = el('div', 'paperIdle'); box.append(navGlyph(navIcons.search), el('span', null, text)); return box }
  const busy = on => { pane.classList.toggle('busy', on); out.setAttribute('aria-busy', String(on)) } // the glass in the field circles, the list waits
  const waiting = () => { // rows as they will look
    const box = el('div', 'paperWait')
    box.append(el('span', 'sr-only', t('sources.searching')), ...Array.from({ length: 7 }, () => { const row = el('div', 'paperGhost'); row.setAttribute('aria-hidden', 'true'); row.append(el('i'), el('i')); return row }))
    return box
  }
  const paint = () => {
    const papers = state.papers, held = out.contains(document.activeElement) && document.activeElement.closest('.paperCard')?.dataset.id, top = out.scrollTop
    busy(false); out.classList.toggle('empty', !papers?.length)
    total.textContent = papers?.length ? t(state.total === 1 ? 'sources.oneHit' : 'sources.hits', { n: paperNumber(state.total || papers.length) }) : ''
    pane.classList.toggle('fresh', !papers)
    if (!papers) { paintPick(); return out.replaceChildren() }
    out.replaceChildren(...papers.map(card))
    if (!papers.length) out.append(idle(t('sources.noPapers')))
    if (state.more) {
      const more = el('button', 'btn paperMore', t('sources.more'))
      more.type = 'button'; more.onclick = () => search(state.page + 1, more)
      out.append(more)
    }
    select(paperOf(state.open) ? state.open : '')
    out.scrollTop = top
    if (held) cardOf(held)?.firstChild.focus({ preventScroll: true })
  }
  const refresh = async () => { known = await entries(); if (pane.contains(out)) paint() }
  const search = async (page, button = null) => {
    const ask = paperAsk(state)
    ask.set('page', page)
    if (asking === String(ask)) return
    const my = ++seq
    asking = String(ask); pane.classList.remove('fresh'); busy(true); out.querySelector('.citeNote')?.remove()
    if (button) button.disabled = true
    if (page === 1 && !state.papers?.length) { out.classList.remove('empty'); out.replaceChildren(waiting()) }
    try {
      const [found, now] = await Promise.all([api('GET', '/api/papers/search?' + ask), entries()])
      if (my !== seq) return
      known = now
      const shown = page === 1 ? [] : state.papers
      if (page === 1) { moved = !typing && found.papers.length === 1; state.open = found.papers.length === 1 ? found.papers[0].id : ''; out.scrollTop = 0; state.asked = state.q }
      Object.assign(state, { page, more: found.more, total: found.total, papers: [...shown, ...found.papers.filter(p => !shown.some(x => x.id === p.id))] })
      paint()
    } catch (e) {
      if (my !== seq) return
      const note = el('div', 'citeNote'), again = el('button', 'btn', t('common.retry'))
      again.type = 'button'; again.onclick = () => { note.remove(); search(page) }
      note.append(el('span', 'zoteroErr', e.detail?.code === 'invalid' ? t('sources.findPh') : citeLookupError(e)), again)
      busy(false)
      if (page > 1) out.append(note)
      else if (state.papers?.length) { out.prepend(note); out.scrollTop = 0 } else { state.papers = null; paint(); pane.classList.remove('fresh'); out.replaceChildren(note) }
    } finally { if (button) button.disabled = false; if (my === seq) asking = '' }
  }
  const start = (live = false) => {
    clearTimeout(timer); typing = live; failed = null
    state.q = inp.value.trim()
    if (state.q || state.author) return search(1)
    ++seq; asking = ''; state.papers = state.asked = null; paint(); if (!live) inp.focus()
  }
  form.onsubmit = e => { // a paper chosen with the arrow keys is taken, else it searches
    e.preventDefault()
    const same = state.asked === inp.value.trim(), chosen = moved && same && paperOf(state.open)
    if (chosen) run(chosen); else if (same && !asking && state.papers?.length === 1) { moved = true } else start()
  }
  inp.oninput = e => { // searches when the typing rests; a number is only looked up when it is whole: pasted, or with Enter
    state.q = inp.value; moved = false
    clearTimeout(timer)
    const q = inp.value.trim()
    if (!q || e.inputType === 'insertFromPaste') return start(!q)
    if (q.length > 2 && !/^(https?:|www\.|doi|arxiv|10\.|[\d\s-]+x?$)/i.test(q)) timer = setTimeout(() => { if (pane.isConnected && q !== state.asked) start(true) }, 500)
  }
  pane.addEventListener('keydown', e => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key], papers = state.papers
    if (!step || !papers?.length || e.target !== inp && !out.contains(e.target)) return
    e.preventDefault()
    moved = true
    select(papers[Math.max(0, Math.min(papers.length - 1, papers.findIndex(p => p.id === state.open) + step))].id, true)
    if (e.target !== inp) cardOf(state.open).firstChild.focus({ preventScroll: true })
  })
  paint()
  if (state.papers) refresh().catch(() => {})
  return { focus: () => { inp.focus(); inp.select() }, start, refresh }
}
function mountCitePickerFind(pane, { state, isCurrent, isDismissed, close, insertKey }) {
  const target = citeTargetSelect(state)
  mountPaperFind(pane, {
    state, controls: target.controls, canAdd: () => true,
    entries: async () => { const list = await srcProjectEntries(); target.paintFiles(); return list },
    cite: async entry => { close(); await insertKey(entry.key, entry.path) },
    add: async paper => {
      if (!isCurrent()) return close()
      const res = await citeAdd(paper.id, state.bibPath)
      if (isDismissed()) return // closed while it was saved: the entry stays, the text is left alone
      close()
      await insertKey(res.key, res.bib_path, res.message)
      if (paper.free_pdf) fetchFoundPdf(paper, res.key).catch(e => toast(e.message))
    },
  }).focus()
}
