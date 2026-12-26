// Move the existing controls, so shortcuts, permissions and presentation mode
// always operate on the same buttons. Never remount the editor on rotation.
;(function () {
  const segment = $('viewSeg'), desktop = segment.parentElement
  const mobileLabel = key => {
    const label = el('span', 'mobileLabel', t(key))
    label.dataset.i18n = key
    return label
  }
  let desktopMode = 'split'
  for (const [id, key] of [['vEdit', 'shell.mobileEditor'], ['vSplit', 'shell.mobileSplit'], ['vRead', 'shell.mobilePreview']]) {
    $(id).append(mobileLabel(key))
  }
  for (const [rail, key] of [['home', 'shell.railHome'], ['docs', 'shell.mobileProjects'], ['ws', 'shell.railWs'], ['review', 'shell.mobileReview'], ['sources', 'sources.title'], ['modules', 'docs.secFiles'], ['trash', 'docs.trashSec']]) {
    document.querySelector(`.sbRail [data-rail="${rail}"]`).append(mobileLabel(key))
  }
  const dock = $('mobileDock'), format = $('mobileFormat'), zoom = $('mobileZoom')
  $('mobileExport').append($('exportBtn').querySelector('svg').cloneNode(true))
  $('moreTools').append($('menuMore').firstElementChild.cloneNode(true))
  const foldTools = $('mobileChevron').content.firstElementChild.cloneNode(true)
  foldTools.setAttribute('transform', 'rotate(90)')
  const toggle = $('keySwitch'), keys = $('typstKeys')
  function expand(button) {
    for (const control of [format, zoom]) control.setAttribute('aria-expanded', String(control === button))
    if (button !== format) toggle.setAttribute('aria-expanded', 'false')
    format.replaceChildren(button === format ? foldTools : 'Aa')
  }
  for (const control of [format, zoom]) {
    control.onclick = () => expand(control.getAttribute('aria-expanded') === 'true' ? null : control)
  }
  dock.addEventListener('click', e => {
    if (!e.target.closest('#mobileFormat, #mobileZoom')) expand(null)
  })
  document.addEventListener('pointerdown', e => {
    if (zoom.getAttribute('aria-expanded') === 'true' && !e.target.closest('#pvTools, #mobileZoom')) expand(null)
  })
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !mobileLayout.matches || !dock.offsetHeight) return
    const open = dock.querySelector('[aria-controls][aria-expanded="true"]:not([data-menu])')
    if (open && (dock.contains(e.target) || $(open.getAttribute('aria-controls')).contains(e.target))) {
      expand(null); open.focus()
    }
  })
  let arranged = false // for a phone
  function arrange() {
    arranged = mobileLayout.matches
    expand(null)
    if (mobileLayout.matches && window.pvWinDoc) pvWinClose()
    $('pvWinBtn').hidden = mobileLayout.matches
    for (const id of ['q', 'wsQ', 'modQ', 'reviewQ', 'srcQ']) {
      const field = $(id)
      field.dataset.desktopPh ??= field.dataset.i18nPh
      field.dataset.i18nPh = mobileLayout.matches ? 'shell.find' : field.dataset.desktopPh
      field.placeholder = t(field.dataset.i18nPh)
    }
    if (mobileLayout.matches) {
      desktopMode = document.body.classList.contains('read') ? 'read' : document.body.classList.contains('editonly') ? 'editor' : 'split'
      dock.insertBefore(segment, $('mobileInsert'))
      if (docProject) $('side').dataset.mtab = 'ws'
      autoCloseDrawer()
      setView('editor')
    } else {
      desktop.insertBefore(segment, $('histBtn'))
      document.body.classList.remove('noside', 'keyboard')
      setView(desktopMode)
    }
  }
  if (mobileLayout.matches) arrange()
  function rearrange() {
    if (window.Present?.isOn() || arranged === mobileLayout.matches) return // a talk keeps its windows, its end comes back here
    window.closeMenu(false)
    arrange()
    updScrim(); paintOwn(); paintShared(lastShared)
  }
  mobileLayout.addEventListener('change', rearrange)
  addEventListener('present-exit', rearrange)

  // Only capture after a deliberate swipe. A normal tap still reaches the row,
  // and the browser owns vertical scrolling in the drawer and menu list.
  function swipeAway(panel, sheet, dismiss) {
    let start = null
    panel.addEventListener('pointerdown', e => {
      start = null
      if (!mobileLayout.matches || e.pointerType !== 'touch' || !e.isPrimary) return
      if (sheet ? !e.target.closest('.sheetHeader') : e.target.closest('input, textarea, [role="separator"]')) return
      start = e
    })
    panel.addEventListener('pointermove', e => {
      if (e.pointerId !== start?.pointerId) return
      const x = start.clientX - e.clientX, y = e.clientY - start.clientY
      const distance = sheet ? y : x
      if (!panel.hasPointerCapture(e.pointerId)) {
        if (Math.abs(sheet ? x : y) > 10) { start = null; return }
        if (distance < 10) return
        panel.setPointerCapture(e.pointerId)
      }
      panel.style.translate = sheet ? `0 ${Math.max(0, y)}px` : `${-Math.max(0, x)}px 0`
    })
    // A native fling after a captured swipe can swallow the next tap.
    panel.addEventListener('touchmove', e => {
      if (start && panel.style.translate && e.cancelable) e.preventDefault()
    }, { passive: false })
    function finish(e) {
      if (e.pointerId !== start?.pointerId) return
      const distance = sheet ? e.clientY - start.clientY : start.clientX - e.clientX
      start = null
      const moved = !!panel.style.translate
      panel.style.removeProperty('translate')
      if (moved && e.type === 'pointerup' && distance > 64) dismiss()
    }
    panel.addEventListener('pointerup', finish)
    panel.addEventListener('pointercancel', finish)
  }
  swipeAway($('side'), false, () => $('drawerClose').click())
  swipeAway($('menu'), true, () => window.closeMenu(true))

  toggle.onclick = () => {
    const show = toggle.getAttribute('aria-expanded') !== 'true'
    toggle.setAttribute('aria-expanded', String(show))
    if (show && cm.hasFocus) cm.dispatch({ effects: EditorView.scrollIntoView(cm.state.selection.main.head, { yMargin: 24 }) })
  }
  $('hideKeyboard').onclick = () => { expand(null); cm.contentDOM.blur() }
  for (const key of ['#', '[]', '()', '$$', '{}', '@', '=', '<>', '*', '_', '`', '\\']) {
    const b = el('button', null, key)
    b.type = 'button'
    b.onclick = () => {
      if (!cm.state.facet(EditorView.editable) || cm.composing) return
      if (key.length === 2) fmtWrap(key[0], key[1])
      else cm.dispatch({ ...cm.state.replaceSelection(key), userEvent: 'input.type', scrollIntoView: true })
      cm.focus()
    }
    keys.append(b)
  }
  for (const target of [keys, toggle, $('moreTools')]) {
    target.addEventListener('pointerdown', e => e.preventDefault())
    target.addEventListener('mousedown', e => e.preventDefault())
  }

  // WebKit supplies gesturechange. On touch browsers without it, zoom the
  // paper under the fingers rather than the entire workspace.
  if ('GestureEvent' in window) return
  const preview = $('preview')
  let pinch = null
  function measure([a, b]) {
    return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2,
      distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) }
  }
  preview.addEventListener('touchstart', e => {
    pinch = null
    if (!mobileLayout.matches || e.touches.length !== 2 || window.Present?.isOn()) return
    const { x, y, distance } = measure(e.touches)
    const paper = document.elementFromPoint(x, y)?.closest('.pvPage, #preview > canvas')
    if (!paper || !distance) return
    e.preventDefault()
    const r = paper.getBoundingClientRect()
    pinch = { paper, scale: pvZoom / distance, x: (x - r.left) / r.width, y: (y - r.top) / r.height }
  }, { passive: false })
  preview.addEventListener('touchmove', e => {
    if (!pinch || e.touches.length !== 2 || !pinch.paper.isConnected) return
    e.preventDefault()
    const { x, y, distance } = measure(e.touches)
    setPv(distance * pinch.scale)
    const r = pinch.paper.getBoundingClientRect()
    preview.scrollBy(r.left + r.width * pinch.x - x, r.top + r.height * pinch.y - y)
    pvSelfWrite(preview)
  }, { passive: false })
  for (const event of ['touchend', 'touchcancel']) preview.addEventListener(event, () => { pinch = null })
})()
