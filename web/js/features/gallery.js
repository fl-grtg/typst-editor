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
function galleryCard(g, sel, onPick) { // thumb + title + desc, keyboard-operable
  const b = el('button', 'pk')
  b.classList.add('gal')
  if (sel) b.classList.add('on')
  b.setAttribute('aria-pressed', String(!!sel))
  const tx = document.createElement('span')
  tx.className = 'pkTx'
  tx.append(el('b', null, t(g.tk)), el('span', null, t(g.sk)))
  b.append(gallerySheet(g.id), tx)
  b.onclick = onPick
  return b
}
