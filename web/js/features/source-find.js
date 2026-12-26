// Paper search by topic: the Sources panel and a tab of the cite picker share this pane.
function paperBy(paper) { // Kim et al. 2021, as in the list of sources
  const names = paper.authors.map(n => n.includes(',') ? n.split(',')[0] : n.split(/\s+/).at(-1))
  return [names.length > 2 || paper.more_authors ? t('sources.etAl', { name: names[0] }) : names.join(' & '), paper.year].filter(Boolean).join(' ') || paper.title
}
function paperEntry(entries, paper) { // the project entry of a found paper
  const doi = zoteroNormDoi(paper.doi), title = zoteroNorm(paper.title)
  const arxiv = citeArxiv({ doi: paper.doi })
  return entries.find(e => doi && doi === zoteroNormDoi(e.doi) || arxiv && arxiv === citeArxiv(e)) ||
    entries.find(e => !(doi && e.doi) && title && title === zoteroNorm(e.title) && (!paper.year || !e.year || e.year.includes(paper.year))) || null
}
// entries(): of the project's .bib files, fresh. add(paper) and cite(entry) may reject: the message lands on the card.
// Without cite the pane stays open and add() shows the paper elsewhere at once; coming(paper): it is still on its way.
function mountPaperFind(pane, { state, entries, controls, canAdd, coming = () => false, add, cite }) {
  pane.replaceChildren()
  const form = el('form', 'citeLookup'), inp = el('input', 'citeSearch'), go = el('button', 'btn', t('sources.search'))
  inp.type = 'search'; inp.value = state.q || ''; inp.placeholder = t('sources.findPh'); inp.maxLength = 300; inp.autocomplete = 'off'; inp.enterKeyHint = 'search'
  inp.setAttribute('aria-label', inp.placeholder)
  go.type = 'submit'
  const tune = icoBtn('srcAct', ICO_SLIDERS)
  tune.type = 'button'; tune.classList.add('paperTune'); tune.title = t('comments.filters'); tune.setAttribute('aria-label', tune.title)
  const box = el('span', 'paperField')
  box.append(navGlyph(navIcons.search), inp, tune)
  form.append(box, go)
  const out = el('div', 'paperList'), year = new Date().getFullYear()
  const narrow = change => { Object.assign(state, change); paintTune(); if (state.papers && inp.value.trim()) start(); else inp.focus() }
  const paintTune = () => tune.classList.toggle('on', !!(state.since || state.free))
  const span = (label, since) => ({ label, checked: (state.since || 0) === since, run: () => narrow({ since }) })
  tune.setAttribute('aria-haspopup', 'menu')
  tune.onclick = e => { e.stopPropagation(); window.showMenuAt(tune, [span(t('sources.anyYear'), 0), ...[5, 10].map(n => span(t('sources.lastYears', { n }), year - n)), { sep: true }, { label: t('sources.onlyFree'), checked: !!state.free, run: () => narrow({ free: !state.free }) }], 'right') }
  paintTune()
  out.setAttribute('aria-live', 'polite')
  pane.append(form)
  if (controls) pane.append(controls)
  pane.append(out)

  let known = [], seq = 0
  const card = paper => {
    const box = el('article', 'paperCard'), entry = paperEntry(known, paper), text = el('div', 'paperText')
    const facts = [paperBy(paper), paper.cited > 1 && t('sources.citedBy', { n: paper.cited.toLocaleString(document.documentElement.lang || undefined) }), paper.free_pdf && t('sources.freePdf'), paper.container]
    text.append(el('div', 'paperTitle', paper.title), el('div', 'paperMeta', facts.filter(Boolean).join(' · '))) // one line: the journal may be cut off
    text.title = text.lastChild.textContent
    box.append(text)
    if (paper.abstract) {
      const abstract = el('p', 'paperAbstract', paper.abstract), show = on => { abstract.hidden = !on; text.setAttribute('aria-expanded', String(on)) }
      const turn = () => { if (!getSelection().isCollapsed) return; show(abstract.hidden); state.open = abstract.hidden ? '' : paper.id }
      text.title += '\n' + t('sources.abstract'); text.onclick = turn; kb(text, turn)
      show(state.open === paper.id); box.append(abstract)
    }
    if (!cite) {
      if (!entry && !coming(paper) && !canAdd()) return box
      const has = entry || coming(paper), plus = icoBtn('srcAct', has ? ICO_CHECK : ICO_PLUS)
      plus.classList.add('paperPlus'); plus.title = has ? t('sources.inProject') : t('sources.add'); plus.setAttribute('aria-label', plus.title); plus.disabled = !!has
      plus.onclick = async () => {
        const done = add(paper)
        paint()
        let failed = null
        try { await done } catch (e) { failed = e }
        await refresh().catch(() => {})
        if (failed) out.querySelector(`[data-id="${CSS.escape(paper.id)}"]`)?.append(el('span', 'zoteroErr', failed.shown || citeLookupError(failed)))
      }
      box.append(plus)
      return box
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
      run(el('button', 'btn', t('sources.cite')), () => cite(entry))
    } else if (canAdd()) {
      run(el('button', 'btn', t('sources.addCite')), () => add(paper).then(refresh))
    }
    if (row.childElementCount) box.append(row)
    return box
  }
  const paint = () => {
    if (!state.papers) {
      const hint = el('div', 'citeHint', t('sources.findPrivacy'))
      return out.replaceChildren(hint)
    }
    out.replaceChildren(...state.papers.map(paper => {
      const box = card(paper)
      box.dataset.id = paper.id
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
    if (state.since) ask.set('since', state.since)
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
    Object.assign(state, { q: inp.value.trim() })
    if (state.q) return search(1)
    ++seq; go.disabled = false; state.papers = null; paint(); inp.focus()
  }
  form.onsubmit = e => { e.preventDefault(); start() }
  inp.oninput = () => { state.q = inp.value }
  paint()
  if (state.papers) refresh().catch(() => {})
  return { focus: () => inp.focus(), start, refresh }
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
