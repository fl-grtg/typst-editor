// One delegated action, not a layer over the paper: links, text selection and sync keep their targets.
;(function () {
  const preview = $('preview')
  const icon = svgI('<path d="M8 2v8m-3-3 3 3 3-3M2.5 10v3.5h11V10"/>')
  let hover = null, touch = null

  function hit(e) {
    if (window.Present?.isOn() || e.target.tagName !== 'CANVAS') return
    const slot = e.target.closest('.pvPage')
    if (!slot?.dataset.done) return
    const page = +slot.dataset.page - 1
    const boxes = pvImgs[page]
    if (!boxes?.length) return
    const rect = slot.firstChild.getBoundingClientRect()
    const x = (e.clientX - rect.left) / rect.width, y = (e.clientY - rect.top) / rect.height
    // The last painted object wins where pictures overlap.
    const index = boxes.findLastIndex(b => x * b.vw >= b.x0 && x * b.vw < b.x1 && y * b.vh >= b.y0 && y * b.vh < b.y1)
    if (index >= 0) return { slot, page, index, box: boxes[index], rect, epoch: openN }
  }

  function current({ slot, page, index, box, epoch }) {
    return epoch === openN && slot.isConnected && slot.dataset.done && pvSlots[page] === slot && pvImgs[page]?.[index] === box
  }

  // Check dimensions before allocating a second decoded bitmap. A PDF may
  // contain a downsampled copy, or the candidate may be a different asset.
  function rasterPixels(bytes) {
    if (bytes.length < 30) return 0
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const tag = i => String.fromCharCode(...bytes.subarray(i, i + 4))
    if (v.getUint32(0) === 0x89504e47 && tag(12) === 'IHDR') return v.getUint32(16) * v.getUint32(20)
    if (tag(0) === 'GIF8') return v.getUint16(6, true) * v.getUint16(8, true)
    if (tag(0) === 'RIFF' && tag(8) === 'WEBP') {
      if (tag(12) === 'VP8X') {
        const u24 = i => v.getUint16(i, true) + bytes[i + 2] * 65536
        return (u24(24) + 1) * (u24(27) + 1)
      }
      if (tag(12) === 'VP8L') {
        const bits = v.getUint32(21, true)
        return ((bits & 16383) + 1) * (((bits >>> 14) & 16383) + 1)
      }
      if (tag(12) === 'VP8 ') return (v.getUint16(26, true) & 16383) * (v.getUint16(28, true) & 16383)
    }
    if (v.getUint16(0) === 0xffd8) {
      for (let i = 2; i + 9 <= bytes.length && bytes[i] === 255;) {
        const marker = bytes[i + 1]
        if (marker === 255) { i++; continue }
        if (marker >= 0xc0 && marker <= 0xc3) return v.getUint16(i + 5) * v.getUint16(i + 7)
        if (marker === 0xda || marker === 0xd9) break
        i += 2 + v.getUint16(i + 2)
      }
    }
    return 0
  }

  async function original({ page, box }) {
    // Sync supplies a candidate, not proof. Never fetch a path from source or save a guessed file.
    if (box.id === 'inline' || !pvPaperMatches()) return
    const match = pvImgMatch().find(b => b.page === page && b.id === box.id && b.x0 === box.x0 && b.y0 === box.y0)
    if (!match) return
    const { key, line } = match.src
    const text = pvSrcList().find(s => s.key === key)?.text
    if (!text) return
    const calls = srcObjs(text).images.filter(o => o.line === line)
    if (calls.length !== 1) return
    const literal = text.split('\n')[line - 1].slice(calls[0].col).match(/^image\s*\(\s*"([^"\\]+)"\s*[,)]/)
    if (!literal) return
    const path = smPath((key || docMain()).replace(/[^/]*$/, ''), literal[1])
    const bytes = fileCache.get(path)?.bytes, name = path.split('/').pop(), ext = fileExt(name)
    if (!bytes || !/^(png|jpe?g|webp|gif)$/.test(ext) || /[\p{Cc}\p{Cf}]/u.test(name)) return

    // PDF.js often records only dimensions in sig. Compare the actual cached bitmap, on demand.
    const pdfPage = await oldPdf.getPage(page + 1)
    const store = pdfPage.objs.has(box.id) ? pdfPage.objs : pdfPage.commonObjs
    const bitmap = store.get(box.id)?.bitmap
    const pixelsExpected = rasterPixels(bytes)
    if (!bitmap || !pixelsExpected || pixelsExpected > PV_RASTER_MAX_PX || pixelsExpected !== bitmap.width * bitmap.height) return
    const blob = new Blob([bytes], { type: ext === 'jpg' ? 'image/jpeg' : 'image/' + ext })
    const source = await createImageBitmap(blob)
    try {
      if (source.width !== bitmap.width || source.height !== bitmap.height) return
      const strip = document.createElement('canvas')
      strip.width = source.width; strip.height = Math.min(128, source.height)
      const ctx = strip.getContext('2d', { willReadFrequently: true })
      ctx.globalCompositeOperation = 'copy'
      const pixels = (image, y) => {
        const h = Math.min(strip.height, image.height - y)
        ctx.drawImage(image, 0, y, strip.width, h, 0, 0, strip.width, h)
        return new Uint32Array(ctx.getImageData(0, 0, strip.width, h).data.buffer)
      }
      for (let y = 0; y < source.height; y += strip.height) {
        const a = pixels(source, y), b = pixels(bitmap, y)
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return
      }
      return { blob, name }
    } finally { source.close() }
  }

  async function save(target) {
    if (!current(target)) return
    const file = await original(target).catch(() => null)
    if (!current(target)) return
    if (file && pvPaperMatches()) { dlBlob(file.blob, file.name); return }
    // A zoom may swap the raster while the bitmap is being verified.
    const { slot, box, page, index } = target, canvas = slot.firstChild
    // The raster rounds page dimensions up. Use the actual drawing scale, not those rounded edges.
    const scale = +canvas.dataset.s / pvScale
    const x = Math.max(0, Math.floor(box.x0 * scale)), y = Math.max(0, Math.floor(box.y0 * scale))
    const w = Math.min(canvas.width, Math.ceil(box.x1 * scale)) - x
    const h = Math.min(canvas.height, Math.ceil(box.y1 * scale)) - y
    const name = dlName(`-p${page + 1}-${index + 1}.png`)
    try {
      if (!(w > 0 && h > 0)) throw Error()
      const crop = document.createElement('canvas')
      crop.width = w; crop.height = h
      crop.getContext('2d').drawImage(canvas, x, y, w, h, 0, 0, w, h)
      crop.toBlob(blob => {
        if (!current(target)) return
        if (blob) dlBlob(blob, name)
        else toast(t('downloads.pngError'))
      })
    } catch (_) { toast(t('downloads.pngError')) }
  }

  function place(node, target, x, y) {
    const { slot } = target
    node.style.left = x + 'px'
    node.style.top = y + 'px'
    slot.insertBefore(node, slot.querySelector('.pvLinks')) // above text, below links
  }
  const resize = new ResizeObserver(() => {
    if (hover && hover.slot.getBoundingClientRect().width !== hover.rect.width) hide()
  })
  function hide() { resize.disconnect(); hover?.button.remove(); hover = null }
  preview.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch' || hover?.button.contains(e.target)) return
    const target = !e.buttons && hit(e)
    if (target && hover?.box === target.box && hover.rect.width === target.rect.width) return
    hide()
    if (!target) return
    const { box, rect } = target, view = preview.getBoundingClientRect()
    const right = Math.min(rect.width, view.right - rect.left, box.x1 / box.vw * rect.width)
    const top = Math.max(0, view.top - rect.top, box.y0 / box.vh * rect.height)
    const button = icoBtn('pvImageDownload', icon)
    button.type = 'button'; button.title = t('previewImages.download')
    button.setAttribute('aria-label', button.title)
    button.onpointerdown = ev => ev.stopPropagation()
    button.onclick = ev => { ev.stopPropagation(); hide(); save(target) }
    // Keep the centre of small images available for an ordinary click.
    const small = box.w / box.vw * rect.width < 72 || box.h / box.vh * rect.height < 72
    const outside = small && right + 30 <= Math.min(rect.width, view.right - rect.left)
    place(button, target, Math.max(0, outside ? right - 1 : right - 30), Math.min(top, rect.height - 30))
    hover = { ...target, button }
    resize.observe(target.slot)
  })
  preview.addEventListener('pointerleave', hide)
  preview.addEventListener('scroll', hide, { passive: true })
  new MutationObserver(() => {
    if (hover && !current(hover)) hide()
  }).observe(preview, { childList: true })

  preview.addEventListener('keydown', e => {
    if (e.target !== preview || window.Present?.isOn() || pvSelectionRange()) return
    if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
    const view = preview.getBoundingClientRect(), list = []
    for (const slot of [...pvNear].sort((a, b) => a.dataset.page - b.dataset.page)) {
      if (!slot.dataset.done) continue
      const page = +slot.dataset.page - 1, rect = slot.getBoundingClientRect()
      if (rect.bottom < view.top || rect.top > view.bottom) continue
      for (const [index, box] of (pvImgs[page] || []).entries()) {
        const target = { slot, page, index, box, epoch: openN }
        list.push({ label: t('previewImages.numbered', { page: page + 1, index: index + 1 }), icon, run: () => save(target) })
      }
    }
    if (!list.length) return
    e.preventDefault()
    window.showMenuAt(preview, list, 'left', { keepPopovers: pvHasCommentDraft() })
  })
  function menu(target, e) {
    hide()
    preview.querySelector('.pvImageAnchor')?.remove()
    const anchor = el('span', 'pvImageAnchor')
    place(anchor, target, e.clientX - target.rect.left, e.clientY - target.rect.top)
    window.showMenuAt(anchor, [{ label: t('previewImages.download'), icon, run: () => save(target) }], 'left', { keepPopovers: pvHasCommentDraft() })
  }
  preview.addEventListener('contextmenu', e => {
    const target = hit(e)
    const selection = window.getSelection()
    if (!target || (selection && !selection.isCollapsed && preview.contains(selection.anchorNode))) return
    e.preventDefault()
    if (touch?.opened) return
    if (touch) touch.opened = true
    menu(target, e)
  })
  // Some touch browsers never dispatch contextmenu on a canvas. Open on release of a stationary hold.
  preview.addEventListener('pointerdown', e => {
    touch = e.isPrimary && e.pointerType === 'touch' && e.target.tagName === 'CANVAS' && hit(e)
      ? { id: e.pointerId, x: e.clientX, y: e.clientY, at: Date.now() } : null
  }, { passive: true })
  preview.addEventListener('pointermove', e => {
    if (touch && !touch.opened && Math.hypot(e.clientX - touch.x, e.clientY - touch.y) > 8) touch = null
  }, { passive: true })
  preview.addEventListener('pointercancel', () => { touch = null })
  preview.addEventListener('pointerup', e => {
    if (!touch || e.pointerId !== touch.id) return
    if (touch.opened) { e.stopPropagation(); return }
    if (pvSelectionRange()) { touch = null; return }
    if (Date.now() - touch.at <= 500 || Math.hypot(e.clientX - touch.x, e.clientY - touch.y) > 8) { touch = null; return }
    const target = hit(e)
    if (target) { touch.opened = true; menu(target, e) }
  }, true)
  preview.addEventListener('click', e => {
    if (touch?.opened) { e.stopPropagation(); touch = null }
  }, true)
})()
