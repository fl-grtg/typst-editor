// Editor drops: one fitting project file, private module or upload lands where it is dropped, with its Typst line.
const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|pdf)$/i // what #image() reads
function editorDropOpen() { // a .typ text in the editor that this user may change
  return !!docId && !tplName && !openedTrashed && docRole !== 'reviewer' && tabKind(activeFile) === 'typ' &&
    !$('cmWrap').hidden && cm.state.facet(EditorView.editable)
}
function editorDropFits(data) { // one entry only; project paths resolve from the open document's project alone
  if (!data?.entry || data.items || data.trashed) return false
  if (data.personal) return data.entry.kind === 'resource' && !!docProject && !docResReadonly
  const name = data.entry.name
  return data.project === docProject && data.entry.kind === 'file' && name !== activeFile && (IMAGE_EXT.test(name) || FONT_EXT.test(name) || TEXT_EXT.test(name))
}
function editorDropLine(data) { // what the drop writes, shown in the chip at the drop spot
  const { name, folder } = data.entry
  return data.personal ? resLine({ name: refTo(folder ? folder + '/' + name : name) }) : mediaInsert(name)
}
function editorDropAt(e, image) {
  const doc = cm.state.doc, y = e.clientY - cm.documentTop, block = cm.lineBlockAtHeight(y)
  const line = doc.lineAt(block.from)
  if (!line.text.trim()) return { at: line.to, fill: true } // reuse the blank line, including its indentation
  if (image && !e.shiftKey && y <= block.bottom) return { at: cm.posAtCoords({ x: e.clientX, y: e.clientY }, false), inline: true }
  if (y <= block.top + block.height / 2) return { at: block.from }
  return block.to === doc.length ? { at: doc.length, below: true } : { at: block.to + 1 }
}
function editorDropCode(text) { // use the editor's own syntax colors, without a second editor or a document change
  const code = el('code', 'edChip')
  const tokens = { Hash: tags.keyword, Include: tags.keyword, Set: tags.keyword, Let: tags.keyword, Str: tags.string, Numeric: tags.number }
  let end = 0
  typstParser.parse(text).iterate({ enter(n) {
    const tag = n.name === 'Ident' ? (n.node.parent.name === 'Named' ? tags.propertyName : tags.function(tags.variableName)) : tokens[n.name]
    if (!tag) return
    code.append(text.slice(end, n.from), el('span', typstTheme.style([tag]), text.slice(n.from, n.to)))
    end = n.to
    return false
  } })
  code.append(text.slice(end))
  return code
}
let editorDropMark = null, editorGlowT = 0, editorScrollFrame = 0
function editorDropPreview(text, kind, image, name) {
  const layer = el('div', 'editorDrop'), guide = el('div', 'edGuide'), caret = el('span', 'edCaret')
  const preview = el('div', 'edPreview'), body = el('div', 'edBody'), sample = el('div', 'edSample')
  const before = el('span', 'edBefore'), after = el('span', 'edAfter'), meta = el('div', 'edMeta'), pos = el('span', 'edPos')
  const icon = el('span', 'ti'); icon.dataset.kind = kind
  sample.append(before, editorDropCode(text), after)
  if (!name) meta.innerHTML = svgI(wIco('upload'))
  meta.append(icon, pos)
  if (image) {
    const mode = el('span', 'edMode')
    mode.append(el('kbd', null, t('shortcuts.keyShift')), t('files.dropLine'))
    meta.append(mode)
  }
  body.append(sample, meta)
  const bytes = name && image && kind !== 'pdf' && fileCache.get(name)?.bytes
  if (bytes) {
    const thumb = el('img', 'edThumb'); thumb.alt = ''
    const type = kind === 'svg' ? 'image/svg+xml' : kind === 'jpg' ? 'image/jpeg' : 'image/' + kind
    thumb.src = URL.createObjectURL(new Blob([bytes], { type }))
    thumb.onerror = () => { thumb.hidden = true }
    preview.append(thumb)
  }
  preview.append(body); guide.append(caret); layer.append(guide, preview)
  $('cmWrap').append(layer)
  return { layer, guide, caret, preview, before, after, pos, image }
}
function editorDropPlace(mark) {
  const { layer, guide, caret, preview, before, after, pos, pointer, image } = mark
  const spot = editorDropAt(pointer, image), { at, inline, fill, below } = spot
  const c = cm.coordsAtPos(at, 1)
  if (!c) { layer.hidden = true; mark.spot = null; return }
  layer.hidden = false
  const wrap = layer.getBoundingClientRect(), box = cm.contentDOM.getBoundingClientRect()
  const doc = cm.state.doc, line = doc.lineAt(at), row = inline || fill
  if (mark.spot?.at !== at || mark.spot.inline !== inline || mark.spot.below !== below || mark.doc !== doc) {
    const ln = line.number + (below ? 1 : 0)
    pos.textContent = inline ? t('docs.posLine', { ln, col: at - line.from + 1 }) : t('docs.olLineTitle', { n: ln })
    before.textContent = inline ? doc.sliceString(Math.max(line.from, at - 9), at) : ''
    after.textContent = inline ? doc.sliceString(at, Math.min(line.to, at + 9)) : ''
  }
  mark.spot = spot; mark.doc = doc
  layer.classList.toggle('inline', !!inline)
  layer.classList.toggle('fill', !!fill)
  layer.classList.toggle('onLine', !!row)
  layer.classList.toggle('shift', image && pointer.shiftKey)
  const left = Math.max(16, box.left - wrap.left), y = (below ? c.bottom : c.top) - wrap.top
  guide.style.left = left + 'px'
  guide.style.height = row ? c.bottom - c.top + 'px' : ''
  guide.style.transform = `translateY(${y}px)`
  caret.style.left = row ? c.left - wrap.left - left + 'px' : ''
  if (fill) { // on an empty line the sample fits directly into the source
    const x = c.left - wrap.left + 3
    preview.style.maxWidth = Math.max(0, wrap.width - x - 8) + 'px'
    preview.style.transform = `translate(${x}px, ${y}px)`
    return
  }
  // Keep the line on either side readable. The sample stays at the margin as the caret moves.
  preview.style.maxWidth = ''
  const x = Math.max(8, Math.min(left, wrap.width - preview.offsetWidth - 8)), h = preview.offsetHeight
  const gap = cm.defaultLineHeight + 6
  const above = Math.min(y - gap, pointer.clientY - wrap.top - 24) - h
  const under = Math.max(c.bottom - wrap.top + gap, pointer.clientY - wrap.top + 24)
  const top = above >= 8 ? above : Math.min(under, wrap.height - h - 8)
  preview.style.transform = `translate(${x}px, ${Math.max(8, top)}px)`
}
function editorDropScroll() { // native dragover can pause while the pointer rests against an edge
  editorScrollFrame = 0
  const mark = editorDropMark
  if (!mark?.pointer || !editorDropOpen()) return
  const sc = cm.scrollDOM, box = sc.getBoundingClientRect(), y = mark.pointer.clientY
  const edge = 32, step = y < box.top + edge ? y - box.top - edge : Math.max(0, y - box.bottom + edge)
  if (!step) return
  const old = sc.scrollTop
  sc.scrollTop += Math.sign(step) * Math.ceil(Math.min(edge, Math.abs(step)) / 4)
  if (sc.scrollTop !== old) {
    editorDropPlace(mark)
    editorScrollFrame = requestAnimationFrame(editorDropScroll)
  }
}
function editorDropShow(e, text, kind, image, name) {
  if (!editorDropMark?.guide) { editorDropHide(); editorDropMark = editorDropPreview(text, kind, image, name) }
  editorDropMark.pointer = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey }
  editorDropPlace(editorDropMark)
  if (!editorScrollFrame) editorScrollFrame = requestAnimationFrame(editorDropScroll)
}
function editorDropUpload(project, n) {
  if (editorDropMark?.upload) return
  editorDropHide()
  const layer = el('div', 'editorDrop'), preview = el('div', 'edPreview'), body = el('div', 'edBody')
  const folder = window.changeSession || window.suggestionDraft ? '' : docFolder
  layer.classList.add('upload')
  preview.innerHTML = svgI(wIco('upload'))
  body.append(el('b', null, n > 1 ? t('files.dropMany', { n }) : t('docs.pickUp')), el('span', 'edMeta', folder ? project.title + ' / ' + folder : project.title))
  preview.append(body); layer.append(preview); $('editWrap').append(layer)
  editorDropMark = { layer, upload: true }
}
function editorDropHide() {
  if (!editorDropMark) return
  cancelAnimationFrame(editorScrollFrame); editorScrollFrame = 0
  const thumb = editorDropMark.layer.querySelector('.edThumb')
  if (thumb) URL.revokeObjectURL(thumb.src)
  editorDropMark.layer.remove(); editorDropMark = null
}
function editorDropGlow(from, to) { // the inserted text lights up once and fades, so the eye finds it
  clearTimeout(editorGlowT)
  if (to <= from) return
  cm.dispatch({ effects: setDropPreview.of(Decoration.set(Decoration.mark({ class: 'cm-dropGlow' }).range(from, to))) })
  editorGlowT = setTimeout(() => cm.dispatch({ effects: setDropPreview.of(Decoration.none) }), 1200)
}
function editorDropInsert({ at, inline, below, fill }, text) {
  const ins = inline || fill ? text : below ? '\n' + text : text + '\n'
  cm.dispatch({ changes: { from: at, insert: ins }, selection: { anchor: at + ins.length }, scrollIntoView: true, userEvent: 'input.drop' })
  cm.focus()
  const from = at + (below ? 1 : 0)
  editorDropGlow(from, from + text.length)
}
function editorDropResolve(spot, at) { // re-snap line drops after edits during an upload so they never split a line
  if (spot.inline) return { at, inline: true }
  const doc = cm.state.doc, line = doc.lineAt(at)
  if (spot.fill && !line.text.trim()) return { at: line.to, fill: true }
  if (spot.below) return line.to === doc.length ? { at: doc.length, below: true } : { at: line.to + 1 }
  return { at: line.from }
}
function editorDropAnchor(spot) { // keep the previewed spot through uploads and copy prompts, not the current selection
  const same = uploadHere(), doc = cm.state.doc, room = presRoom()
  const anchor = room && relPos(spot.at, room.ytext)
  return text => {
    if (!same() || !editorDropOpen()) return
    if (cm.state.doc === doc) return editorDropInsert(spot, text)
    if (!anchor || room.ydoc !== presRoom()?.ydoc) return
    const at = absPos(anchor, room.ydoc)
    if (at != null && at <= cm.state.doc.length) editorDropInsert(editorDropResolve(spot, at), text)
  }
}
const editorDropTypes = e => e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes(SIDEBAR_DRAG)
function editorUploadProject() {
  if (docId && !tplName && !openedTrashed && docRole !== 'reviewer') return projects.find(p => p.id === docProject && projectEditable(p))
}
function editorDropOver(e) { // capture phase: CodeMirror would paste a dropped file's bytes as text
  if (!editorDropTypes(e)) return // text drags inside the editor stay with CodeMirror
  e.stopPropagation()
  const files = e.dataTransfer.types.includes('Files'), project = files && editorUploadProject()
  const allowed = files ? project : editorDropOpen() && editorDropFits(sidebarDragData)
  if (!allowed) {
    if (files) e.preventDefault()
    editorDropHide(); e.dataTransfer.dropEffect = 'none'; return
  }
  e.preventDefault(); e.dataTransfer.dropEffect = 'copy'
  if (files) {
    if (!editorDropOpen()) return editorDropHide()
    const items = Array.from(e.dataTransfer.items || []).filter(item => item.kind === 'file')
    const kind = items.length === 1 && items[0].type.split('/')[1]?.replace('svg+xml', 'svg').replace('jpeg', 'jpg')
    if (window.suggestionDraft || !kind || !IMAGE_EXT.test('.' + kind)) return editorDropUpload(project, items.length)
    return editorDropShow(e, '#image("…", width: 80%)', kind, true)
  }
  const name = sidebarDragData.entry.name
  editorDropShow(e, editorDropLine(sidebarDragData), tabKind(name), !sidebarDragData.personal && IMAGE_EXT.test(name), name)
}
$('editWrap').addEventListener('dragover', editorDropOver, true)
$('editWrap').addEventListener('dragenter', editorDropOver, true)
$('editWrap').addEventListener('dragleave', e => { if (!$('editWrap').contains(e.relatedTarget)) editorDropHide() })
document.addEventListener('dragend', editorDropHide)
window.addEventListener('blur', editorDropHide)
$('editWrap').addEventListener('drop', async e => {
  if (!editorDropTypes(e)) return
  e.preventDefault(); e.stopPropagation()
  const spot = editorDropMark?.doc === cm.state.doc && editorDropMark.spot // even if the pointer slipped on release
  const uploadOnly = !!editorDropMark?.upload
  editorDropHide()
  if (!docId || docRole === 'reviewer') return
  if (!e.dataTransfer.files.length) {
    const data = JSON.parse(e.dataTransfer.getData(SIDEBAR_DRAG) || 'null')
    if (!editorDropOpen() || !editorDropFits(data)) return
    const target = spot || editorDropAt(e, !data.personal && IMAGE_EXT.test(data.entry.name))
    if (!data.personal) { editorDropInsert(target, mediaInsert(data.entry.name)); return }
    const tpl = myTpl.find(r => r.name === data.entry.name)
    if (!tpl) { toast(t('files.tplGone')); return }
    const insert = editorDropAnchor(target)
    try {
      const name = await pullLibrary({ source_scope: 'personal', source: tpl.name }, { scope: 'project', project_id: docProject }, tpl.folder || '')
      if (name) insert(resLine({ name: refTo(name) }))
    } catch (error) { toast(error.message) }
    return
  }
  if (!editorUploadProject()) return
  const files = [...e.dataTransfer.files], same = uploadHere(), draft = window.suggestionDraft, project = docProject
  const image = !uploadOnly && files.length === 1 && editorDropOpen() && IMAGE_EXT.test(files[0].name)
  const insert = image && editorDropAnchor(spot || editorDropAt(e, true))
  let last = ''
  for (const f of files) { // a suggestion can turn into a change package on the first file
    if (!same() && !(draft && window.changeSession?.project === project)) break
    try {
      if (TEXT_UP.test(f.name)) { last = await upText(f) || last; continue }
      const name = await upFile(f)
      if (name && insert) insert(mediaInsert(name))
    } catch (err) { toast(err.message) }
  }
  if (last && same()) switchTab(last) // text drop: show file at once
  queueRender()
}, true)
