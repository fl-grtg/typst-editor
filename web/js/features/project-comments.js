let reviewThreads = [], reviewFilter = 'open', reviewSeq = 0, reviewTimer
let reviewCurrent = '', reviewSignature = ''
const reviewSelected = { personal: new Set(), authors: new Set(), files: new Set() }
const reviewFolded = new Set()
const reviewKey = c => c.path || '@doc/' + c.doc_id
const reviewFile = c => c.path || [c.doc_folder, c.doc_title].filter(Boolean).join('/')

function syncProjectComments(id) {
  const file = id && docProject === id && docId ? activeFile || '@doc/' + docId : ''
  if (reviewProject === id) {
    if (id && reviewCurrent !== file) { reviewCurrent = file; renderReviewList() }
    return
  }
  reviewProject = id
  reviewCurrent = file
  reviewSignature = ''
  reviewThreads = []
  reviewFilter = 'open'
  reviewFolded.clear()
  for (const set of Object.values(reviewSelected)) set.clear()
  $('reviewMenu').hidePopover()
  $('reviewSide').hidden = !id
  $('reviewQ').value = ''
  $('reviewList').scrollTop = 0
  paintProjectComments()
  loadProjectComments()
}

function queueProjectComments() {
  clearTimeout(reviewTimer)
  reviewTimer = setTimeout(loadProjectComments, 120)
}

async function loadProjectComments() {
  if (!reviewProject || navigator.onLine === false) return
  const id = reviewProject, seq = ++reviewSeq
  try {
    const { comments } = await api('GET', `/api/projects/${id}/comments`)
    if (id !== reviewProject || seq !== reviewSeq) return
    // Decided suggestions no longer have an editor card to jump to.
    const live = comments.filter(c => !c.suggestion_status || c.suggestion_status === 'pending')
    const signature = JSON.stringify(live)
    if (signature === reviewSignature) return
    reviewSignature = signature
    reviewThreads = live
    paintProjectComments()
  } catch (e) {
    if (id !== reviewProject || seq !== reviewSeq) return
    if (e.status === 403 || e.status === 404) syncProjectComments('')
    else console.warn('project-comments', e)
  }
}

function reviewAvatar(c) {
  const av = el('span', 'reviewAv')
  paintAuthorAvatar(av, c.username, c.author)
  return av
}

function reviewFileLabel(c, showFolder = true) {
  const path = reviewFile(c), slash = path.lastIndexOf('/')
  const label = el('span', 'reviewPath')
  const icon = el('span', 'ti')
  icon.dataset.kind = tabKind(c.path)
  icon.setAttribute('aria-hidden', 'true')
  label.append(icon, nameSplitEl('', path.slice(slash + 1)))
  if (showFolder && slash >= 0) label.append(el('span', 'reviewDir', path.slice(0, slash)))
  return label
}

