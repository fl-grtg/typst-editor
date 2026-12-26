function pinnedIds() {
  return new Set(projects.flatMap(p => p.pins || []))
}
async function importLocalPins(list) {
  const who = user, key = 'typst_pins:' + who
  let old
  try { old = JSON.parse(localStorage.getItem(key)) } catch { return }
  if (!Array.isArray(old) || !old.length) return
  const remaining = new Set(old)
  for (const p of list) {
    const pending = [p.id, ...p.documents.map(d => d.id), ...p.files.map(f => `file:${p.id}:${f.path}`),
      ...projectFolderPaths(p).map(path => `folder:${p.id}:${path}`)].filter(id => remaining.has(id))
    while (pending.length) {
      const items = pending.splice(0, 1000)
      try {
        const saved = await api('POST', `/api/projects/${p.id}/pins`, { user: who, items, action: 'import' })
        p.pins = saved.pins
        for (const id of saved.items) remaining.delete(id)
        if (remaining.size) localStorage.setItem(key, JSON.stringify([...remaining]))
        else { localStorage.removeItem(key); return }
      } catch (e) { toast(e.message); return }
    }
  }
}
const navPinIcon = svgI('<path d="M5 2h6l-1 5 2.5 2v1H3.5V9L6 7zM8 10v4"/>')
function pinPositions(before, selector, key) {
  const positions = new Map()
  if (before?.offsetHeight) {
    for (const row of before.parentElement.querySelectorAll(':scope > ' + selector)) {
      positions.set(row.dataset[key], row.getBoundingClientRect().top)
    }
  }
  return positions
}
function animatePinMove(target, selector, key, id, positions) {
  if (!positions.size) return
  const after = document.querySelector(target)
  const parent = after?.parentElement || [...document.querySelectorAll(selector)].find(row => positions.has(row.dataset[key]))?.parentElement
  if (!parent) return
  const box = after?.getBoundingClientRect()
  const distance = after && positions.has(id) ? positions.get(id) - box.top : 0
  // Measure the whole reorder before starting any transforms. A folder and its
  // expanded descendants are flat siblings travelling the same distance.
  const bounds = parent.getBoundingClientRect(), moves = []
  let bottom = box?.bottom || 0
  for (const row of parent.querySelectorAll(':scope > ' + selector)) {
    const prev = positions.get(row.dataset[key])
    if (prev == null) continue
    const rect = row.getBoundingClientRect(), dy = prev - rect.top
    if (!dy) continue
    const lifted = distance !== 0 && dy * distance > 0
    if (lifted) bottom = Math.max(bottom, rect.bottom)
    moves.push({ row, dy, lifted })
  }
  if (!moves.length && !(after && !positions.has(id))) return
  const maxDistance = Math.abs(distance) || Math.max(0, ...moves.map(m => Math.abs(m.dy)))
  const timing = { duration: Math.min(380, 210 + maxDistance * .45), easing: 'cubic-bezier(.22,.68,.22,1)' }
  const slide = dy => [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }]
  if (after && !positions.has(id)) {
    after.classList.add('pinMoving')
    const enter = after.animate([{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'translateY(0)' }], timing)
    enter.onfinish = enter.oncancel = () => after.classList.remove('pinMoving')
  }
  if (distance && box) {
    const lift = el('div', 'pinLift')
    Object.assign(lift.style, { left: box.left - bounds.left + 'px', top: box.top - bounds.top + 'px',
      width: box.width + 'px', height: bottom - box.top + 'px' })
    parent.append(lift)
    const motion = lift.animate(slide(distance), timing)
    motion.onfinish = motion.oncancel = () => lift.remove()
  }
  for (const { row, dy, lifted } of moves) {
    row.classList.add('pinMoving')
    if (lifted) row.classList.add('pinRaised')
    const animation = row.animate(slide(dy), timing)
    animation.onfinish = animation.oncancel = () => row.classList.remove('pinMoving', 'pinRaised')
  }
}
function pinItem(pid, id, pinned = pinnedIds().has(id)) {
  return { label: pinned ? t('nav.unpin') : t('nav.pin'), async run() {
    let saved
    try {
      saved = await api('POST', `/api/projects/${pid}/pins`, { user, items: [id], action: pinned ? 'unpin' : 'pin' })
      if (!saved.items.length) return sidebarFresh()
    } catch (e) { toast(e.message); return }
    const p = projects.find(x => x.id === pid)
    if (!p) return
    p.pins = saved.pins
    const esc = CSS.escape(id)
    const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches
    const project = pid === id
    const key = project ? 'projectId' : 'pinId'
    const selector = project ? '.project-group' : '[data-pin-id]'
    const target = project ? `#nav .project-group[data-project-id="${esc}"]` : `#side [data-pin-id="${esc}"]`
    const positions = motion ? pinPositions(document.querySelector(target), selector, key) : new Map()
    const wSel = '.wDocTile[data-project-id]'
    const wTarget = `#welcome .wDocTile[data-project-id="${esc}"]`
    const wPositions = motion && project && welcomeOn()
      ? pinPositions(document.querySelector(wTarget) || document.querySelector(`#welcome ${wSel}`), wSel, 'projectId')
      : new Map()
    paintOwn(); paintShared(lastShared); paintWelcome()
    animatePinMove(target, selector, key, id, positions)
    animatePinMove(wTarget, wSel, 'projectId', id, wPositions)
  } }
}
function pinButton(row, pid, id, pins) {
  row.dataset.pinId = id
  const pinned = pins.has(id), item = pinItem(pid, id, pinned)
  const b = projectAction(row, navPinIcon, item.label, item.run)
  b.classList.add('pinBtn'); b.classList.toggle('pinned', pinned)
  b.setAttribute('aria-pressed', String(pinned))
}

