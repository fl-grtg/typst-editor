const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const adapter = fs.readFileSync('web/js/features/preview-editor.js', 'utf8')
const comments = fs.readFileSync('web/js/70-comments-popovers.js', 'utf8')
const text = 'one\n\u{1f30d} two'
const main = { key: '', from: 4, to: text.length }
const chapter = { ...main, key: 'chapter.typ' }

async function setup() {
  const { EditorState } = await import('../../vendor-cm.js')
  const preview = { scrollTop: 400, addEventListener() {} }
  const c = vm.createContext({
    docId: 'd', openN: 1, activeFile: '', tplName: '', tabSeq: 0, window: {}, openedTrashed: false,
    syncSkip: false, cancelSyncPv() {}, cancelSyncEd() {}, leadBy() {}, smoothStop() {},
    popAnchor: null, mainThreads: null, fileCommentsOk: () => true, liveTab: () => true,
    $: id => id === 'preview' ? preview : {}, getT: () => c.cm.state.doc.toString(),
    pvSrcList: () => [{ key: chapter.key, text }], requestAnimationFrame: queueMicrotask,
    switchTab: async key => { c.activeFile = key; return true },
    cm: {
      state: EditorState.create({ doc: text }), scrollDOM: { clientHeight: 300 },
      dispatch(spec) {
        const tr = this.state.update(spec)
        if (tr.selection && !c.syncSkip) preview.scrollTop = 0
        this.state = tr.state
      },
    },
  })
  vm.runInContext(adapter + comments.slice(comments.indexOf('function commentsReadOnly'), comments.indexOf('function syncPackageMeta')), c)
  return c
}

test('paper selection uses UTF-16 offsets without focusing CM or sending the preview to the selected line', async () => {
  const c = await setup()
  assert.equal(c.pvSelectSource(main), true)
  assert.equal(c.cm.state.sliceDoc(c.cm.state.selection.main.from, c.cm.state.selection.main.to), '\u{1f30d} two')
  assert.equal(c.$('preview').scrollTop, 400)
  assert.equal(c.syncSkip, false)
  assert.equal(c.pvCanComment(main), true)
  c.openedTrashed = true
  assert.equal(c.pvCanComment(main), false)
})

test('an include that changed while opening, a superseded selection or a reopened document cannot select stale offsets', async () => {
  for (const cause of ['changed', 'cancelled', 'reopened']) {
    const c = await setup()
    let current = true
    c.requestAnimationFrame = done => {
      if (cause === 'changed') c.cm.state = c.cm.state.update({ changes: { from: 0, to: 3, insert: 'new' } }).state
      if (cause === 'cancelled') current = false
      if (cause === 'reopened') c.openN++
      done()
    }
    assert.equal(await c.pvOpenSource(chapter.key, () => current), false, cause)
    assert.equal(c.cm.state.selection.main.empty, true, cause)
  }
})

test('a file open finishing during indexing waits for the new drag endpoints', async () => {
  const c = await setup()
  const selection = fs.readFileSync('web/js/features/preview-selection.js', 'utf8')
  let opened, indexed
  const button = { setAttribute() {} }
  Object.assign(c, {
    active: null, opening: null, dragging: {}, copy: button, comment: button, t: k => k,
    pv: {}, place() {}, pvJumpSeq: 0, syncOn: true, pvTextDone: [true], pick: { r: {}, start: main.from },
    pvSelectionRange: () => c.pick, pvSameSelection: (a, b = c.pick) => a === b, pvPaperMatches: () => true,
    pvSourceRange: from => ({ ...chapter, from }), pvIndexing: new Promise(r => { indexed = r }),
    switchTab: key => new Promise(resolve => { opened = () => { c.activeFile = key; resolve(true) } }),
  })
  vm.runInContext(selection.slice(selection.indexOf('  function clearMirror('), selection.indexOf('  function schedule(')), c)
  const first = c.update()
  c.pvTextDone = [false]
  c.pick = { r: {}, start: 1, backwards: true }
  const latest = c.update()
  opened()
  await first
  assert.equal(c.cm.state.selection.main.empty, true)
  indexed()
  await latest
  assert.equal(c.cm.state.selection.main.head, 1)
  assert.equal(c.cm.state.selection.main.anchor, chapter.to)
})

test('a native selection change just before switchTab commits does not cancel an opening drag in the same file', async () => {
  const c = await setup()
  const selection = fs.readFileSync('web/js/features/preview-selection.js', 'utf8')
  const button = { setAttribute() {} }
  let finish
  Object.assign(c, {
    active: null, opening: null, dragging: {}, copy: button, comment: button, t: k => k,
    pv: {}, place() {}, pvJumpSeq: 0, syncOn: true, pvTextDone: [true], pick: { r: {}, start: main.from },
    pvSelectionRange: () => c.pick, pvSameSelection: (a, b = c.pick) => a === b, pvPaperMatches: () => true,
    pvSourceRange: from => ({ ...chapter, from }),
    switchTab: (key, _, __, current) => new Promise(resolve => {
      finish = () => { if (current()) c.activeFile = key; resolve(c.activeFile === key) }
    }),
  })
  vm.runInContext(selection.slice(selection.indexOf('  function clearMirror('), selection.indexOf('  function schedule(')), c)
  const first = c.update()
  c.pick = { r: {}, start: 2 }
  finish()
  await c.update()
  await first
  assert.equal(c.activeFile, chapter.key)
  assert.equal(c.cm.state.selection.main.from, 2)
  assert.equal(c.active.mirrored, c.cm.state.selection.main)
})

test('a proposal original can only comment on the same passage in the live source', async () => {
  const c = await setup()
  c.window.changeSession = { original: true, package: { open: true } }
  c.cm.state = c.cm.state.update({ changes: { from: 0, to: text.length, insert: 'Alpha red end.' } }).state
  const range = { key: '', from: 6, to: 9 }
  c.shadow = 'Alpha blue end.'
  c.editorToSource = (pos, end) => end ? 10 : 6
  assert.equal(c.pvSelectSource(range), true)
  assert.equal(c.pvCanComment(range), false)
  c.shadow = 'New Alpha red end.'
  c.editorToSource = pos => pos + 4
  assert.equal(c.pvCanComment(range), true)
})

test('a proposal without a live anchor must be able to restore the selected occurrence', async () => {
  const c = await setup()
  c.window.changeSession = { package: { open: true } }
  const src = 'Review now, Review now.\nReview now'
  c.cm.state = c.cm.state.update({ changes: { from: 0, to: text.length, insert: src } }).state
  for (const from of [0, 12, 24]) {
    const range = { key: '', from, to: from + 10 }
    c.pvSelectSource(range)
    assert.equal(c.pvCanComment(range), from !== 12)
  }
})

test('module comments require the active live comment scope, project membership and the same selection', async () => {
  const c = await setup()
  assert.equal(await c.pvOpenSource(chapter.key, () => true), true)
  assert.equal(c.pvSelectSource(chapter), true)
  assert.equal(c.pvCanComment(chapter), false)
  c.mainThreads = []
  assert.equal(c.pvCanComment(main), false)
  assert.equal(c.pvCanComment(chapter), true)
  c.fileCommentsOk = () => false
  assert.equal(c.pvCanComment(chapter), false)
  c.fileCommentsOk = () => true
  c.cm.dispatch({ selection: { anchor: 0 } })
  assert.equal(c.pvCommentSelection(chapter, {}), false)
})