// The frame of a filter menu: a search field and a reset button above the options, beside the button that opens it.
function filterMenu(menu, button, find, { render, clearAll }) {
  const search = el('input'), clear = icoBtn('qClear', ICO_X), reset = icoBtn('reviewClear', ICO_RESET), field = el('div', 'qBox'), tools = el('div', 'sideSearch')
  search.type = 'search'
  search.placeholder = t('sources.search') + ' …'; search.setAttribute('aria-label', t(find))
  reset.title = t('comments.clearFilters'); reset.setAttribute('aria-label', reset.title)
  clear.title = t('docs.clearSearch'); clear.setAttribute('aria-label', clear.title)
  field.append($('srcSearch').querySelector('.qIco').cloneNode(true), search, clear)
  tools.append(field, reset)
  menu.prepend(tools)
  const open = () => menu.matches(':popover-open')
  const show = () => { clear.hidden = !search.value; render(search.value.trim().toLowerCase()) }
  search.oninput = show
  clear.onclick = () => { search.value = ''; show(); search.focus() }
  reset.onclick = () => { clearAll(); search.focus() }
  menu.onbeforetoggle = e => { // the toggle event comes late: the menu would show up elsewhere first, and somebody may have typed by then
    if (e.newState !== 'open') return
    search.value = ''
    requestAnimationFrame(place)
  }
  menu.ontoggle = e => {
    const on = e.newState === 'open'
    button.setAttribute('aria-expanded', String(on))
    if (on) place()
  }
  function place() {
    if (!open()) return
    const r = button.getBoundingClientRect()
    show()
    menu.style.left = Math.max(8, Math.min(r.right + 6, innerWidth - menu.offsetWidth - 8)) + 'px'
    const bottom = innerHeight - menu.offsetHeight - 8
    const top = r.bottom + 5 <= bottom ? r.bottom + 5 : r.top - menu.offsetHeight - 5
    menu.style.top = (r.right + menu.offsetWidth + 14 <= innerWidth ? Math.min(r.top, bottom) : top >= 8 ? top : bottom) + 'px'
    search.focus({ preventScroll: true })
  }
  return { open, show, reset }
}
function filterOption(...face) {
  const b = el('button', 'reviewOption'), check = el('span', 'reviewCheck')
  b.type = 'button'
  check.innerHTML = ICO_CHECK
  b.append(...face, check)
  return b
}
// The filter menu of a panel (comments, sources): options in groups with counts, a search field and a reset button.
function panelFilter(name, { find, none, labels, options, selected, counts, face, changed }) {
  const menu = $(name + 'Menu'), box = $(name + 'Options'), button = $(name + 'FilterBtn'), badge = $(name + 'FilterCount')
  const update = () => {
    const size = Object.values(selected).reduce((n, set) => n + set.size, 0)
    frame.reset.disabled = !size
    if (badge) { badge.hidden = !size; badge.textContent = size } else button.classList.toggle('has-filters', !!size)
    if (frame.open()) for (const b of box.querySelectorAll('.reviewOption')) {
      const { group, key } = b.dataset
      b.setAttribute('aria-pressed', String(selected[group].has(key)))
      b.querySelector('.cCnt').textContent = counts[group].get(key) || 0
    }
  }
  const render = q => {
    if (!frame.open()) return
    box.replaceChildren()
    for (const [group, list] of Object.entries(options)) {
      const shown = list.filter(o => !q || o.label.toLowerCase().includes(q))
      if (!shown.length) continue
      box.append(el('div', 'mh', t(labels[group])))
      for (const option of shown) {
        const b = filterOption(...face(group, option), el('span', 'cCnt'))
        b.dataset.group = group
        b.dataset.key = option.key
        b.title = option.label
        b.onclick = () => {
          const set = selected[group]
          if (!set.delete(option.key)) set.add(option.key)
          changed()
        }
        box.append(b)
      }
    }
    if (!box.childElementCount) box.append(el('div', 'histEmpty', t(none)))
    update()
  }
  const frame = filterMenu(menu, button, find, { render, clearAll: () => { for (const set of Object.values(selected)) set.clear(); changed() } })
  if (badge) button.insertAdjacentHTML('afterbegin', ICO_SLIDERS)
  return { render: frame.show, update }
}

const reviewOptions = { personal: [], authors: [], files: [] }
function paintProjectComments() {
  paperMarksSoon()
  const count = $('reviewCount'), open = reviewThreads.filter(c => !c.resolved).length
  count.hidden = !open
  count.textContent = open > 99 ? '99+' : String(open)
  const authors = new Map(), files = new Map()
  const mine = c => c.username === user && !c.author
  const mentioned = c => !mine(c) && [...c.text.matchAll(MENTION_SCAN)].some(m => m[3]?.toLowerCase() === user.toLowerCase())
  for (const c of reviewThreads) {
    const thread = [c, ...c.replies]
    c.personal = { mentions: thread.some(mentioned), started: mine(c), participated: thread.some(mine) }
    c.search = [reviewFile(c), ...thread.flatMap(r => [plainMentionText(r.text), r.quote, r.username, commentAuthor(r)])].join('\n').toLowerCase()
    const name = commentAuthor(c), key = reviewKey(c)
    authors.set(name, { key: name, label: name, c })
    files.set(key, { key, label: reviewFile(c), c })
  }
  const sorted = map => [...map.values()].sort((a, b) => a.label.localeCompare(b.label))
  reviewOptions.personal = [
    { key: 'mentions', label: t('comments.mentionsMe') },
    { key: 'started', label: t('comments.startedByMe') },
    { key: 'participated', label: t('comments.participated') },
  ]
  reviewOptions.authors = sorted(authors)
  const names = new Map()
  for (const file of files.values()) {
    const name = file.label.split('/').pop()
    if (names.has(name)) names.get(name).duplicate = file.duplicate = true
    names.set(name, file)
  }
  reviewOptions.files = [{ key: '', label: t('comments.currentFile') }, ...sorted(files)]
  for (const [group, set] of Object.entries(reviewSelected)) {
    for (const key of set) if (!reviewOptions[group].some(o => o.key === key)) set.delete(key)
  }
  renderReviewList()
  reviewFilters.render()
}

