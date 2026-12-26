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
function paperYears({ from, to }) { return from && to ? from === to ? String(from) : from + '–' + to : from ? t('sources.since', { year: from }) : to ? t('sources.until', { year: to }) : '' }
const paperNarrowed = f => !!(f.from || f.to || f.kinds?.length || f.author || f.cited || f.lang || f.titleOnly || f.free)
const paperAsk = f => new URLSearchParams(Object.entries({ q: f.q, year_from: f.from, year_to: f.to, type: f.kinds?.join(','), author: f.author, cited: f.cited, language: f.lang, title: f.titleOnly, free: f.free, sort: f.sort }).filter(([, v]) => v))

// The row of filters. Each opens a small menu; a change counts once that menu closes.
function mountPaperFilters(state, changed) {
  const bar = el('div', 'paperChips'), paints = [], sig = () => paperAsk({ ...state, q: '' }).toString()
  const paint = () => paints.forEach(run => run())
  const done = () => { paint(); changed() }
  const chip = (text, on) => {
    const b = el('button', 'paperChip'), label = el('span')
    b.type = 'button'; b.append(label)
    paints.push(() => { label.textContent = text(); b.classList.toggle('on', on()) })
    return b
  }
  const menu = (name, text, on, fill) => {
    const b = chip(() => text() || t(name), on), pop = el('div', 'panelMenu')
    let before = ''
    b.append(navGlyph(ICO_NEXT)); b.setAttribute('aria-haspopup', 'dialog')
    pop.classList.add('paperPop'); pop.popover = 'auto'; pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', t(name))
    b.popoverTargetElement = pop
    pop.onsubmit = e => { e.preventDefault(); pop.hidePopover() }
    pop.addEventListener('beforetoggle', e => {
      const open = e.newState === 'open', at = b.getBoundingClientRect()
      b.setAttribute('aria-expanded', String(open))
      if (!open) return
      before = sig()
      pop.replaceChildren(...fill(pop))
      pop.style.left = Math.max(8, Math.min(at.left, innerWidth - uiPx(236) - 8)) + 'px'; pop.style.top = at.bottom + uiPx(5) + 'px'
    })
    pop.addEventListener('toggle', e => {
      if (e.newState === 'open') return (pop.querySelector('input') || pop.querySelector('[aria-pressed="true"]') || pop.querySelector('button')).focus()
      if (sig() !== before) done()
    })
    bar.append(b, pop)
    return b
  }
  const option = (label, on, run) => {
    const b = el('button', 'reviewOption'), check = el('span', 'reviewCheck')
    b.type = 'button'; check.innerHTML = ICO_CHECK
    b.append(el('span', 'reviewName', label), check)
    b.setAttribute('aria-pressed', String(on)); b.onclick = () => run(b)
    return b
  }
  const single = (pop, rows, now, set) => rows.map(([value, label]) => option(label, value === now, () => { set(value); pop.hidePopover() }))
  const field = (label, value, set, number = true) => {
    const inp = el('input')
    inp.type = number ? 'number' : 'text'; inp.value = value || ''; inp.placeholder = label; inp.setAttribute('aria-label', label)
    if (number) inp.min = 0; else inp.maxLength = 100
    inp.oninput = () => set(number ? Math.max(0, Math.min(1e7, Math.floor(+inp.value) || 0)) : inp.value.trim())
    return inp
  }
  const fields = (...inputs) => { const form = el('form', 'paperFields'); form.append(...inputs); if (inputs.length > 1) inputs[0].after(el('span', null, '–')); const go = el('button'); go.hidden = true; form.append(go); return form }
  const thisYear = new Date().getFullYear()

  menu('sources.year', () => paperYears(state), () => !!(state.from || state.to), pop => {
    const set = (from, to) => { state.from = from; state.to = to }
    return [...single(pop, [[0, t('sources.anyYear')], ...[2, 5, 10].map(n => [thisYear - n, t('sources.lastYears', { n })])], state.to ? -1 : state.from || 0, year => set(year, 0)),
      fields(field(t('sources.fromYear'), state.from, v => { state.from = Math.min(v, 2200) }), field(t('sources.toYear'), state.to, v => { state.to = Math.min(v, 2200) }))]
  })
  menu('sources.kind', () => state.kinds?.length ? t(PAPER_KINDS[state.kinds[0]]) + (state.kinds.length > 1 ? ' +' + (state.kinds.length - 1) : '') : '', () => !!state.kinds?.length, () => Object.entries(PAPER_KINDS).map(([kind, label]) => option(t(label), !!state.kinds?.includes(kind), b => {
    const on = !state.kinds?.includes(kind)
    state.kinds = Object.keys(PAPER_KINDS).filter(k => k === kind ? on : state.kinds?.includes(k))
    b.setAttribute('aria-pressed', String(on))
  })))
  menu('sources.author', () => state.author, () => !!state.author, () => [fields(field(t('sources.authorPh'), state.author, v => { state.author = v }, false))])
  menu('sources.citations', () => state.cited ? '≥ ' + paperNumber(state.cited) : '', () => !!state.cited, pop => [
    ...single(pop, [[0, t('sources.anyNumber')], ...[10, 100, 1000].map(n => [n, t('sources.atLeast', { n: paperNumber(n) })])], state.cited || 0, n => { state.cited = n }),
    fields(field(t('sources.ownNumber'), state.cited, v => { state.cited = v }))])
  menu('sources.language', () => state.lang && paperLang(state.lang), () => !!state.lang, pop => single(pop, [['', t('sources.anyLanguage')], ...PAPER_LANGS.map(code => [code, paperLang(code)])], state.lang || '', code => { state.lang = code }))
  for (const [name, label, hint] of [['titleOnly', 'sources.titleOnly', 'sources.titleOnlyHint'], ['free', 'sources.onlyFree', 'sources.onlyFreeHint']]) {
    const b = chip(() => t(label), () => !!state[name])
    b.title = t(hint)
    paints.push(() => b.setAttribute('aria-pressed', String(!!state[name])))
    b.onclick = () => { state[name] = !state[name]; done() }
    bar.append(b)
  }
  const clear = el('button', 'paperClear', t('sources.clearFilters'))
  clear.type = 'button'
  clear.onclick = () => { Object.assign(state, { from: 0, to: 0, kinds: [], author: '', cited: 0, lang: '', titleOnly: false, free: false }); done() }
  paints.push(() => { clear.hidden = !paperNarrowed(state) })
  bar.append(clear)
  menu('sources.sort', () => t(PAPER_SORTS[state.sort || '']) || t('sources.sort'), () => false, pop => single(pop, Object.entries(PAPER_SORTS).map(([value, label]) => [value, t(label)]), state.sort || '', value => { state.sort = value })).classList.add('paperSort')
  paint()
  return bar
}

