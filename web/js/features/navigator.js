function pinnedIds() {
  try { return new Set(JSON.parse(localStorage.getItem('typst_pins:' + user) || '[]')) }
  catch { return new Set() }
}
function pinItem(id) {
  return { label: pinnedIds().has(id) ? t('nav.unpin') : t('nav.pin'), run() {
    const pins = pinnedIds()
    if (pins.has(id)) pins.delete(id); else pins.add(id)
    lsSet('typst_pins:' + user, JSON.stringify([...pins]))
    paintOwn(); paintShared(lastShared); paintWelcome()
  } }
}

function navDialog(title) {
  const dialog = el('dialog', 'navigator'), head = el('div', 'navHead'), list = el('div', 'navList')
  const close = icoBtn('ibtn', ICO_X)
  close.setAttribute('aria-label', t('common.close')); close.onclick = () => dialog.close()
  head.append(el('strong', null, title), close)
  dialog.setAttribute('aria-label', title)
  dialog.append(head, list)
  dialog.onclose = () => dialog.remove()
  dialog.onclick = e => { if (e.target === dialog) dialog.close() }
  dialog.onkeydown = e => e.stopPropagation()
  document.body.append(dialog)
  return { dialog, list, head }
}

function navPick(title, items, initial = '') {
  const { dialog, list, head } = navDialog(title)
  const input = el('input')
  input.placeholder = title; input.setAttribute('aria-label', title); input.value = initial
  input.autocomplete = 'off'; input.autofocus = true
  head.firstChild.replaceWith(input)
  let selected = 0
  const paint = () => {
    const words = input.value.toLowerCase().trim().split(/\s+/)
    list.replaceChildren(); selected = 0
    const matches = items.filter(item => {
      const key = (item.label + ' ' + (item.detail || '')).toLowerCase()
      return words.every(w => key.includes(w))
    })
    const rank = item => item.label.toLowerCase().startsWith(words[0])
    if (words[0]) matches.sort((a, b) => rank(b) - rank(a))
    for (const item of matches) {
      const row = el('button', 'navRow')
      row.append(el('span', null, item.label), el('small', null, item.detail || ''))
      row.onclick = () => {
        dialog.close()
        Promise.resolve().then(item.run).catch(e => toast(e.message))
      }
      list.append(row)
    }
    if (!list.children.length) list.append(searchEmpty())
    else list.firstChild.classList.add('selected')
    list.scrollTop = 0
  }
  input.oninput = paint
  input.onkeydown = e => {
    if (e.isComposing) return
    if (e.key === 'Enter') { e.preventDefault(); list.children[selected]?.click() }
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
    e.preventDefault()
    const rows = list.children
    rows[selected].classList.remove('selected')
    selected = (selected + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
    rows[selected].classList.add('selected'); rows[selected].scrollIntoView({ block: 'nearest' })
  }
  paint(); dialog.showModal(); input.select()
}

function quickFiles() {
  const pins = pinnedIds(), items = []
  for (const p of projects) {
    const { documents, files } = projectEntries(p)
    const add = (label, run, id) => items.push({ label, run, detail: p.title,
      rank: (pins.has(id) ? 4 : 0) + (p.id === docProject ? 2 : 0) + Number(pins.has(p.id)) })
    for (const d of documents) add([d.folder, d.title].filter(Boolean).join('/'), () => d.id === docId ? switchTab('') : openDoc(d.id), d.id)
    for (const f of files) add(f.path, () => openProjectEntry(p, fileHost(p), f.path))
  }
  for (const m of myTpl) items.push({ label: m.name, detail: t('shortcuts.modules'), rank: 0, run: () => openTpl(m.name) })
  navPick(t('nav.files'), items.sort((a, b) => b.rank - a.rank))
}

function commandPalette() {
  const items = [], labels = new Set()
  function add(label, run, detail) {
    if (labels.has(label)) return
    labels.add(label); items.push({ label, run, detail })
  }
  for (const a of SC_ACTIONS) {
    if (a.id === 'commands' || (a.when && !a.when() && !['editor', 'edit'].includes(a.cat))) continue
    if (['editor', 'edit'].includes(a.cat) && !$('cm').getClientRects().length) continue
    if (a.id.startsWith('find') && a.when && !a.when()) continue
    add(t(a.label), () => {
      if (a.cat === 'editor' || a.cat === 'edit') cm.focus()
      if (!a.when || a.when()) a.run()
    }, window.scKeyLabel(a.id))
  }
  function menu(entries, group = '') {
    for (const item of entries) {
      if (item.head) group = item.head
      if (item.on === false || item.disabled || !item.label) continue
      if (item.submenu) menu(item.submenu(), item.label)
      else if (item.run || item.href) add(item.label, item.run || (() => window.open(item.href, '_blank', 'noopener')), group)
    }
  }
  menu(window.commandMenu())
  const p = projects.find(x => x.id === docProject)
  if (p && docId && !openedTrashed) {
    menu(tabMenuItems(activeFile, activeFile || docTitle), activeFile || docTitle)
    if (projectEditable(p)) menu(projectCreateItems(p, '', $('navToggle')), p.title)
    for (const [id, name] of [[p.id, p.title], [docId, docTitle]]) {
      const item = pinItem(id)
      const what = id === p.id ? t('menu.whatProject') : t('menu.whatDocument')
      add(item.label + ' · ' + what + ': ' + name, item.run)
    }
  }
  for (const button of document.querySelectorAll('#tools button:not([data-menu]), #sugBar button, #pvTools button, header .hr button:not([data-menu])')) {
    const label = button.getAttribute('aria-label') || button.title || button.textContent.trim()
    if (label && !button.disabled && button.getClientRects().length) add(label, () => button.click())
  }
  if (scShown('undoBtn')) add(t('shortcuts.undo'), () => scClick('undoBtn'))
  if (scShown('redoBtn')) add(t('shortcuts.redo'), () => scClick('redoBtn'))
  navPick(t('nav.commands'), items)
}