const reviewCounts = { authors: new Map(), files: new Map(), personal: new Map() }
const reviewFilters = panelFilter('review', {
  find: 'comments.findOptions', none: 'comments.emptyOptions', labels: { personal: 'comments.personal', authors: 'comments.authors', files: 'comments.files' },
  options: reviewOptions, selected: reviewSelected, counts: reviewCounts, changed: renderReviewList,
  face(group, { label, c }) {
    if (c && group === 'files') return [reviewFileLabel(c)]
    return [...group === 'files' ? [navGlyph(navIcons.nav)] : c ? [reviewAvatar(c)] : [], el('span', 'reviewName', label)]
  },
})
function reviewMatches(q) {
  const { authors, files, personal } = reviewSelected
  for (const counts of Object.values(reviewCounts)) counts.clear()
  const add = (counts, key) => counts.set(key, (counts.get(key) || 0) + 1)
  return reviewThreads.filter(c => {
    if (q && !c.search.includes(q)) return false
    const author = commentAuthor(c), file = reviewKey(c)
    const byAuthor = !authors.size || authors.has(author)
    const byFile = !files.size || files.has(file) || (files.has('') && file === reviewCurrent)
    const byPerson = !personal.size || [...personal].some(k => c.personal[k])
    // Each filter's count includes the other groups, so alternatives stay visible.
    if (reviewFilter === 'all' || reviewFilter === (c.resolved ? 'resolved' : 'open')) {
      if (byFile && byPerson) add(reviewCounts.authors, author)
      if (byAuthor && byPerson) {
        add(reviewCounts.files, file)
        if (file === reviewCurrent) add(reviewCounts.files, '')
      }
      if (byAuthor && byFile) for (const key of Object.keys(c.personal)) if (c.personal[key]) add(reviewCounts.personal, key)
    }
    return byAuthor && byFile && byPerson
  })
}

function renderReviewList() {
  const q = $('reviewQ').value.trim().toLowerCase()
  const { authors, files, personal } = reviewSelected
  $('reviewQClear').hidden = !$('reviewQ').value
  const filtered = authors.size + files.size + personal.size
  const matches = reviewMatches(q)
  reviewFilters.update()
  const status = $('reviewStatus'), list = $('reviewList')
  const open = matches.filter(c => !c.resolved).length
  const options = [
    ['open', t('comments.filterOpen'), open, '<span class="cRowDot" aria-hidden="true"></span>'],
    ['resolved', t('comments.filterResolved'), matches.length - open, ICO_CHECK],
    ['all', t('comments.filterAll'), matches.length, ICO_COMMENT],
  ]
  const [, label, count, icon] = options.find(([key]) => key === reviewFilter)
  status.replaceChildren(navGlyph(icon), label, el('span', 'cCnt', String(count)))
  status.onclick = e => {
    e.stopPropagation()
    if (status.getAttribute('aria-expanded') === 'true') return window.closeMenu(true)
    window.showMenuAt(status, options.map(([key, label, count, icon]) => ({
      label, count, icon, checked: key === reviewFilter,
      run: () => { reviewFilter = key; renderReviewList(); status.focus() },
    })), 'left', { name: 'reviewStatus', focusChecked: true })
  }
  const groups = new Map()
  for (const c of matches) {
    if (reviewFilter !== 'all' && reviewFilter !== (c.resolved ? 'resolved' : 'open')) continue
    const key = reviewKey(c)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(c)
  }
  const scroll = list.scrollTop
  list.replaceChildren()
  for (const { key, label, c, duplicate } of reviewOptions.files) {
    const rows = groups.get(key)
    if (!rows) continue
    const group = el('details', 'reviewGroup')
    group.open = !reviewFolded.has(key)
    group.ontoggle = () => { if (group.isConnected) group.open ? reviewFolded.delete(key) : reviewFolded.add(key) }
    const head = el('summary', 'reviewFile' + (key === reviewCurrent ? ' current' : ''))
    head.title = label
    head.append(reviewFileLabel(c, !!duplicate), el('small', null, rows.length), navGlyph(ICO_NEXT))
    group.append(head, ...rows.sort((a, b) => a.anchor - b.anchor).map(reviewRow))
    list.append(group)
  }
  if (!groups.size) {
    const empty = el('div', 'histEmpty', filtered || q ? t('comments.emptyFilter') :
      { open: t('comments.emptyOpen'), resolved: t('comments.emptyResolved'), all: t('comments.emptyAll') }[reviewFilter])
    if (q) {
      const clear = el('button', 'reviewClear', t('docs.clearSearch'))
      clear.onclick = () => $('reviewQClear').click()
      empty.append(clear)
    }
    list.append(empty)
  }
  list.scrollTop = scroll
  highlightReviewThread()
}

