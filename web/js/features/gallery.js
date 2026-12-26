// Home and the project dialog share the same palette-aware covers.
function gallerySheet(id) {
  const galleryArt = {
    blank: '',
    cv: '<circle cx="17" cy="18" r="9"/><path d="M31 13h31v4H31zm0 8h20v2H31zM9 36h54v3H9zm0 25h54v3H9z"/><path d="M9 45h50M9 50h42M9 70h50M9 75h38" stroke="currentColor" stroke-width="2" opacity=".5"/>',
    letter: '<path d="M40 10h23v3H40zm5 6h18v2H45zM9 33h24v3H9z"/><path d="M9 43h54M9 48h54M9 53h42M9 63h54M9 68h39M9 80h22" stroke="currentColor" stroke-width="2" opacity=".5"/>',
    report: '<path d="M12 16h29v4H12zm0 9h19v2H12zM12 68h5v10h-5zm9-8h5v18h-5zm9 4h5v14h-5zm9-16h5v30h-5zm9 5h5v25h-5zm9-16h5v41h-5z"/>',
    slides: '<circle cx="66" cy="37" r="27"/><circle cx="82" cy="25" r="22" fill="var(--sheet)" opacity=".55"/><path d="M9 18h30v4H9zm0 8h20v2H9z"/>',
    paper: '<path d="M12 12h48v4H12zm11 8h26v2H23z"/><path d="M10 32h24m4 0h24M10 37h24m4 0h24M10 42h24m4 0h24M10 47h24m4 0h24M10 52h24m4 0h24M10 57h24m4 0h24M10 62h24m4 0h24M10 67h24m4 0h24M10 72h24m4 0h24M10 77h15m13 0h18" stroke="currentColor" stroke-width="1.5" opacity=".5"/>',
    thesis: '<path d="M0 0h7v96H0zm17 19h43v4H17zm0 8h29v4H17zm0 12h21v2H17z"/><g fill="none" stroke="currentColor"><circle cx="60" cy="93" r="36"/><circle cx="60" cy="93" r="30"/><circle cx="60" cy="93" r="24"/><circle cx="60" cy="93" r="18"/><circle cx="60" cy="93" r="12"/></g>',
  }
  const page = el('span', 'wSheet')
  page.dataset.cover = id
  page.innerHTML = `<svg aria-hidden="true" viewBox="0 0 ${id === 'slides' ? '96 54' : '72 96'}" fill="currentColor">${galleryArt[id]}</svg>`
  return page
}
const GALLERY = [
  { id: 'blank', tk: 'gallery.gBlank', sk: 'gallery.gBlankSub', src: '' },
  { id: 'report', tk: 'gallery.gReport', sk: 'gallery.gReportSub', src: '#set page(paper: "a4", margin: 2cm)\n#set text(size: 11pt)\n#set heading(numbering: "1.")\n\n= Introduction\n\nText here …\n' },
  { id: 'slides', tk: 'gallery.gSlides', sk: 'gallery.gSlidesSub', src: '#set page(paper: "presentation-16-9", margin: 1.5cm)\n#set text(size: 20pt)\n\n= Slide 1\n\n- First point\n- Second point\n\n#pagebreak()\n\n= Slide 2\n\nText here …\n' },
  { id: 'paper', tk: 'gallery.gPaper', sk: 'gallery.gPaperSub', src: '#set page(paper: "a4", margin: 2cm)\n#set text(size: 11pt)\n#set heading(numbering: "1.")\n\n= A Short Paper\n\nThis paper shows a heading, inline math $E = m c^2$ and a list:\n\n- First point\n- Second point\n' },
  { id: 'cv', tk: 'gallery.gCv', sk: 'gallery.gCvSub', src: '#set page(paper: "a4", margin: 2cm)\n#align(center)[#text(20pt, weight: "bold")[Jane Doe]]\n#align(center)[jane.doe@example.org]\n\n= Experience\n\n- 2022–now: Engineer at Sample GmbH\n- 2019–2022: Junior Developer\n\n= Education\n\n- 2019: B.Sc. Computer Science\n' },
  { id: 'letter', tk: 'gallery.gLetter', sk: 'gallery.gLetterSub', src: '#set page(paper: "a4", margin: 2.5cm)\n#align(right)[Jane Doe]\n\n#v(1cm)\nDear Ms. Miller,\n\nThank you for your letter. I confirm our meeting next week.\n\n#v(1cm)\nKind regards,\nJane Doe\n' },
  { id: 'thesis', tk: 'gallery.gThesis', sk: 'gallery.gThesisSub', src: '#set page(paper: "a4", margin: 2.5cm, numbering: "1")\n#set heading(numbering: "1.")\n#align(center)[#v(3cm)#text(22pt, weight: "bold")[Thesis Title]#v(0.5cm)Bachelor Thesis]\n#pagebreak()\n= Introduction\n\nMotivation and goals.\n\n= Method\n\nApproach and implementation.\n\n= Conclusion\n\nResults and outlook.\n' },
]
const galleryContent = i => ((+i >= 0 && +i < GALLERY.length) ? GALLERY[+i] : GALLERY[0]).src

