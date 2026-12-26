// Quick search (Ctrl+K): files, headings, sources, commands and projects in one field. Everything is collected when it opens.
const QUICK_KINDS = ['recent', 'files', 'headings', 'sources', 'commands', 'projects']
const QUICK_LIMIT = { recent: 6, files: 8, headings: 7, sources: 6, commands: 7, projects: 5 } // rows of a kind while all kinds show
const QUICK_MORE = 80 // rows of the one kind picked with a prefix
const QUICK_PREFIX = { '>': 'commands', '@': 'headings' }
const QUICK_READ = 1000000 // characters of closed files searched for headings

const quickFold = s => String(s || '').normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase()
const quickStarts = (text, at) => !at || /[^\p{L}\p{N}]/u.test(text[at - 1]) || /\p{N}/u.test(text[at]) && !/\p{N}/u.test(text[at - 1])
function quickWord(text, word) { // 0 to 100: whole text, its start, the start of a word, inside a word, then letters in order
  const short = 6 * word.length / text.length // the shorter of two names is the closer one
  let at = text.indexOf(word)
  if (!at) return text === word ? 100 : 80 + short
  let inside = 0
  for (; at > 0; at = text.indexOf(word, at + 1)) {
    if (quickStarts(text, at)) return 65 + short
    inside = 40 + short
  }
  if (inside || word.length < 2) return inside
  let best = 0
  for (let from = text.indexOf(word[0]); from >= 0; from = text.indexOf(word[0], from + 1)) { // skipped letters: from the start of a word on, and close together
    if (!quickStarts(text, from)) continue
    let end = from, runs = 0
    for (let i = 1; i < word.length && end >= 0; i++) {
      const next = text.indexOf(word[i], end + 1)
      if (next > end + 1 && !quickStarts(text, next)) runs++
      end = next
    }
    if (end < 0) break // no later start finds the letters either
    const gaps = end - from + 1 - word.length
    if (runs <= word.length / 2) best = Math.max(best, 28 - 3 * runs - Math.min(9, gaps / 3) + short / 6)
  }
  return best
}
function quickScore(item, words) { // every word has to match a name or, for less, what is written next to it
  let sum = 0
  for (const word of words) {
    let best = 0
    for (const name of item.names) best = Math.max(best, quickWord(name, word))
    const at = best < 30 ? item.more.indexOf(word) : -1
    if (at >= 0) best = Math.max(best, quickStarts(item.more, at) ? 30 : 15)
    if (!best) return 0
    sum += best
  }
  return sum / words.length
}
function quickFind(items, query, recent = []) { // rows in the order they are shown; the kind with the best match comes first
  const only = QUICK_PREFIX[query.trimStart()[0]]
  const words = quickFold(only ? query.trimStart().slice(1) : query).split(/\s+/).filter(Boolean)
  const pool = only ? items.filter(item => item.kind === only) : items
  const newest = new Map(recent.map((key, i) => [key, recent.length - i])), age = item => newest.get(item.key) || 0
  if (!words.length) {
    const seen = pool.filter(item => age(item) && !item.open).sort((a, b) => age(b) - age(a)).slice(0, QUICK_LIMIT.recent)
    if (only) return [...pool].sort((a, b) => age(b) - age(a)).slice(0, QUICK_MORE)
    const rest = pool.filter(item => !seen.includes(item) && !item.open && !item.away && item.kind !== 'commands' && item.kind !== 'sources')
    return [...seen.map(item => ({ ...item, kind: 'recent' })), ...QUICK_KINDS.flatMap(kind => rest.filter(item => item.kind === kind).slice(0, 5))]
  }
  const scores = pool.map(item => quickScore(item, words))
  const least = scores.some(score => score > 60) ? 30 : 0 // with a real match, skipped letters are only noise
  const groups = new Map()
  for (const [i, item] of pool.entries()) {
    const score = scores[i]
    if (!score || score < least) continue
    if (!groups.has(item.kind)) groups.set(item.kind, [])
    groups.get(item.kind).push({ item, score: score + (age(item) ? 3 : 0) + (item.boost || 0) })
  }
  const found = [...groups].map(([kind, hits]) => ({ kind, hits: hits.sort((a, b) => b.score - a.score) })) // stable: equal ones keep their order
  found.sort((a, b) => b.hits[0].score - a.hits[0].score || QUICK_KINDS.indexOf(a.kind) - QUICK_KINDS.indexOf(b.kind))
  return found.flatMap(({ kind, hits }) => hits.slice(0, only ? QUICK_MORE : QUICK_LIMIT[kind]).map(hit => hit.item))
}

