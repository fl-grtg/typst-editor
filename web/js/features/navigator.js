function pinnedIds() {
  try { return new Set(JSON.parse(localStorage.getItem('typst_pins:' + user) || '[]')) }
  catch { return new Set() }
}
const navPinIcon = svgI('<path d="M5 2h6l-1 5 2.5 2v1H3.5V9L6 7zM8 10v4"/>')
function movePins(project, from, to) {
  const pins = [...pinnedIds()]
  lsSet('typst_pins:' + user, JSON.stringify(pins.map(key => {
    for (const kind of ['file', 'folder']) {
      const prefix = `${kind}:${project}:`, old = prefix + from
      if (key === old || key.startsWith(old + '/')) return prefix + to + key.slice(old.length)
    }
    return key
  })))
}
function pinItem(id, pinned = pinnedIds().has(id)) {
  return { label: pinned ? t('nav.unpin') : t('nav.pin'), run() {
    const pins = pinnedIds()
    if (pins.has(id)) pins.delete(id); else pins.add(id)
    lsSet('typst_pins:' + user, JSON.stringify([...pins]))
    // Move a project with all its children, not its header across the other rows.
    const selector = projects.some(p => p.id === id) ? '#nav .project-group' : '#side [data-pin-id]'
    const positions = new Map()
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const row of document.querySelectorAll(selector)) {
        if (row.offsetHeight) positions.set(row.dataset.pinId || row.dataset.projectId, row.getBoundingClientRect().top)
      }
    }
    paintOwn(); paintShared(lastShared); paintWelcome()
    const rows = [...document.querySelectorAll(selector)]
    const target = rows.find(row => (row.dataset.pinId || row.dataset.projectId) === id)
    if (!target || !positions.has(id)) return
    const distance = positions.get(id) - target.getBoundingClientRect().top
    if (!distance) return
    const duration = Math.min(250, 180 + Math.abs(distance) * .15)
    for (const row of rows) {
      const key = row.dataset.pinId || row.dataset.projectId
      if (!positions.has(key)) continue
      const dy = positions.get(key) - row.getBoundingClientRect().top
      if (!dy) continue
      // The pinned block fades out before its neighbours move, then lands in the gap.
      const start = `translateY(${dy}px)`
      const frames = dy * distance > 0
        ? [{ transform: start, opacity: 1 }, { transform: start, opacity: 0, offset: .22 },
          { transform: 'none', opacity: 0, offset: .7 }, { transform: 'none', opacity: 1 }]
        : [{ transform: start, offset: 0 }, { transform: start, offset: .22, easing: 'ease-in-out' },
          { transform: 'none', offset: .7 }, { transform: 'none' }]
      row.classList.add('pinMoving')
      const motion = row.animate(frames, duration)
      motion.onfinish = motion.oncancel = () => row.classList.remove('pinMoving')
    }
  } }
}
function pinButton(row, id, pins) {
  row.dataset.pinId = id
  const pinned = pins.has(id), item = pinItem(id, pinned)
  const b = projectAction(row, navPinIcon, item.label, item.run)
  b.classList.add('pinBtn'); b.classList.toggle('pinned', pinned)
  b.setAttribute('aria-pressed', String(pinned))
  row.insertBefore(b, row.querySelector('.mini[data-side-menu]'))
}
async function showPinnedFolder(p, path) {
  await openProject(p)
  if (docProject !== p.id) return
  clearSearch()
  revealProject(p.id)
  for (const dir of folderParents(path)) shut.delete(`folder:${p.id}:${dir}`)
  saveShut(); setSide(matchMedia('(max-width:720px)').matches)
  const root = wsShown ? $('wsFiles') : $('nav')
  const row = root.querySelector(`[data-project-id="${CSS.escape(p.id)}"] [data-folder-path="${CSS.escape(path)}"]`)
  row?.scrollIntoView({ block: 'nearest' }); row?.querySelector('b')?.focus()
}

