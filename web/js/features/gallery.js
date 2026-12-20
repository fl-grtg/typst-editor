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

function templateGallery(template) {
  const pane = el('div', 'galPane')
  const label = el('div', 'galLabel', t('gallery.galLabel'))
  const browser = el('div', 'galBrowser')
  const preview = el('div', 'galPreview')
  const detail = el('div', 'galDetail'); detail.setAttribute('aria-live', 'polite')
  const grid = el('div'); grid.id = 'galGrid'
  grid.setAttribute('role', 'group'); grid.setAttribute('aria-label', label.textContent)
  browser.append(grid, preview); pane.append(label, browser)
  function select(button) {
    if (button.classList.contains('on')) return
    for (const card of grid.children) {
      card.classList.toggle('on', card === button)
      card.setAttribute('aria-pressed', String(card === button))
      card.tabIndex = card === button ? 0 : -1
    }
    const g = GALLERY[button.value]
    preview.replaceChildren(gallerySheet(g.id), detail)
    detail.textContent = t(g.sk)
  }
  GALLERY.forEach((g, i) => {
    const card = el('button', 'pk', t(g.tk))
    card.value = i
    card.onclick = () => select(card)
    grid.append(card)
  })
  grid.onkeydown = e => {
    const i = Number(e.target.value), last = grid.childElementCount - 1
    const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: last }[e.key]
    if (next == null) return
    e.preventDefault()
    const card = grid.children[Math.max(0, Math.min(last, next))]
    select(card); card.focus()
  }
  select(grid.children[GALLERY.findIndex(g => g.id === template)] || grid.firstChild)
  return pane
}

function projectUploadPanel(label, inp, gallery, yes) {
  const modes = el('div', 'galModes')
  modes.setAttribute('role', 'group'); modes.setAttribute('aria-label', t('docs.newProject'))
  const start = icoBtn('galMode', svgI(wIco('new'))), upload = icoBtn('galMode', svgI(wIco('upload')))
  start.append(t('gallery.start')); upload.append(t('gallery.upload'))
  modes.append(start, upload); label.before(modes)

  const pane = el('div', 'galUpload')
  const pick = el('input'); pick.type = 'file'; pick.accept = '.zip,.typ'; pick.hidden = true
  const drop = icoBtn('galDrop', welcomeIcon(wIco('upload'), 24))
  const formats = t('gallery.formats', { mb: PROJECT_ZIP_MB })
  const name = el('b', null, t('gallery.drop')), hint = el('span', null, formats)
  const status = el('div', 'galStatus'); status.setAttribute('role', 'status')
  drop.append(name, hint); pane.append(pick, drop, status); gallery.after(pane)

  let otherName = '', suggested = '', file = null, preview = null, ready = false
  function mode(importing) {
    // Keep a separate draft title for each mode.
    if (gallery.hidden !== importing) [inp.value, otherName] = [otherName, inp.value]
    gallery.hidden = importing; pane.hidden = !importing
    start.setAttribute('aria-pressed', String(!importing)); upload.setAttribute('aria-pressed', String(importing))
    yes.textContent = importing ? t('docs.zipImport') : t('gallery.createProject')
    yes.disabled = importing && !ready
  }
  start.onclick = () => mode(false); upload.onclick = () => mode(true)
  mode(false)

  async function choose(files) {
    const f = files[0]
    if (!f) return
    file = f; preview = null; ready = false; yes.disabled = true
    status.replaceChildren(); status.classList.remove('error'); pane.querySelector('.zipDocs')?.remove()
    const zip = /\.zip$/i.test(f.name)
    const valid = files.length === 1 && (zip || /\.typ$/i.test(f.name))
    if (!valid || (!zip && f.size > 200_000)) {
      if (inp.value === suggested) inp.value = ''
      status.classList.add('error')
      status.textContent = !valid ? t('gallery.invalid') : t('gallery.maxTyp')
      drop.classList.remove('picked'); name.textContent = t('gallery.drop'); hint.textContent = formats
      return
    }
    const title = f.name.replace(/\.(zip|typ)$/i, '').slice(0, 100)
    if (!inp.value.trim() || inp.value === suggested) inp.value = title
    suggested = title
    drop.classList.add('picked'); name.textContent = f.name; hint.textContent = t('gallery.replace')
    if (zip) {
      status.textContent = t('gallery.reading')
      try {
        const result = await zipPreview(f)
        // A replacement or a closed dialog invalidates a pending preview.
        if (file !== f || !pane.isConnected) return
        preview = result; status.replaceChildren(); pane.append(result.box)
      } catch (e) {
        if (file === f) { status.classList.add('error'); status.textContent = e.message }
        return
      }
    }
    ready = true
    if (!pane.hidden) yes.disabled = false
  }
  drop.onclick = () => pick.click()
  pick.onchange = () => { choose(pick.files); pick.value = '' }
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over') }
  drop.ondragleave = () => drop.classList.remove('over')
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); choose(e.dataTransfer.files) }
  return {
    result: () => ({ file, documents: preview?.selected(), title: inp.value.trim() || suggested }),
    remove: () => { file = null; modes.remove(); pane.remove() },
  }
}