function templateGallery(template, project, inp, yes) {
  const rail = el('div', 'galRail'), stage = el('div', 'galStage')
  const grid = el('div'); grid.id = 'galGrid'
  const caption = el('div', 'galCap', t('gallery.galLabel'))
  grid.setAttribute('role', 'group'); grid.setAttribute('aria-label', caption.textContent)
  rail.append(caption, grid)
  const cover = el('div', 'galCover')
  stage.append(cover)
  let selected, upload = null, universe = null
  function select(button) {
    upload?.clear(); universe?.clear()
    selected = button
    for (const row of grid.children) {
      row.setAttribute('aria-pressed', String(row === button))
      row.tabIndex = row === button ? 0 : -1
    }
    const g = GALLERY[+button.value], sub = el('div', 'galSub')
    sub.append(el('b', null, t(g.tk)), el('span', null, t(g.sk)))
    cover.replaceChildren(gallerySheet(g.id), sub)
  }
  GALLERY.forEach((g, i) => {
    const row = el('button', 'galRow')
    row.value = i
    row.append(gallerySheet(g.id), t(g.tk))
    row.onclick = () => select(row)
    grid.append(row)
  })
  grid.onkeydown = e => {
    const i = Number(e.target.value), last = grid.childElementCount - 1
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: last }[e.key]
    if (next == null) return
    e.preventDefault()
    const row = grid.children[Math.max(0, Math.min(last, next))]
    select(row); row.focus()
  }
  select(grid.children[GALLERY.findIndex(g => g.id === template)] || grid.firstChild)
  const focus = () => selected.focus()
  if (project) {
    const mark = (button, active) => {
      cover.hidden = active
      button.setAttribute('aria-pressed', String(active))
      selected.setAttribute('aria-pressed', String(!active))
    }
    const open = icoBtn('galRow', welcomeIcon(wIco('upload'), 16)); open.append(t('gallery.upload'))
    upload = projectUploadPanel(inp, yes, active => { if (active) universe.clear(); upload.pane.hidden = !active; mark(open, active) }, focus)
    open.setAttribute('aria-pressed', 'false')
    open.onclick = () => upload.open()
    const browse = icoBtn('galRow', welcomeIcon('<circle cx="7" cy="7" r="4.3"/><path d="M10.3 10.3L13.5 13.5"/>', 16)); browse.append(t('gallery.more'))
    universe = universePanel(inp, yes, active => { if (active) upload.clear(); mark(browse, active) })
    browse.setAttribute('aria-pressed', 'false')
    browse.onclick = () => universe.open()
    const foot = el('div', 'galFoot'); foot.append(browse, open)
    rail.append(foot); stage.append(upload.pane, universe.pane)
  }
  return {
    rail, stage, focus,
    choose: file => upload.choose([file]),
    convert: () => !!upload?.convert(),
    result: () => upload?.result() || { title: inp.value, tpl: selected.value },
    close: () => { rail.remove(); stage.remove(); upload?.close() },
  }
}

