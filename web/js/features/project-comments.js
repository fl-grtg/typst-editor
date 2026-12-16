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
  $('reviewRail').disabled = $('reviewSide').hidden = !id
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

function reviewType(c) {
  const icon = el('span', 'ti')
  icon.dataset.kind = tabKind(c.path)
  icon.setAttribute('aria-hidden', 'true')
  return icon
}

const reviewOptions = { personal: [], authors: [], files: [] }
const reviewSearch = el('input')
reviewSearch.type = 'search'
reviewSearch.placeholder = t('comments.findOptions')
reviewSearch.setAttribute('aria-label', reviewSearch.placeholder)
$('reviewMenu').prepend(reviewSearch)

function paintProjectComments() {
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
    if (!authors.has(name)) authors.set(name, { key: name, label: name, c, n: 0 })
    if (!files.has(key)) files.set(key, { key, label: reviewFile(c), c, n: 0 })
    authors.get(name).n++
    files.get(key).n++
  }
  const sorted = map => [...map.values()].sort((a, b) => a.label.localeCompare(b.label))
  reviewOptions.personal = [
    { key: 'mentions', label: t('comments.mentionsMe') },
    { key: 'started', label: t('comments.startedByMe') },
    { key: 'participated', label: t('comments.participated') },
  ]
  reviewOptions.authors = sorted(authors)
  reviewOptions.files = [{ key: '', label: t('comments.currentFile') }, ...sorted(files)]
  for (const [group, set] of Object.entries(reviewSelected)) {
    for (const key of set) if (!reviewOptions[group].some(o => o.key === key)) set.delete(key)
  }
  if ($('reviewMenu').matches(':popover-open')) renderReviewOptions()
  renderReviewList()
}

function toggleReviewOption(group, key) {
  const set = reviewSelected[group]
  if (set.has(key)) set.delete(key)
  else set.add(key)
  renderReviewList()
}

function renderReviewOptions() {
  const box = $('reviewOptions'), q = reviewSearch.value.trim().toLowerCase()
  box.replaceChildren()
  const labels = { personal: t('comments.personal'), authors: t('comments.authors'), files: t('comments.files') }
  for (const [group, options] of Object.entries(reviewOptions)) {
    const shown = options.filter(o => !q || o.label.toLowerCase().includes(q))
    if (!shown.length) continue
    box.append(el('div', 'reviewLabel', labels[group]))
    for (const { key, label, c, n } of shown) {
      const b = el('button', 'reviewOption')
      b.setAttribute('aria-pressed', String(reviewSelected[group].has(key)))
      if (c) b.append(group === 'authors' ? reviewAvatar(c) : reviewType(c))
      b.append(el('span', 'reviewName', label))
      if (n) b.append(el('span', 'cCnt', n))
      const check = el('span', 'reviewCheck')
      check.innerHTML = ICO_CHECK
      b.append(check)
      b.title = label
      b.onclick = () => { toggleReviewOption(group, key); b.setAttribute('aria-pressed', String(reviewSelected[group].has(key))) }
      box.append(b)
    }
  }
  if (!box.childElementCount) box.append(el('div', 'histEmpty', t('comments.emptyOptions')))
}

reviewSearch.oninput = renderReviewOptions
$('reviewFilterBtn').insertAdjacentHTML('afterbegin', ICO_SLIDERS)
$('reviewMenu').ontoggle = e => {
  const on = e.newState === 'open'
  $('reviewFilterBtn').setAttribute('aria-expanded', String(on))
  if (!on) return
  const menu = $('reviewMenu'), r = $('reviewFilterBtn').getBoundingClientRect()
  reviewSearch.value = ''
  renderReviewOptions()
  menu.style.left = Math.max(8, Math.min(r.right + 6, innerWidth - menu.offsetWidth - 8)) + 'px'
  const bottom = innerHeight - menu.offsetHeight - 8
  const top = r.bottom + 5 <= bottom ? r.bottom + 5 : r.top - menu.offsetHeight - 5
  menu.style.top = (r.right + menu.offsetWidth + 14 <= innerWidth ? Math.min(r.top, bottom) : top >= 8 ? top : bottom) + 'px'
  reviewSearch.focus({ preventScroll: true })
}

function clearReviewFilters() {
  for (const set of Object.values(reviewSelected)) set.clear()
  renderReviewList()
}

function reviewChips() {
  const chips = $('reviewChips')
  chips.replaceChildren()
  for (const [group, options] of Object.entries(reviewOptions)) {
    for (const { key, label } of options) {
      if (!reviewSelected[group].has(key)) continue
      const chip = el('button', 'reviewChip')
      chip.append(el('span', 'reviewName', label))
      chip.insertAdjacentHTML('beforeend', ICO_X)
      chip.title = label
      chip.onclick = () => toggleReviewOption(group, key)
      chips.append(chip)
    }
  }
  $('reviewFilterBtn').classList.toggle('has-filters', !!chips.childElementCount)
  $('reviewFilterCount').hidden = !chips.childElementCount
  $('reviewFilterCount').textContent = chips.childElementCount
  if (chips.childElementCount > 1) {
    const reset = icoBtn('reviewClear', ICO_RESET)
    reset.title = t('comments.clearFilters'); reset.setAttribute('aria-label', reset.title)
    reset.onclick = clearReviewFilters
    chips.append(reset)
  }
}