function highlightReviewThread() {
  const selected = $('reviewList').querySelector('.selected')
  if (selected?.dataset.thread === popThreadId) return
  selected?.classList.remove('selected')
  if (popThreadId) $('reviewList').querySelector(`[data-thread="${CSS.escape(popThreadId)}"]`)?.classList.add('selected')
}
new MutationObserver(highlightReviewThread).observe($('pop'), { childList: true, attributes: true, attributeFilter: ['style'] })
$('reviewQ').oninput = renderReviewList
$('reviewQClear').onclick = () => { $('reviewQ').value = ''; renderReviewList(); $('reviewQ').focus() }

function reviewRow(th) {
  const row = el('div', 'cRow' + (th.resolved ? ' is-done' : ''))
  row.dataset.thread = th.id
  const main = el('div', 'cRowMain'), body = el('div', 'cRowT'), sub = el('div', 'cRowSub'), name = commentAuthor(th)
  if (th.text) appendMentionNodes(body, th.text, false)
  else if (th.suggestion_status) body.textContent = t('comments.suggestionpending')
  // The words lead; who, where and when stay one quiet line. The own name is left out: the avatar says it.
  sub.append(el('span', 'cRowLn', [th.username !== user || th.author ? name : '', t('comments.lineHead', { n: th.anchor }), ago(th.created_at)].filter(Boolean).join(' · ')))
  if (th.personal.mentions) sub.append(el('span', 'reviewAt', '@'))
  if (th.resolved || th.suggestion_status) {
    const mark = el('span', 'reviewMark')
    if (th.suggestion_status) mark.classList.add('suggestion')
    mark.innerHTML = th.resolved ? ICO_CHECK : ICO_EDIT
    mark.title = th.resolved ? t('comments.resolved') : t('comments.suggestionpending')
    sub.append(mark)
  }
  const rc = (th.replies || []).length
  if (rc) {
    const rep = el('span', 'cRowRep')
    rep.innerHTML = ICO_COMMENT
    rep.append(String(rc))
    rep.title = t(rc === 1 ? 'comments.repliesOne' : 'comments.repliesMany', { n: rc })
    sub.append(rep)
  }
  row.title = [th.text, th.quote, name].filter(Boolean).join('\n')
  main.append(body, sub)
  row.append(reviewAvatar(th), main)
  // A shared module opens from any live document, not just the one its comment was stored under.
  const open = () => {
    let doc = th.doc_id
    if (th.path) {
      const project = projects.find(p => p.id === reviewProject)
      doc = docProject === reviewProject && docId && !openedTrashed ? docId : projectEntries(project).documents[0]?.id
      if (!doc) return toast(t('projects.needsDocument'))
    }
    autoCloseDrawer()
    if (document.body.classList.contains('read')) setView('split')
    goInbox({ type: 'comment', is_read: true, ref: th.id, doc_id: doc, path: th.path }).catch(e => toast(e.message))
  }
  row.onclick = open; kb(row, open)
  return row
}