function projectUploadPanel(inp, yes, setActive, focusTemplate) {
  const pane = el('div', 'galUpload'); pane.hidden = true
  const pick = el('input'); pick.type = 'file'; pick.accept = '.zip,.typ' + (importReady ? ',.docx,.md,.markdown,.tex' : ''); pick.hidden = true
  const row = el('div', 'galFile')
  const drop = el('button', 'galDrop'), icon = el('span', 'galIco')
  const formats = importReady ? t('import.formats') : t('gallery.formats', { mb: PROJECT_ZIP_MB })
  const name = el('b'), hint = el('span')
  const info = el('span', 'galInfo'); info.append(name, hint)
  const browse = el('span', 'btn', t('gallery.browse'))
  const remove = el('button', 'galRemove', t('gallery.remove'))
  const status = el('div', 'galStatus'); status.setAttribute('role', 'status')
  drop.append(icon, info, browse); row.append(drop, remove); pane.append(pick, row, status)

  const defaultName = inp.value
  let suggested = defaultName, active = false, file = null, preview = null, converts = false, main = null
  function reset() {
    preview = main = null; converts = false
    pane.querySelector('.zipDocs')?.remove()
    status.replaceChildren(); status.classList.remove('error')
    row.classList.toggle('has', !!file)
    remove.hidden = !file; browse.hidden = !!file
    drop.title = file ? t('gallery.replace') : ''
    icon.innerHTML = file ? welcomeIcon(wIco('doc'), 16) : welcomeIcon(wIco('upload'), 24)
    name.textContent = file ? file.name : t('gallery.drop')
    hint.textContent = file ? fmtSize(file.size) : formats
  }
  function open(f = null) {
    if (active && !f) return
    active = true; file = f
    reset(); setActive(true)
    yes.disabled = true; yes.textContent = t('docs.zipImport')
  }
  function clear() {
    if (!active) return
    active = false; file = null
    reset(); setActive(false)
    if (inp.value === suggested) inp.value = defaultName
    suggested = defaultName
    yes.textContent = t('gallery.createProject'); yes.disabled = false
  }
  remove.onclick = () => { clear(); focusTemplate() }

  const creating = () => document.querySelector('.galRail').inert // a project is on its way
  async function choose(files) {
    const f = files[0]
    if (!f || creating()) return
    open(f)
    const zip = /\.zip$/i.test(f.name)
    const text = importable(f.name)
    const valid = files.length === 1 && (zip || text || /\.typ$/i.test(f.name))
    if (!valid || (!zip && f.size > (text ? IMPORT_MB * 1024 * 1024 : TEXT_MAX))) {
      if (inp.value === suggested) inp.value = defaultName
      suggested = defaultName
      status.classList.add('error')
      status.textContent = !valid ? t(importReady ? 'import.invalid' : 'gallery.invalid') : text ? t('import.tooLarge', { mb: IMPORT_MB }) : t('gallery.maxTyp')
      return
    }
    const title = f.name.replace(/\.(zip|typ|docx|md|markdown|tex)$/i, '').slice(0, 100)
    if (!inp.value.trim() || inp.value === suggested) inp.value = title
    suggested = title
    if (zip) {
      status.textContent = t('gallery.reading')
      try {
        const result = await zipPreview(f)
        // A replacement or a closed dialog invalidates a pending preview.
        if (file !== f || !pane.isConnected) return
        converts = !!result.texts.length
        if (result.texts.length > 1) { main = mainFileChoice(result.texts); pane.append(main.box) }
        if (converts) status.textContent = importNote(f, result.texts[0])
        else { preview = result; status.replaceChildren(); pane.append(result.box) }
        if (result.count > 1) hint.textContent = t('gallery.zipSize', { n: result.count, size: fmtSize(f.size) })
      } catch (e) {
        if (file === f) { status.classList.add('error'); status.textContent = e.message }
        return
      }
    }
    if (text) { converts = true; status.textContent = importNote(f) }
    yes.disabled = false
  }
  function busy(on) {
    const rail = document.querySelector('.galRail')
    if (on && document.activeElement !== inp) $('mNo').focus() // a disabled button would lose the focus to the page
    $('mNo').onkeydown = on ? e => { if (e.repeat) e.preventDefault() } : null // Enter still held down on Import must not close it
    yes.disabled = row.inert = inp.readOnly = on
    if (main) main.box.inert = on
    if (rail) rail.inert = on
    $('mNo').textContent = t(on ? 'common.close' : 'common.cancel') // closing does not stop the conversion
  }
  function convert() { // the dialog stays open, so a failed file can be tried again
    if (converts && !creating()) convertFile(file, inp.value.trim() || suggested).catch(e => toast(e.message))
    return converts
  }
  async function convertFile(f, title) {
    const who = user, wait = el('p', 'galWait')
    busy(true)
    wait.append(el('span', 'spin'), t('import.converting'))
    status.classList.remove('error'); status.replaceChildren(wait, t('import.wait'))
    let result
    try { result = await importFile(f, title, main?.value()) } catch (e) {
      if (!pane.isConnected) { if (user === who) toast({ title: t('import.notImported', { name: title }), description: e.message, type: 'error', duration: 15000 }); return }
      busy(false)
      status.classList.add('error'); status.textContent = e.message
      if (document.activeElement !== inp) yes.focus()
      return
    }
    if (user !== who) return
    if (pane.isConnected) { askRes(); return openImportedFile(result) }
    await sidebar() // closed meanwhile: keep what is open
    toast({ title: t('import.imported', { name: title }), type: 'success', duration: 15000, action: { label: t('import.open'), onClick: () => openImportedFile(result).catch(e => toast(e.message)) } })
  }
  drop.onclick = () => pick.click()
  pick.onchange = () => { choose(pick.files); pick.value = '' }
  // A file can land anywhere on the dialog, whichever template is showing.
  const card = $('mCard')
  card.ondragover = e => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault(); card.classList.toggle('over', !creating())
  }
  card.ondragleave = e => { if (!card.contains(e.relatedTarget)) card.classList.remove('over') }
  card.ondrop = e => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault(); card.classList.remove('over'); choose(e.dataTransfer.files)
  }
  return {
    pane, clear, choose, convert, open: () => open(),
    result: () => file && { file, documents: preview?.selected(), title: inp.value.trim() || suggested },
    close: () => { card.ondragover = card.ondragleave = card.ondrop = null; card.classList.remove('over'); busy(false) },
  }
}