function navDialog(title) {
  const dialog = el('dialog', 'navigator'), head = el('div', 'navHead'), list = el('div', 'navList')
  const close = icoBtn('ibtn', ICO_X)
  close.setAttribute('aria-label', t('common.close')); close.onclick = () => dialog.close()
  head.append(el('strong', null, title), close)
  dialog.setAttribute('aria-label', title)
  dialog.append(head, list)
  const fade = () => {
    const top = list.scrollTop, bottom = list.scrollHeight - list.clientHeight - top
    list.classList.toggle('moreAbove', top > 1)
    list.classList.toggle('moreBelow', bottom > 1)
  }
  const resize = new ResizeObserver(fade)
  resize.observe(list)
  list.onscroll = fade
  dialog.onclose = () => { resize.disconnect(); dialog.remove() }
  dialog.onclick = e => { if (e.target === dialog) dialog.close() }
  dialog.onkeydown = e => e.stopPropagation()
  document.body.append(dialog)
  return { dialog, list, head, fade }
}

const navIcons = {
  search: svgI('<circle cx="7" cy="7" r="4.8"/><path d="m10.5 10.5 3.5 3.5"/>'),
  files: svgI('<path d="M2 4h5l1.5 2H14v7H2z"/>'),
  definition: svgI('<path d="M2 13V8a3 3 0 0 1 3-3h8M10 2l3 3-3 3"/>'),
  citations: welcomeIcon(wIco('book')),
  rename: ICO_EDIT, edit: ICO_EDIT, document: welcomeIcon(wIco('doc')),
  prevTab: ICO_PREV, nextTab: ICO_NEXT, undo: ICO_UNDO, newProject: ICO_PLUS,
  replace: svgI('<path d="M2 5h12l-3-3M14 11H2l3 3"/>'),
  editor: svgI(TOOL_ICONS.source), view: svgI('<rect x="2" y="3" width="12" height="10" rx="2"/><path d="M8 3v10"/>'),
  preview: svgI('<path d="M1 8Q8 -2 15 8Q8 18 1 8z"/><circle cx="8" cy="8" r="2"/>'),
  nav: svgI('<path d="m2 7 12-5-5 12-2-5z"/>'),
  action: svgI('<path d="m3 4 4 4-4 4m5 0h5"/>'),
}
function navGlyph(svg) {
  const icon = el('span', 'navIcon'); icon.innerHTML = svg; return icon
}
function navPick(title, items, initial = '') {
  const { dialog, list, head, fade } = navDialog(title)
  dialog.classList.add('navPicker')
  const input = el('input')
  input.placeholder = title; input.setAttribute('aria-label', title); input.value = initial
  input.autocomplete = 'off'; input.autofocus = true
  head.firstChild.replaceWith(navGlyph(navIcons.search), input)
  const foot = el('div', 'navKeys')
  foot.append(el('kbd', null, '↑'), el('kbd', null, '↓'), t('nav.navigate'), el('kbd', null, 'Enter'), t('nav.select'), el('kbd', null, 'Esc'), t('common.close'))
  dialog.append(foot)
  let selected = -1, rows = []
  const choose = i => {
    rows[selected]?.classList.remove('selected')
    selected = i
    if (i < 0) { input.removeAttribute('aria-activedescendant'); return }
    rows[i].classList.add('selected')
    input.setAttribute('aria-activedescendant', rows[i].id)
  }
  const paint = () => {
    const words = input.value.toLowerCase().trim().split(/\s+/)
    list.replaceChildren(); selected = 0; rows = []; input.removeAttribute('aria-activedescendant')
    const matches = items.filter(item => {
      const key = [item.label, item.detail, item.group, item.kbd].join(' ').toLowerCase()
      return words.every(w => key.includes(w))
    })
    const rank = item => item.label.toLowerCase().startsWith(words[0])
    if (words[0]) matches.sort((a, b) => rank(b) - rank(a))
    let group = ''
    for (const item of matches) {
      if (!words[0] && item.group && item.group !== group) {
        group = item.group; list.append(el('div', 'navGroup', group))
      }
      const row = el('button', 'navRow')
      const icon = el('span', 'navIcon'), text = el('span', 'navTitle')
      if (item.ext) { icon.classList.add('navType'); icon.dataset.ext = item.ext; icon.textContent = item.ext.slice(0, 4) }
      else icon.innerHTML = item.icon || navIcons.action
      text.append(el('span', null, item.label))
      if (item.detail && (words[0] || item.detail !== item.group)) text.append(el('small', null, item.detail))
      row.append(icon, text)
      if (item.pinned) row.append(navGlyph(navPinIcon))
      if (item.kbd) row.append(el('kbd', null, item.kbd))
      const i = rows.length
      row.id = 'navChoice' + i; rows.push(row)
      row.onfocus = () => choose(i)
      row.onclick = () => {
        dialog.close()
        Promise.resolve().then(item.run).catch(e => toast(e.message))
      }
      list.append(row)
    }
    if (!rows.length) list.append(searchEmpty())
    else choose(0)
    list.scrollTop = 0
    fade()
  }
  dialog.onpointermove = e => {
    if (e.pointerType === 'touch') return
    const i = rows.indexOf(e.target.closest('.navRow'))
    if (i !== selected) choose(i)
  }
  dialog.onpointerleave = e => { if (e.pointerType !== 'touch') choose(-1) }
  input.oninput = paint
  input.onkeydown = e => {
    if (e.isComposing || !rows.length) return
    if (e.key === 'Enter') { e.preventDefault(); rows[Math.max(0, selected)].click() }
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
    e.preventDefault()
    choose(e.key === 'ArrowDown' ? (selected + 1) % rows.length : selected <= 0 ? rows.length - 1 : selected - 1)
    rows[selected].scrollIntoView({ block: 'nearest' })
  }
  paint(); dialog.showModal(); input.select()
}

