// New project dialog: templates from Typst Universe. The package list is searched here, the server builds the project.
// Shown first until someone searches or picks a category: general-purpose templates that were compiled here once.
const UNIVERSE_FIRST = ['charged-ieee', 'clean-math-thesis', 'modern-cv', 'diatypst', 'wonderous-book', 'appreciated-letter',
  'elsearticle', 'classicthesis', 'basic-resume', 'touying-aqua', 'ilm', 'modernpro-coverletter']
function universeHits(templates, query, category) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length && !category) {
    const first = UNIVERSE_FIRST.map(name => templates.find(p => p.name === name)).filter(Boolean) // some may leave the registry
    return [...first, ...templates.filter(p => !first.includes(p))]
  }
  const rank = p => words.every(w => p.name.includes(w)) ? 0 : words.every(w => p.hay.includes(w)) ? 1 : 2
  return templates.filter(p => !category || p.template.categories.includes(category)).map(p => ({ p, r: rank(p) }))
    .filter(x => x.r < 2).sort((a, b) => a.r - b.r).map(x => x.p)
}
function universePanel(inp, yes, setActive) {
  const PAGE = 24
  const cats = [['thesis', t('gallery.gThesis')], ['report', t('gallery.gReport')], ['paper', t('gallery.gPaper')], ['presentation', t('gallery.gSlides')],
    ['cv', t('gallery.gCv')], ['office', t('gallery.catOffice')], ['book', t('gallery.catBook')], ['poster', t('gallery.catPoster')], ['flyer', t('gallery.catFlyer')]]
  const pane = el('div', 'galUniverse'); pane.hidden = true
  const list = el('div', 'uniList'), bar = el('div', 'uniBar'), grid = el('div', 'uniGrid'), more = el('button', 'uniMore', t('gallery.showMore'))
  const search = el('input'); search.type = 'search'; search.placeholder = t('gallery.search'); search.setAttribute('aria-label', search.placeholder)
  const cat = el('select'); cat.setAttribute('aria-label', t('gallery.category'))
  cat.append(new Option(t('gallery.allCategories'), ''), ...cats.map(([value, label]) => new Option(label, value)))
  const status = el('div', 'galStatus'); status.setAttribute('role', 'status')
  const retry = el('button', 'btn', t('gallery.retry')); retry.hidden = true
  grid.setAttribute('role', 'group'); grid.setAttribute('aria-label', t('gallery.more'))
  bar.append(search, cat); list.append(bar, grid, more)
  const detail = el('div', 'uniDetail'); detail.hidden = true
  pane.append(list, detail, status, retry)

  const defaultName = inp.value
  let suggested = defaultName, active = false, templates = [], hits = [], shown = 0, chosen = null, card = null, scroll = 0, submit = null, searchT = 0
  const say = (text = '', error = false) => { status.textContent = text; status.classList.toggle('error', error) }
  const suggest = name => { if (!inp.value.trim() || inp.value === suggested) inp.value = name; suggested = name }
  const failure = e => !e.status || e.status === 502 || e.status === 503 ? t('gallery.offline') : e.message

  // loading="lazy" starts thousands of pixels ahead, so a page of results would ask for all its pictures at once.
  let near = null
  const loadNear = img => {
    near ||= new IntersectionObserver(seen => {
      for (const e of seen) if (e.isIntersecting) { near.unobserve(e.target); e.target.src = e.target.dataset.src }
    }, { scrollMargin: '300px' }) // browsers without it load a picture once it scrolls into view
    near.observe(img)
  }
  function picture(p, cls) { // served by us: the page loads nothing from other hosts
    const box = el('span', cls), img = el('img')
    img.alt = ''; img.decoding = 'async'
    img.onerror = () => { box.innerHTML = welcomeIcon(wIco('doc'), 24) }
    img.dataset.src = `/api/packages/thumbnails/${p.name}-${p.template.version}-small.webp`
    box.append(img); loadNear(img)
    return box
  }
  function paintMore() {
    const from = shown
    shown = Math.min(hits.length, shown + PAGE)
    for (const p of hits.slice(from, shown)) {
      const b = el('button', 'uniCard'); b.type = 'button'
      const text = el('span', 'uniText'); text.append(el('b', null, p.name), el('span', null, p.description))
      b.append(picture(p, 'uniThumb'), text)
      b.onclick = () => choose(p, b)
      grid.append(b)
    }
    more.hidden = shown >= hits.length
    return grid.children[from]
  }
  function paint() {
    clearTimeout(searchT); searchT = 0 // a late repaint would take the focus from a card
    hits = universeHits(templates, search.value, cat.value)
    shown = 0; near?.disconnect(); grid.replaceChildren(); paintMore()
    pane.parentElement.scrollTop = 0
    say(hits.length ? '' : t('gallery.noTemplates'))
  }
  async function load() {
    retry.hidden = true; more.hidden = true; list.hidden = true
    say(t('gallery.loadingTemplates'))
    try {
      templates = (await loadPackages()).filter(p => p.template)
    } catch (e) {
      if (active) { say(failure(e), true); retry.hidden = false }
      return
    }
    for (const p of templates) p.hay ||= [p.name, p.description, ...p.template.authors, ...p.template.categories, ...p.template.keywords].join(' ').toLowerCase()
    if (!active) return
    list.hidden = false; paint()
    if (!mobileLayout.matches && document.activeElement !== inp) search.focus()
  }
  function choose(p, from) {
    clearTimeout(searchT); searchT = 0
    chosen = p; card = from; scroll = pane.parentElement.scrollTop
    const back = el('button', 'uniBack'); back.type = 'button'
    back.innerHTML = ICO_PREV; back.append(t('gallery.allTemplates')); back.onclick = () => leave(true)
    const about = el('div', 'galSub'); about.append(el('b', null, p.name), el('span', null, p.description))
    const link = el('a', null, t('gallery.onUniverse')); link.href = 'https://typst.app/universe/package/' + p.name; link.target = '_blank'; link.rel = 'noopener noreferrer'
    const facts = el('div', 'uniFacts')
    facts.append(el('span', null, t('gallery.by', { authors: p.template.authors.join(', ') })),
      el('span', null, t('gallery.license', { license: p.template.license })), el('span', null, t('gallery.version', { version: p.template.version })), link)
    detail.replaceChildren(back, picture(p, 'uniCover'), about, facts)
    list.hidden = true; detail.hidden = false; say()
    pane.parentElement.scrollTop = 0
    suggest(p.name); yes.disabled = false
    back.focus({ preventScroll: true })
  }
  function leave(focus = false) { // back to the results, where they were
    chosen = null; detail.hidden = true; list.hidden = false; yes.disabled = true; say()
    if (inp.value === suggested) inp.value = defaultName
    suggested = defaultName
    pane.parentElement.scrollTop = scroll
    if (focus) card?.focus({ preventScroll: true })
  }
  async function create() {
    if (!chosen) return
    const p = chosen, rail = document.querySelector('.galRail')
    yes.disabled = detail.inert = rail.inert = true; say(t('gallery.creating'))
    try {
      const result = await api('POST', '/api/packages/project', { name: p.name, version: p.template.version, title: inp.value.trim() || p.name })
      if (!pane.isConnected) { await sidebar(); return } // the dialog was closed meanwhile: show the project, keep what is open
      askRes(); await openImportedProject(result)
    } catch (e) {
      if (!pane.isConnected) { toast(e.message); return }
      yes.disabled = detail.inert = rail.inert = false; say(failure(e), true)
    }
  }
  function open() {
    if (active) { if (chosen) leave(true); return }
    active = true; setActive(true); pane.hidden = false
    yes.disabled = true; submit = yes.onclick; yes.onclick = create
    load()
  }
  function clear() {
    if (!active) return
    if (chosen) leave()
    active = false; pane.hidden = true; setActive(false)
    yes.disabled = false; yes.onclick = submit
  }
  search.oninput = () => { clearTimeout(searchT); searchT = setTimeout(paint, 150) }
  cat.onchange = paint
  retry.onclick = load
  more.onclick = () => paintMore()?.focus()
  search.onkeydown = e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (searchT) paint(); grid.firstChild?.focus() }
    else if (e.key === 'Enter') { e.preventDefault(); paint() }
  }
  grid.onkeydown = e => {
    const cards = [...grid.children], i = cards.indexOf(e.target.closest('.uniCard'))
    const cols = Math.max(1, cards.findIndex(c => c.offsetTop > cards[0].offsetTop)) // -1: a single row
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + cols, ArrowUp: i - cols }[e.key]
    if (i < 0 || next == null) return
    e.preventDefault()
    if (next < 0) search.focus()
    else cards[Math.min(next, cards.length - 1)].focus()
  }
  return { pane, open, clear }
}