// entries(): of the project's .bib files, fresh. add(paper) and cite(entry) may reject: the message lands at the paper.
// Without cite the pane stays open and add() shows the paper elsewhere at once; coming(paper): it is still on its way.
function mountPaperFind(pane, { state, entries, controls, canAdd, coming = () => false, add, cite }) {
  pane.replaceChildren()
  pane.classList.add('paperPane')
  const form = el('form', 'paperHead'), inp = el('input'), go = icoBtn('srcAct', ICO_NEXT), body = el('div', 'paperBody'), out = el('div', 'paperList'), side = el('div', 'paperSide'), foot = el('div', 'paperFoot'), total = el('span')
  inp.type = 'search'; inp.value = state.q || ''; inp.placeholder = t('sources.findPh'); inp.maxLength = 300; inp.autocomplete = 'off'; inp.enterKeyHint = 'search'
  inp.setAttribute('aria-label', inp.placeholder)
  go.type = 'submit'; go.title = t('sources.search'); go.setAttribute('aria-label', go.title)
  form.append(navGlyph(navIcons.search), inp, go)
  out.setAttribute('aria-live', 'polite'); total.setAttribute('role', 'status')
  body.append(out, side); foot.append(total)
  if (controls) foot.append(controls)
  const filters = mountPaperFilters(state, () => { if (state.papers || inp.value.trim() || state.author) start(); else inp.focus() })
  pane.append(form, filters, body, foot)

  let known = [], seq = 0, wide = null, failed = null, moved = false
  const cardOf = id => [...out.querySelectorAll('.paperCard')].find(card => card.dataset.id === id)
  const act = paper => { // what its buttons do now: { label, icon, run }
    const entry = paperEntry(known, paper), has = entry || coming(paper)
    if (cite && entry) return { label: t('sources.cite'), icon: SRC_QUOTE_ICON, entry, run: () => cite(entry) }
    if (has) return { label: t('sources.inProject'), icon: ICO_CHECK, entry }
    if (!canAdd()) return null
    return { label: t(cite ? 'sources.addCite' : 'sources.add'), icon: ICO_PLUS, run: () => cite ? add(paper).then(refresh) : add(paper) }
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
  const detail = paper => {
    const box = el('div', 'paperDetail'), action = act(paper), row = el('div', 'paperActions'), names = paper.authors.join(', ') + (paper.more_authors ? ' …' : '')
    box.append(el('div', 'paperName', paper.title))
    if (names) box.append(el('div', 'paperNames', names))
    box.append(el('div', 'paperMeta', [paper.container, paper.year, PAPER_KINDS[paper.type] && t(PAPER_KINDS[paper.type]), paper.cited > 0 && t('sources.citedBy', { n: paperNumber(paper.cited) }), paper.free_pdf && t('sources.freePdf')].filter(Boolean).join(' · ')))
    if (action) {
      const b = el('button', 'btn' + (action.run ? ' primary' : ''))
      b.type = 'button'; b.disabled = !action.run || !!state.picking; b.innerHTML = action.icon; b.append(action.label); b.onclick = () => run(paper)
      row.append(b)
    }
    if (paper.doi) {
      const link = el('a', 'btn', 'DOI')
      link.href = 'https://doi.org/' + encodeURI(paper.doi); link.target = '_blank'; link.rel = 'noopener noreferrer'; link.title = paper.doi
      link.append(navGlyph(ICO_LINK)); row.append(link)
    }
    if (row.childElementCount) box.append(row)
    if (failed?.id === paper.id) box.append(el('span', 'zoteroErr', failed.text))
    box.append(el('p', 'paperAbstract', paper.abstract || t('sources.noAbstract')))
    return box
  }
  const select = (id, scroll = false) => {
    state.open = id
    const paper = state.papers?.find(p => p.id === id)
    for (const card of out.querySelectorAll('.paperCard')) {
      const on = card.dataset.id === id
      card.classList.toggle('on', on); card.firstChild.setAttribute(wide ? 'aria-current' : 'aria-expanded', String(on))
      card.querySelector('.paperDetail')?.remove()
      if (on && !wide) card.append(detail(paper))
      if (on && scroll) card.scrollIntoView({ block: 'nearest' })
    }
    side.replaceChildren(...wide && paper ? [detail(paper)] : [])
    side.scrollTop = 0
  }
  const card = paper => {
    const box = el('article', 'paperCard'), text = el('div', 'paperText'), action = act(paper)
    box.dataset.id = paper.id
    text.append(el('div', 'paperTitle', paper.title), el('div', 'paperMeta', [paperBy(paper), paper.cited > 1 && t('sources.citedBy', { n: paperNumber(paper.cited) }), paper.container].filter(Boolean).join(' · ')))
    const open = () => { if (!getSelection().isCollapsed) return; moved = true; select(wide || state.open !== paper.id ? paper.id : '') }
    text.onclick = open; kb(text, open)
    box.append(text)
    if (action) {
      const b = icoBtn('srcAct', action.icon)
      b.type = 'button'; b.classList.add('paperPlus'); b.title = action.label; b.setAttribute('aria-label', action.label); b.disabled = !action.run || !!state.picking
      b.onclick = () => { if (wide) select(paper.id); run(paper) }
      box.append(b)
    }
    if (failed?.id === paper.id && !(state.open === paper.id)) box.append(el('span', 'zoteroErr', failed.text))
    return box
  }
  const paint = () => {
    const papers = state.papers, held = out.contains(document.activeElement) && document.activeElement.closest('.paperCard')?.dataset.id, top = out.scrollTop
    pane.classList.toggle('found', !!papers); body.classList.remove('busy')
    total.textContent = papers?.length ? t(state.total === 1 ? 'sources.oneHit' : 'sources.hits', { n: paperNumber(state.total || papers.length) }) : ''
    if (!papers) { side.replaceChildren(); return out.replaceChildren(el('div', 'citeHint', t('sources.findPrivacy'))) }
    out.replaceChildren(...papers.map(card))
    if (!papers.length) out.append(el('div', 'citeEmpty', t('sources.noPapers')))
    if (state.more) {
      const more = el('button', 'btn paperMore', t('sources.more'))
      more.type = 'button'; more.onclick = () => search(state.page + 1, more)
      out.append(more)
    }
    select(papers.some(p => p.id === state.open) ? state.open : wide && papers[0]?.id || '')
    out.scrollTop = top
    if (held) cardOf(held)?.firstChild.focus({ preventScroll: true })
  }
  const refresh = async () => { known = await entries(); if (pane.contains(out)) paint() }
  const search = async (page, button = go) => {
    const my = ++seq
    button.disabled = true; body.classList.add('busy')
    if (page === 1) { pane.classList.add('found'); if (!state.papers?.length) { side.replaceChildren(); out.replaceChildren(el('div', 'citeEmpty', t('sources.searching'))) } }
    const ask = paperAsk(state)
    ask.set('page', page)
    try {
      const [found, now] = await Promise.all([api('GET', '/api/papers/search?' + ask), entries()])
      if (my !== seq) return
      known = now
      const shown = page === 1 ? [] : state.papers
      if (page === 1) { state.open = ''; out.scrollTop = 0; moved = false; state.asked = state.q }
      Object.assign(state, { page, more: found.more, total: found.total, papers: [...shown, ...found.papers.filter(p => !shown.some(x => x.id === p.id))] })
      paint()
    } catch (e) {
      if (my !== seq) return
      const note = el('div', 'citeNote'), again = el('button', 'btn', t('common.retry'))
      again.type = 'button'; again.onclick = () => { note.remove(); search(page) }
      note.append(el('span', 'zoteroErr', e.detail?.code === 'invalid' ? t('sources.findPh') : citeLookupError(e)), again)
      body.classList.remove('busy')
      if (page === 1) { state.papers = null; total.textContent = ''; side.replaceChildren(); out.replaceChildren(note) } else out.append(note)
    } finally { if (my === seq || button !== go) button.disabled = false; if (my === seq) go.disabled = false }
  }
  const start = () => {
    state.q = inp.value.trim()
    if (state.q || state.author) return search(1)
    ++seq; go.disabled = false; state.papers = null; paint(); inp.focus()
  }
  form.onsubmit = e => { // a paper chosen with the arrow keys is taken, else it searches
    e.preventDefault()
    const chosen = moved && state.asked === inp.value.trim() && state.papers?.find(p => p.id === state.open)
    if (chosen) run(chosen); else start()
  }
  inp.oninput = () => { state.q = inp.value; moved = false }
  pane.addEventListener('keydown', e => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key], papers = state.papers
    if (!step || !papers?.length || e.target !== inp && !out.contains(e.target)) return
    e.preventDefault()
    const at = papers.findIndex(p => p.id === state.open)
    if (!moved && at === 0 && step > 0) { moved = true; return cardOf(state.open).classList.add('picked') } // the first one is shown, not chosen yet
    moved = true
    select(papers[Math.max(0, Math.min(papers.length - 1, at + step))].id, true)
    if (e.target !== inp) cardOf(state.open).firstChild.focus({ preventScroll: true })
  })
  new ResizeObserver(() => {
    const now = pane.clientWidth >= uiPx(620)
    if (!pane.clientWidth || now === wide) return
    wide = now; pane.classList.toggle('wide', wide); paint()
  }).observe(pane)
  paint()
  if (state.papers) refresh().catch(() => {})
  return { focus: () => { inp.focus(); inp.select() }, start, refresh, head: form }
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