const quickKey = () => 'typst_recent:' + user
function quickRecent() {
  try { const list = JSON.parse(localStorage.getItem(quickKey())); return Array.isArray(list) ? list.filter(key => typeof key === 'string') : [] } catch (e) { return [] }
}
function quickSeen(key) { // files count when they are opened from anywhere, commands and projects when they are picked here
  try { localStorage.setItem(quickKey(), JSON.stringify([key, ...quickRecent().filter(k => k !== key)].slice(0, 30))) } catch (e) {} // full storage: no list, no message
}
window.quickSeen = quickSeen

const quickItem = (kind, label, item) => ({ ...item, kind, label, names: [label, item.alias].filter(Boolean).map(quickFold), more: quickFold(item.more || item.detail) })
function quickFileItems() {
  const here = docId && !tplName ? (activeFile ? `file:${docProject}:${activeFile}` : docId) : ''
  return fileItems().map(({ label, detail, project, key, run, icon }) => {
    const away = !!docProject && !!project && project.id !== docProject // still listed when it was open lately
    const where = [project?.id !== docProject && (project ? project.title !== label && project.title : t('shortcuts.modules')), detail].filter(Boolean).join(' / ')
    return quickItem('files', label, { key, run, icon, away, open: key === here, detail: where, more: where + '/' + label, boost: away ? -20 : project ? 0 : -5, file: true })
  })
}
function quickHeadings(path, text, detail) {
  return srcHeadings(text).map(h => quickItem('headings', syncShow(h.title) || h.title.trim(), {
    icon: navIcons.heading, detail: [detail, t('docs.olLineTitle', { n: h.line })].filter(Boolean).join(' · '), boost: detail ? -4 : 0,
    async run() {
      if (path !== activeFile && !await switchTab(path)) return
      if (!path && !await waitForDocumentText()) return
      const now = srcHeadings(getT()).filter(x => x.title === h.title).sort((a, b) => Math.abs(a.line - h.line) - Math.abs(b.line - h.line))[0] // the text may have moved on
      if (!now) return toast(t('nav.stale'))
      revealDrawerFile()
      cmJump(posOfLine(getT(), now.line), false, true)
    },
  }))
}
function quickOtherHeadings() { // the document and the files the editor has already read and parsed; nothing is loaded for this
  const out = activeFile ? quickHeadings('', mainText(), docTitle) : []
  let left = QUICK_READ
  for (const { path } of lastFiles) {
    if (path === activeFile || !/\.typ$/i.test(path)) continue
    const text = cachedText(path)
    if (!text || text.length > left || !typstTreeCache.has(text)) continue
    left -= text.length
    out.push(...quickHeadings(path, text, path))
  }
  return out
}
function quickSources(texts) {
  return [...texts].flatMap(([path, text]) => parseBib(text).filter(e => e.key && !e.invalid).map(e => {
    const v = name => (bibField(e, name)?.value || '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim()
    const who = v('author') || v('editor'), year = (v('year') || v('date')).slice(0, 4)
    return quickItem('sources', v('title') || e.key, {
      alias: e.key, icon: navIcons.citations, detail: ['@' + e.key, year].filter(Boolean).join(' · '), more: [who, year, v('doi')].join(' '),
      async run() {
        if (path !== activeFile && !await switchTab(path)) return
        const now = parseBib(getT()).find(x => x.key === e.key)
        if (!now) return toast(t('nav.stale'))
        await sourceJump(docProject, { file: { path, text: getT() }, from: now.keyFrom, to: now.keyTo, name: e.key })
      },
    })
  }))
}
function quickProjects() { // pinned ones first, then the last edited
  return welcomeRecent(projects.length).filter(({ p }) => p.id !== docProject).map(({ p }) => quickItem('projects', p.title, {
    key: 'project:' + p.id, icon: projectIcon(p), detail: p.role === 'owner' ? '' : p.owner, run: () => { if (!projectEntries(p).documents.length) quickSeen('project:' + p.id); return openProject(p) }, // else its document is remembered
  }))
}
function quickCommands() {
  return commandItems().map(c => quickItem('commands', c.label, {
    key: 'command:' + c.label, icon: c.icon, kbd: c.kbd, detail: c.group === t('nav.actions') ? '' : c.group,
    run: () => { if (!c.danger) quickSeen('command:' + c.label); return c.run() }, // Enter on the first row must never delete anything
  }))
}
function quickTextSearch(query) { // what Ctrl+K did before: the sidebar searches inside all files
  return { kind: 'text', divide: true, label: t('quick.inFiles', { query }), icon: navIcons.search, run() {
    if (!scFocusSidebarSearch()) return
    const field = $(document.body.classList.contains('wson') ? 'wsQ' : 'q')
    field.value = query; field.dispatchEvent(new Event('input', { bubbles: true }))
  } }
}

function quickOpen(prefix = '') { // '>': the command palette
  const recent = quickRecent(), typ = !!docId && !tplName && /\.typ$/i.test(tabName(activeFile))
  const items = [...quickFileItems(), ...(typ ? quickHeadings(activeFile, getT(), '') : []), ...quickCommands(), ...quickProjects()]
  const heads = { recent: t('quick.recent'), files: t('docs.sfFiles'), headings: t('nav.symHeadings'), sources: t('quick.sources'), commands: t('quick.commands'), projects: t('shell.mobileProjects') }
  let more = null, bibs = new Map()
  const inProject = !!docId && !tplName, project = docProject
  const pick = navPick(t('quick.title'), query => {
    if (query && inProject && !more) more = [...quickOtherHeadings(), ...quickSources(bibs)] // read on the first letter, not before
    const rows = quickFind(query && more ? [...items, ...more] : items, query, recent).map(item => ({ ...item, group: heads[item.kind] }))
    return query && !QUICK_PREFIX[query[0]] ? [...rows, quickTextSearch(query)] : rows
  }, prefix)
  pick.dialog.classList.add('quickOpen')
  pick.input.placeholder = t('quick.placeholder')
  const foot = el('div', 'navFoot'), tip = (key, label) => { foot.append(el('kbd', null, key), el('small', null, label)) }
  tip('>', t('quick.commands')); tip('@', t('nav.symHeadings'))
  pick.dialog.append(foot)
  pick.dialog.addEventListener('keydown', e => { // the same key closes it again; the browser's own Ctrl+K stays out
    if (!scMatch(e, scBinding('quick'))) return
    e.preventDefault(); pick.dialog.close()
  })
  if (!inProject) return
  const paths = lastFiles.map(f => f.path).filter(path => /\.bib$/i.test(path))
  for (const path of paths) bibs.set(path, path === activeFile ? getT() : cachedText(path))
  const missing = window.changeSession ? [] : paths.filter(path => !bibs.get(path)).slice(0, 10) // without a preview nobody has read them yet
  if (missing.length) Promise.all(missing.map(async path => { bibs.set(path, (await fileRead(path)).text) })).then(() => {
    if (project !== docProject || !pick.dialog.open) return
    more = null; pick.refresh()
  }, () => {})
}
