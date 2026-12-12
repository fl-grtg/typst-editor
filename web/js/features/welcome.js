// Start page while no document is open: quick actions and the recently edited documents, in the app's own style.
// Only function declarations: closeView() paints it during boot, before later files' top level has run.
function welcomeOn() { return document.body.classList.contains('welcome') }
function setWelcome(on) {
  if (welcomeOn() === on) { if (on) paintWelcome(); return }
  document.body.classList.toggle('welcome', on)
  $('welcome').hidden = !on
  if (on) paintWelcome()
}
function welcomeIcon(path, size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`
}
function wIco(name) { // a function, not a table: closeView() paints during boot, before a const here would exist
  return {
  new: '<path d="M8 3.5v9M3.5 8h9"/>',
  upload: '<path d="M8 10.5V2.5"/><path d="M4.8 5.5L8 2.3l3.2 3.2"/><path d="M2.5 10v2.3c0 .8.7 1.5 1.5 1.5h8c.8 0 1.5-.7 1.5-1.5V10"/>',
  book: '<path d="M2 3.5c2-.8 4-.8 6 .6 2-1.4 4-1.4 6-.6v9c-2-.8-4-.8-6 .6-2-1.4-4-1.4-6-.6z"/><path d="M8 4.1v9"/>',
  doc: '<path d="M4 1.8h5.2L12.5 5v9.2H4z"/><path d="M9 1.8V5h3.5"/>',
  bell: '<path d="M8 2.2a4 4 0 0 0-4 4c0 3-1.5 4.3-1.5 4.3h11S12 9.2 12 6.2a4 4 0 0 0-4-4z"/><path d="M6.5 13a1.5 1.5 0 0 0 3 0"/>',
  }[name]
}
function welcomeButton(label, icon, run, cls) {
  const b = el('button', cls); b.type = 'button'
  const ic = el('span', 'wIco'); ic.innerHTML = welcomeIcon(wIco(icon))
  b.append(ic, el('span', 'wLbl', label))
  b.onclick = () => Promise.resolve().then(run).catch(e => toast(e.message))
  return b
}
function welcomeProjectUpdated(p) {
  let latest = String(p.updated_at || p.created_at || '')
  for (const x of [...lastOwn, ...lastShared]) {
    if (x.project_id === p.id) {
      const at = String(x.updated_at || '')
      if (at > latest) latest = at
    }
  }
  return latest
}
function welcomeRecent(n, pinned = pinnedIds()) { // pinned projects first, then newest projects across own and shared
  const all = projects.map(p => ({ p, at: welcomeProjectUpdated(p), pin: pinned.has(p.id) }))
  all.sort((a, b) => (b.pin - a.pin) || b.at.localeCompare(a.at))
  const pinnedCount = all.filter(x => x.pin).length
  return all.slice(0, Math.max(n, pinnedCount))
}
function welcomeRow(icon, title, sub, when, open, owner, pinned = false) {
  const row = el('button', 'wRow'); row.type = 'button'
  const ic = el('span', 'wIco'); ic.innerHTML = icon
  const main = el('span', 'wRowMain'); main.append(el('span', 'wRowTitle', title))
  if (owner && owner !== user) {
    const shared = el('span', 'wShared')
    shared.innerHTML = sharedProjectIcon()
    shared.title = t('docs.wSharedBy', { owner })
    shared.setAttribute('role', 'img'); shared.setAttribute('aria-label', shared.title)
    main.append(shared)
  }
  if (pinned) {
    const pin = el('span', 'wPin')
    pin.innerHTML = navPinIcon
    pin.setAttribute('role', 'img'); pin.setAttribute('aria-label', t('nav.pinned'))
    main.append(pin)
  }
  if (sub) main.append(el('span', 'wRowSub', sub))
  const go = el('span', 'wGo'); go.innerHTML = welcomeIcon('<path d="M6 3.5L10.5 8 6 12.5"/>', 12)
  row.append(ic, main, el('span', 'wRowWhen', when), go)
  row.onclick = () => Promise.resolve().then(open).catch(e => toast(e.message))
  return row
}
function welcomeCard(id, title, rows, more) {
  const card = el('section', 'wCard'); card.setAttribute('aria-labelledby', id)
  const head = el('div', 'wCardHeadRow')
  const h = el('h2', 'wCardHead', title); h.id = id
  head.append(h)
  if (more) head.append(more)
  card.append(head, ...rows)
  return card
}
function welcomeInboxCard() { // up to three unread notifications, each opens its place; null when nothing is unread
  let items = []
  try { items = inboxItems.filter(it => !it.is_read).slice(0, 3) } catch (e) {} // boot: inbox.js has not run yet
  if (!items.length) return null
  const all = el('button', 'wMore', t('docs.wInboxAll')); all.type = 'button'
  all.onclick = e => { e.stopPropagation(); $('inboxBtn').click() }
  const rows = items.map(it => welcomeRow(it.type === 'mention' ? '<b class="wAt">@</b>' : welcomeIcon(wIco('bell'), 14),
    inboxText(it), inboxSub(it), ago(it.created_at), () => goInbox(it)))
  return welcomeCard('wInboxH', t('docs.wForYou'), rows, all)
}
function welcomeKeys(e) { // arrows walk the rows like a list
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const rows = [...$('welcome').querySelectorAll('.wRow')].filter(row => row.offsetHeight), i = rows.indexOf(document.activeElement)
  if (i < 0) return
  e.preventDefault()
  rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus()
}
function welcomeProjectTile({ p, at, pin }) {
  const b = welcomeRow(projectFolderIcon(), p.title, '', at ? ago(at) : '', () => openProject(p), p.owner, pin)
  b.classList.add('wDocTile')
  b.dataset.projectId = p.id
  return b
}
function welcomeTemplates() {
  const section = el('section', 'wTemplates')
  const grid = el('div', 'wCovers')
  for (const [id, title, drawing] of [
    ['report', t('gallery.gReport'), '<path d="M12 16h29v4H12zm0 9h19v2H12zM12 68h5v10h-5zm9-8h5v18h-5zm9 4h5v14h-5zm9-16h5v30h-5zm9 5h5v25h-5zm9-16h5v41h-5z"/>'],
    ['slides', t('gallery.gSlides'), '<circle cx="66" cy="37" r="27"/><circle cx="82" cy="25" r="22" fill="var(--sheet)" opacity=".55"/><path d="M9 18h30v4H9zm0 8h20v2H9z"/>'],
    ['paper', t('gallery.gPaper'), '<path d="M12 12h48v4H12zm11 8h26v2H23z"/><path d="M10 32h24m4 0h24M10 37h24m4 0h24M10 42h24m4 0h24M10 47h24m4 0h24M10 52h24m4 0h24M10 57h24m4 0h24M10 62h24m4 0h24M10 67h24m4 0h24M10 72h24m4 0h24M10 77h15m13 0h18" stroke="currentColor" stroke-width="1.5" opacity=".5"/>'],
    ['thesis', t('gallery.gThesis'), '<path d="M0 0h7v96H0zm17 19h43v4H17zm0 8h29v4H17zm0 12h21v2H17z"/><g fill="none" stroke="currentColor"><circle cx="60" cy="93" r="36"/><circle cx="60" cy="93" r="30"/><circle cx="60" cy="93" r="24"/><circle cx="60" cy="93" r="18"/><circle cx="60" cy="93" r="12"/></g>']
  ]) {
    const button = el('button', 'wCover'); button.type = 'button'; button.dataset.template = id
    const page = el('span', 'wSheet')
    page.innerHTML = `<svg aria-hidden="true" viewBox="0 0 ${id === 'slides' ? '96 54' : '72 96'}" fill="currentColor">${drawing}</svg>`
    button.append(page, el('span', 'wCoverTitle', title))
    button.onclick = () => newProjectFromMenu(id)
    grid.append(button)
  }
  section.append(el('h2', 'wCardHead', t('docs.wTemplates')), grid)
  return section
}
function paintWelcome() {
  const box = $('welcome')
  if (!box || !welcomeOn()) return
  const inner = el('div', 'wInner')
  const head = el('div', 'wHead')
  const greeting = el('div')
  const title = el('h1', 'wTitle', t('docs.wTitle')); title.id = 'wTitle'
  greeting.append(title, el('p', 'wSub', t('docs.wLead')))
  const acts = el('div', 'wActs')
  const create = welcomeButton(t('docs.wNew'), 'new', () => newProjectFromMenu(), 'wBtn'); create.classList.add('wPrimary')
  acts.append(create, welcomeButton(t('docs.wImport'), 'upload', () => $('docPick').click(), 'wBtn'))
  const pinned = pinnedIds()
  const tut = lastOwn.find(x => x.title === 'Tutorial')
  const recentProjects = welcomeRecent(6, pinned)
  if (tut && !recentProjects.some(x => x.p.id === tut.project_id)) acts.append(welcomeButton(t('docs.wTutorial'), 'book', () => openDoc(tut.id), 'wLink'))
  greeting.append(acts)
  head.append(greeting, $('welcomeOrnament').content.cloneNode(true))
  inner.append(head)
  const work = el('div', 'wWork')
  const inbox = welcomeInboxCard()
  if (inbox) work.append(inbox)
  const rows = []
  for (const p of projects) {
    if (pinned.has(p.id)) rows.push(welcomeRow(projectFolderIcon(), p.title, '', '', () => openProject(p), p.owner))
    if (pinned.size) for (const path of projectFolderPaths(p)) {
      if (pinned.has(`folder:${p.id}:${path}`)) rows.push(welcomeRow(projectFolderIcon(), path, p.title, '', () => showPinnedFolder(p, path), p.owner))
    }
    for (const d of projectEntries(p).documents) {
      if (pinned.has(d.id)) rows.push(welcomeRow(welcomeIcon(wIco('doc')), d.title, [p.title, d.folder].filter(Boolean).join(' / '), '', () => openDoc(d.id), p.owner))
    }
    for (const f of projectEntries(p).files) {
      if (pinned.has(`file:${p.id}:${f.path}`)) rows.push(welcomeRow(navIcons.document, f.path, p.title, '', () => openProjectEntry(p, fileHost(p), f.path), p.owner))
    }
  }
  const recent = recentProjects.length ? recentProjects.map(welcomeProjectTile) : [el('p', 'wEmpty', t('docs.wEmpty'))]
  const list = welcomeCard('wRecentH', t('docs.wRecent'), recent)
  if (rows.length) {
    const toggle = el('button', 'wPinned', t('nav.pinned'))
    toggle.insertAdjacentHTML('afterbegin', navPinIcon)
    const pins = el('div', 'wPins'); pins.id = 'wPins'; pins.append(...rows)
    toggle.setAttribute('aria-controls', pins.id)
    const showPins = on => {
      toggle.setAttribute('aria-pressed', String(on))
      pins.hidden = !on
      for (const row of recent) row.hidden = on
    }
    showPins(box.querySelector('.wPinned')?.getAttribute('aria-pressed') === 'true')
    toggle.onclick = () => showPins(pins.hidden)
    list.firstChild.append(toggle)
    list.append(pins)
  }
  work.append(list)
  inner.append(work, welcomeTemplates())
  box.onkeydown = welcomeKeys
  box.replaceChildren(inner)
}