function navDialog(title) {
  const dialog = el('dialog', 'navigator'), head = el('div', 'navHead'), list = el('div', 'navList')
  const close = icoBtn('ibtn', ICO_X)
  close.setAttribute('aria-label', t('common.close')); close.onclick = () => dialog.close()
  head.append(close)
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
  heading: svgI('<path d="M4 3v10M12 3v10M4 8h8"/>'),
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
function navField(icon, input) {
  const field = el('label', 'navField')
  field.append(navGlyph(icon), input)
  return field
}
function navFuzzyScore(label, word) {
  let end = 0, gaps = 0
  for (const ch of word) {
    const at = label.indexOf(ch, end)
    if (at < 0) return 0
    if (end) gaps += at - end
    end = at + ch.length
  }
  return 1 / (1 + gaps)
}
function navMatches(items, query, fuzzy) {
  if (!query) return items
  const words = query.split(/\s+/), matches = []
  for (const item of items) {
    const label = item.label.toLowerCase()
    const meta = [item.project?.title, item.detail, item.group, item.kbd].join(' ').toLowerCase()
    let score = Number(label.startsWith(words[0]))
    if (fuzzy && label === query) score++
    for (const word of words) {
      if (label.includes(word)) score += fuzzy ? 3 : 2
      else if (meta.includes(word)) score += 2
      else {
        const match = fuzzy && navFuzzyScore(label, word)
        if (!match) { score = 0; break }
        score += match
      }
    }
    if (score) matches.push({ item, score })
  }
  // Stable ties retain pin and current-project priority.
  return matches.sort((a, b) => b.score - a.score).map(m => m.item)
}
function navPick(title, items, initial = '', fuzzy = false) { // items: a list, or a function that finds and groups them for a query
  const { dialog, list, head, fade } = navDialog(title)
  dialog.classList.add('navPicker')
  const input = el('input'), find = typeof items === 'function' && items
  list.id = 'navChoices'; list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', title)
  input.setAttribute('role', 'combobox'); input.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-controls', list.id); input.setAttribute('aria-autocomplete', 'list')
  input.placeholder = title; input.setAttribute('aria-label', title); input.value = initial
  input.autocomplete = 'off'; input.autofocus = true
  input.setAttribute('aria-description', `↑ ↓ ${t('nav.navigate')}, Enter ${t('nav.select')}, Esc ${t('common.close')}`)
  head.prepend(navField(navIcons.search, input))
  let selected = -1, rows = []
  const choose = i => {
    rows[selected]?.classList.remove('selected'); rows[selected]?.setAttribute('aria-selected', 'false')
    selected = i
    if (i < 0) { input.removeAttribute('aria-activedescendant'); return }
    rows[i].classList.add('selected'); rows[i].setAttribute('aria-selected', 'true')
    input.setAttribute('aria-activedescendant', rows[i].id)
  }
  const paint = () => {
    const query = find ? input.value.trim() : input.value.toLowerCase().trim()
    list.replaceChildren(); selected = 0; rows = []; input.removeAttribute('aria-activedescendant')
    const shown = find ? find(query) : navMatches(items, query, fuzzy), first = query ? 0 : Math.max(0, shown.findIndex(item => item.chosen))
    let group = ''
    for (const item of shown) {
      const groupKey = item.pinned ? item.group : item.project || item.group
      if ((!query || find) && item.group && groupKey !== group) {
        group = groupKey
        const heading = el('div', 'navGroup', item.group); heading.setAttribute('role', 'presentation')
        if (item.project && !item.pinned) heading.prepend(navGlyph(projectIcon(item.project)))
        list.append(heading)
      }
      const row = el('button', 'navRow'); row.type = 'button'; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', 'false')
      if (item.divide) row.classList.add('divide')
      const text = el('span', 'navTitle')
      text.append(item.file ? nameSplitEl('', item.label) : el('span', null, item.label))
      const showProject = item.project && (query || item.pinned)
      const path = showProject ? [item.project.title, item.detail].filter(Boolean).join(' / ') : item.detail
      if (path) {
        const detail = el('small', null, path)
        if (showProject) detail.prepend(navGlyph(projectIcon(item.project)))
        text.append(detail)
      }
      row.append(navGlyph(item.icon || navIcons.action), text)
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
    else choose(first)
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
  paint(); dialog.showModal(); input.setSelectionRange(find ? initial.length : 0, input.value.length) // typing goes on behind a prefix
  return { dialog, input, refresh() { if (selected < 1) paint() } } // rows that arrive late must not move the chosen one
}

function fileItems() { // every document and file of every project, then the global modules
  const pins = pinnedIds(), items = []
  for (const p of projects) {
    const { documents, files } = projectEntries(p)
    const add = (label, run, id) => items.push({ label: label.split('/').pop(), run, project: p, key: id, group: pins.has(id) ? t('nav.pinned') : p.title,
      detail: folderParent(label), pinned: pins.has(id), file: true, icon: navIcons.document,
      rank: (pins.has(id) ? 4 : 0) + (p.id === docProject ? 2 : 0) + Number(pins.has(p.id)) })
    for (const d of documents) add([d.folder, d.title].filter(Boolean).join('/'), async () => {
      if (d.id !== docId) return openDoc(d.id)
      if (await switchTab('')) revealDrawerFile()
    }, d.id)
    for (const f of files) add(f.path, () => openProjectEntry(p, fileHost(p), f.path), `file:${p.id}:${f.path}`)
  }
  for (const m of myTpl) items.push({ label: m.name, key: 'module:' + m.name, group: t('shortcuts.modules'), file: true, icon: navIcons.document, rank: -1, run: () => openTpl(m.name) })
  return items.sort((a, b) => b.rank - a.rank)
}

function commandItems() { // what can be done right now: shortcuts, menus, visible buttons and the settings
  const items = [], labels = new Set()
  const rail = { home: 'home', allProjects: 'docs', currentProject: 'ws', projectComments: 'review', sources: 'sources', modules: 'modules', trash: 'trash', toggleTheme: 'theme' }
  function add(label, run, group = t('nav.actions'), kbd = '', icon = null, extra = null) {
    if (labels.has(label)) return
    labels.add(label); items.push({ label, run, group, kbd, icon, ...extra })
  }
  for (const a of SC_ACTIONS) {
    if (a.id === 'save' && !window.canSaveNow()) continue
    const editor = a.cat === 'editor' || a.cat === 'edit'
    if (['quick', 'commands', 'files'].includes(a.id) || (editor && !$('cm').getClientRects().length)) continue
    if (!editor || a.id.startsWith('find')) {
      if (a.when && !a.when()) continue
    } else if (cm.state.readOnly && !['toggleFold', 'foldAll', 'unfoldAll'].includes(a.id)) continue
    const icon = rail[a.id] && document.querySelector(`.sbRail [data-rail="${rail[a.id]}"] svg`)?.outerHTML
    add(t(a.label), () => {
      if (editor) cm.focus()
      if (!a.when || a.when()) a.run()
    }, t(SC_CATS.find(cat => cat.id === a.cat).label), window.scKeyLabel(a.id), icon || navIcons[a.id] || navIcons[a.cat], { id: a.id })
  }
  function menu(entries, group = '') {
    for (const item of entries) {
      if (item.head) group = item.head
      if (item.on === false || item.disabled || !item.label) continue
      if (item.submenu) menu(item.submenu(), item.label)
      else if (item.run || item.href) add(item.label, item.run || (() => window.open(item.href, '_blank', 'noopener')), group || undefined, item.kbd, item.icon, { danger: item.danger })
    }
  }
  menu(window.commandMenu())
  const p = projects.find(x => x.id === docProject)
  if (p && docId && !openedTrashed) {
    menu(tabMenuItems(activeFile, activeFile || docTitle), activeFile || docTitle)
    if (projectEditable(p)) menu(projectCreateItems(p, '', $('navToggle')), p.title)
    for (const [id, name] of [[p.id, p.title], [docId, docTitle]]) {
      const item = pinItem(p.id, id)
      const what = id === p.id ? t('menu.whatProject') : t('menu.whatDocument')
      add(item.label + ' · ' + what + ': ' + name, item.run)
    }
  }
  for (const button of [...document.querySelectorAll('#tools button:not([data-menu]), #sugBar button, header .hr button:not([data-menu])'), ...$('pvTools').querySelectorAll('button')]) {
    const label = button.getAttribute('aria-label') || button.title || button.textContent.trim()
    if (label && !button.disabled && button.getClientRects().length) add(label, () => button.click())
  }
  if (scShown('undoBtn')) add(t('shortcuts.undo'), () => scClick('undoBtn'))
  if (scShown('redoBtn')) add(t('shortcuts.redo'), () => scClick('redoBtn'))
  for (const [id, key] of SETTINGS_CATS) {
    const icon = svgI(settingsIcons[id] || settingsIcons.editor), section = t(key), title = t('settings.title')
    add(title + ': ' + section, () => window.openSettingsCategory(id), title, '', icon)
    for (const name of SETTINGS_IN[id] || []) add(title + ': ' + t(name), () => window.openSettingsCategory(id), title + ' / ' + section, '', icon)
  }
  return items
}