function renderReviewList() {
  const q = $('reviewQ').value.trim().toLowerCase()
  const { authors, files, personal } = reviewSelected
  $('reviewQClear').hidden = !$('reviewQ').value
  reviewChips()
  const matches = reviewThreads.filter(c => (!q || c.search.includes(q)) &&
    (!authors.size || authors.has(commentAuthor(c))) &&
    (!files.size || files.has(reviewKey(c)) || (files.has('') && reviewKey(c) === reviewCurrent)) &&
    (!personal.size || [...personal].some(k => c.personal[k])))
  const status = $('reviewStatus'), list = $('reviewList')
  const open = matches.filter(c => !c.resolved).length
  const options = [
    ['open', t('comments.filterOpen'), open],
    ['resolved', t('comments.filterResolved'), matches.length - open],
    ['all', t('comments.filterAll'), matches.length],
  ]
  const [, label, count] = options.find(([key]) => key === reviewFilter)
  status.replaceChildren(label, el('span', 'cCnt', count))
  status.onclick = e => {
    e.stopPropagation()
    if (status.getAttribute('aria-expanded') === 'true') return window.closeMenu(true)
    window.showMenuAt(status, options.map(([key, name, n]) => ({
      label: `${name} (${n})`, checked: key === reviewFilter,
      run: () => { reviewFilter = key; renderReviewList(); status.focus() },
    })), 'left', { focusChecked: true })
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
  for (const { key, label, c } of reviewOptions.files) {
    const rows = groups.get(key)
    if (!rows) continue
    const group = el('details', 'reviewGroup')
    group.open = !reviewFolded.has(key)
    group.ontoggle = () => { if (group.isConnected) group.open ? reviewFolded.delete(key) : reviewFolded.add(key) }
    const head = el('summary', 'reviewFile' + (key === reviewCurrent ? ' current' : ''))
    head.title = label
    head.append(reviewType(c), el('span', 'reviewName', label), el('span', 'cCnt', rows.length))
    group.append(head, ...rows.sort((a, b) => a.anchor - b.anchor).map(reviewRow))
    list.append(group)
  }
  if (!groups.size) {
    const filtered = files.size || authors.size || personal.size
    const empty = el('div', 'histEmpty', filtered || q ? t('comments.emptyFilter') :
      { open: t('comments.emptyOpen'), resolved: t('comments.emptyResolved'), all: t('comments.emptyAll') }[reviewFilter])
    if (filtered || q) {
      const clear = el('button', 'reviewClear', filtered ? t('comments.clearFilters') : t('docs.clearSearch'))
      clear.onclick = filtered ? clearReviewFilters : () => $('reviewQClear').click()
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
  const main = el('div', 'cRowMain')
  const head = el('div', 'cRowMeta')
  head.append(el('b', 'reviewName', commentAuthor(th)))
  if (th.personal.mentions) head.append(el('span', 'reviewAt', '@'))
  if (th.resolved || th.suggestion_status) {
    const mark = el('span', 'reviewMark')
    mark.innerHTML = th.resolved ? ICO_CHECK : ICO_EDIT
    mark.title = th.resolved ? t('comments.done') : t('comments.suggestionpending')
    head.append(mark)
  }
  head.append(el('span', 'tm', ago(th.created_at)))
  main.appendChild(head)
  const body = el('div', 'cRowT')
  if (th.text) appendMentionNodes(body, th.text, false)
  else if (th.suggestion_status) body.textContent = t('comments.suggestionpending')
  main.appendChild(body)
  const rc = (th.replies || []).length
  const sub = el('div', 'cRowSub')
  sub.append(el('span', 'cRowLn', t('comments.lineHead', { n: th.anchor })))
  if (th.quote) sub.append(el('span', 'cRowQ', th.quote))
  if (rc) {
    const rep = el('span', 'cRowRep')
    rep.innerHTML = ICO_COMMENT
    rep.append(String(rc))
    rep.title = t(rc === 1 ? 'comments.repliesOne' : 'comments.repliesMany', { n: rc })
    sub.append(rep)
  }
  main.append(sub)
  row.append(reviewAvatar(th), main)
  // A shared module opens from any live document, not just the one its comment was stored under.
  const open = () => {
    const doc = th.path && docProject === reviewProject && docId && !openedTrashed ? docId : th.doc_id
    goInbox({ type: 'comment', is_read: true, ref: th.id, doc_id: doc, path: th.path }).catch(e => toast(e.message))
  }
  row.onclick = open; kb(row, open)
  return row
}
