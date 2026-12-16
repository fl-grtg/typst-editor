let reviewThreads = [], reviewFilter = 'open', reviewSeq = 0, reviewTimer

function syncProjectComments(id) {
  if (reviewProject === id) return
  reviewProject = id
  reviewThreads = []
  reviewFilter = 'open'
  $('reviewRail').disabled = $('reviewSide').hidden = !id
  $('reviewQ').value = $('reviewAuthor').value = ''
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
    if (JSON.stringify(live) === JSON.stringify(reviewThreads)) return
    reviewThreads = live
    paintProjectComments()
  } catch (e) {
    if (id !== reviewProject || seq !== reviewSeq) return
    if (e.status === 403 || e.status === 404) syncProjectComments('')
    else console.warn('project-comments', e)
  }
}

function reviewFile(c) {
  return c.path || [c.doc_folder, c.doc_title].filter(Boolean).join('/')
}

const reviewKey = c => c.path || '@doc/' + c.doc_id

function paintProjectComments() {
  const count = $('reviewCount'), open = reviewThreads.filter(c => !c.resolved).length
  count.hidden = !open
  count.textContent = String(open)
  const sel = $('reviewAuthor'), author = sel.value
  const authors = [...new Set(reviewThreads.map(commentAuthor))].sort((a, b) => a.localeCompare(b))
  sel.hidden = authors.length < 2
  sel.replaceChildren(new Option(t('comments.allAuthors'), ''), ...authors.map(a => new Option(a, a)))
  if (!sel.hidden && authors.includes(author)) sel.value = author
  renderReviewList()
}

function renderReviewList() {
  const q = $('reviewQ').value.trim().toLowerCase(), author = $('reviewAuthor').value
  $('reviewQClear').hidden = !$('reviewQ').value
  const matches = reviewThreads.filter(c => (!author || commentAuthor(c) === author) &&
    (!q || reviewFile(c).toLowerCase().includes(q) || [c, ...c.replies].some(r =>
      [r.text, r.quote, r.username, commentAuthor(r)].some(v => v?.toLowerCase().includes(q)))))
  const tabs = $('reviewTabs'), list = $('reviewList')
  const open = matches.filter(c => !c.resolved).length
  tabs.replaceChildren()
  for (const [key, label, n] of [['open', t('comments.filterOpen'), open], ['resolved', t('comments.filterResolved'), matches.length - open], ['all', t('comments.filterAll'), matches.length]]) {
    const b = el('button', 'cTab' + (key === reviewFilter ? ' on' : ''), label)
    b.setAttribute('aria-pressed', String(key === reviewFilter))
    b.append(el('span', 'cCnt', String(n)))
    b.onclick = () => { reviewFilter = key; renderReviewList() }
    tabs.append(b)
  }
  list.replaceChildren()
  let file
  matches.sort((a, b) => reviewFile(a).localeCompare(reviewFile(b)) || reviewKey(a).localeCompare(reviewKey(b)) || a.anchor - b.anchor)
  for (const c of matches) {
    if (reviewFilter !== 'all' && reviewFilter !== (c.resolved ? 'resolved' : 'open')) continue
    const key = reviewKey(c)
    if (key !== file) list.append(el('div', 'reviewFile', reviewFile(c)))
    file = key
    list.append(reviewRow(c))
  }
  if (!file) list.append(el('div', 'histEmpty', t('comments.emptyFilter')))
}

$('reviewQ').oninput = $('reviewAuthor').onchange = renderReviewList
$('reviewQClear').onclick = () => { $('reviewQ').value = ''; renderReviewList(); $('reviewQ').focus() }

function reviewRow(th) {
  const row = el('div', 'cRow' + (th.resolved ? ' is-done' : ''))
  const ico = el('span', 'cRowIco')
  ico.innerHTML = th.resolved ? ICO_CHECK : '<span class="cRowDot" aria-hidden="true"></span>'
  const main = el('div', 'cRowMain')
  const head = el('div', 'cRowMeta')
  head.append(el('b', null, commentAuthor(th)), el('span', 'cRowSep', '·'), el('span', 'cRowLn', t('comments.lineHead', { n: th.anchor })), el('span', 'tm', ago(th.created_at)))
  main.appendChild(head)
  const body = el('div', 'cRowT')
  if (th.text) appendMentionNodes(body, th.text, false)
  else if (th.suggestion_status) body.textContent = t('comments.suggestionpending')
  main.appendChild(body)
  const rc = (th.replies || []).length
  if (th.quote || rc) {
    const sub = el('div', 'cRowSub')
    if (th.quote) sub.appendChild(el('span', 'cRowQ', th.quote))
    if (rc) sub.appendChild(el('span', 'cRowRep', t(rc === 1 ? 'comments.repliesOne' : 'comments.repliesMany', { n: rc })))
    main.appendChild(sub)
  }
  row.append(ico, main)
  const open = () => goInbox({ type: 'comment', is_read: true, ref: th.id, doc_id: th.doc_id, path: th.path }).catch(e => toast(e.message))
  row.onclick = open; kb(row, open)
  return row
}