function quickFiles() {
  const pins = pinnedIds(), items = []
  for (const p of projects) {
    const { documents, files } = projectEntries(p)
    const add = (label, run, id) => items.push({ label: label.split('/').pop(), run, group: pins.has(id) ? t('nav.pinned') : p.title,
      detail: [p.title, folderParent(label)].filter(Boolean).join(' / '), pinned: pins.has(id), ext: id.startsWith('file:') ? fileExt(label) : 'typ', icon: navIcons.document,
      rank: (pins.has(id) ? 4 : 0) + (p.id === docProject ? 2 : 0) + Number(pins.has(p.id)) })
    for (const d of documents) add([d.folder, d.title].filter(Boolean).join('/'), () => d.id === docId ? switchTab('') : openDoc(d.id), d.id)
    for (const f of files) add(f.path, () => openProjectEntry(p, fileHost(p), f.path), `file:${p.id}:${f.path}`)
  }
  for (const m of myTpl) items.push({ label: m.name, group: t('shortcuts.modules'), ext: fileExt(m.name), rank: -1, run: () => openTpl(m.name) })
  navPick(t('nav.files'), items.sort((a, b) => b.rank - a.rank))
}

function commandPalette() {
  const items = [], labels = new Set()
  const rail = { home: 'home', allProjects: 'docs', currentProject: 'ws', modules: 'modules', trash: 'trash', toggleTheme: 'theme' }
  function add(label, run, group = t('nav.actions'), kbd = '', icon = null) {
    if (labels.has(label) || label === t('nav.commands')) return
    labels.add(label); items.push({ label, run, group, kbd, icon })
  }
  for (const a of SC_ACTIONS) {
    if (a.id === 'commands' || (a.when && !a.when() && !['editor', 'edit'].includes(a.cat))) continue
    if (['editor', 'edit'].includes(a.cat) && !$('cm').getClientRects().length) continue
    if (a.id.startsWith('find') && a.when && !a.when()) continue
    const icon = rail[a.id] && document.querySelector(`.sbRail [data-rail="${rail[a.id]}"] svg`)?.outerHTML
    add(t(a.label), () => {
      if (a.cat === 'editor' || a.cat === 'edit') cm.focus()
      if (!a.when || a.when()) a.run()
    }, t(SC_CATS.find(cat => cat.id === a.cat).label), window.scKeyLabel(a.id), icon || navIcons[a.id] || navIcons[a.cat])
  }
  function menu(entries, group = '') {
    for (const item of entries) {
      if (item.head) group = item.head
      if (item.on === false || item.disabled || !item.label) continue
      if (item.submenu) menu(item.submenu(), item.label)
      else if (item.run || item.href) add(item.label, item.run || (() => window.open(item.href, '_blank', 'noopener')), group || undefined, item.kbd, item.icon)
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
