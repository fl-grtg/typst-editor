// A Word, Markdown or LaTeX file becomes a new project (backend/services/doc_import.py). gallery.js holds the dialog.
const IMPORT_MB = 32
let importReady = false // this server can convert files (GET /api/me)
const IMPORT_GROUPS = [ // issue codes of the server in the order of the summary
  ['import.leftOut', {
    image_missing: 'import.imageMissing', image_remote: 'import.imageRemote', image_format: 'import.imageFormat', image_too_large: 'import.imageTooLarge',
    too_many_images: 'import.tooManyImages', drawing: 'import.drawing', missing_file: 'import.missingFile', file_too_large: 'import.fileTooLarge', command: 'import.command', table: 'import.table', comment: 'import.comment', header_footer: 'import.headerFooter', html: 'import.html', metadata: 'import.metadata',
  }],
  ['import.changed', {
    tracked_change: 'import.trackedChange', guessed_heading: 'import.guessedHeading', renumbered: 'import.renumbered', link_target: 'import.linkTarget', duplicate_label: 'import.duplicateLabel',
    pseudo_code: 'import.pseudoCode', equation_rows: 'import.equationRows',
  }],
  ['import.check', {
    hidden_text: 'import.hiddenText', formula: 'import.formula', raw_code: 'import.rawCode', citation: 'import.citation', reference: 'import.reference', source_reduced: 'import.sourceReduced', bibliography_missing: 'import.bibliographyMissing', references_twice: 'import.referencesTwice',
    typst_error: 'import.typstError', not_checked: 'import.notChecked',
  }],
]
const IMPORT_ONCE = ['header_footer', 'bibliography_missing', 'references_twice', 'not_checked'] // yes or no: a number says nothing
const IMPORT_ERRORS = {
  invalid_file: 'import.invalidFile', not_utf8: 'import.notUtf8', too_large: 'import.tooLarge', too_large_unpacked: 'import.tooLargeUnpacked', document_too_long: 'import.tooLong', unsupported_file: 'import.invalid',
  no_document: 'import.noDocument', several_documents: 'import.severalDocuments', conversion_failed: 'import.failed', latex_failed: 'import.failedLatex', conversion_timeout: 'import.tooComplex', too_complex: 'import.tooComplex',
  pandoc_missing: 'import.unavailable', busy: 'import.busy', quota: 'import.quota',
  rate_limited: 'import.rateLimited', import_failed: 'import.failed',
}
const importable = name => importReady && /\.(docx|md|markdown|tex)$/i.test(name)
function importZipTexts(entries, others, size, tex = []) { // what a ZIP without Typst files is converted from: its LaTeX document (several: the user chooses) or its one Markdown file
  if (!importReady || entries.length || size > IMPORT_MB * 1024 * 1024) return []
  if (tex.length) return tex
  const texts = others.filter(name => /\.(md|markdown)$/i.test(name))
  return texts.length === 1 ? texts : []
}
function importNote(file, inZip = '') { // what the dialog says before the import
  if (/\.tex$/i.test(inZip || file.name)) return t(inZip ? 'import.noteLatexZip' : 'import.noteLatex')
  if (inZip) return t('import.noteZip', { name: inZip.split('/').pop() })
  return t(/\.docx$/i.test(file.name) ? 'import.noteWord' : 'import.noteMarkdown')
}
function importError(status, raw) {
  let code = ''
  try { code = JSON.parse(raw).detail?.code } catch (e) {}
  if (Object.hasOwn(IMPORT_ERRORS, code)) return t(IMPORT_ERRORS[code], { mb: IMPORT_MB })
  if (status === 413) return t('import.tooLarge', { mb: IMPORT_MB }) // refused before the import saw it
  return status >= 500 ? t('import.interrupted') : expMsg(raw)
}
function mainFileChoice(names) { // a ZIP with several LaTeX documents
  const box = el('div', 'mBody zipDocs'), list = el('div', 'zipList')
  list.setAttribute('role', 'radiogroup'); list.setAttribute('aria-label', t('import.mainFile'))
  names.forEach((name, i) => {
    const label = el('label', 'mCheck'), radio = el('input'), cut = name.lastIndexOf('/') + 1, text = el('span', 'zipName')
    radio.type = 'radio'; radio.name = 'importMain'; radio.value = name; radio.checked = !i
    if (cut) text.append(el('span', 'zipDir', name.slice(0, cut)))
    text.append(name.slice(cut)); label.append(radio, text); list.append(label)
  })
  box.append(el('p', 'mText', t('import.mainFile')), list)
  return { box, value: () => list.querySelector('input:checked').value }
}
async function importFile(file, name, main = '') {
  const body = new FormData(); body.append('f', file); body.append('name', name); body.append('main', main); body.append('lang', langCur)
  let response, raw
  try { response = await fetch('/api/docs/import-file', { method: 'POST', body }); raw = await response.text() } catch (e) { throw new Error(t('import.interrupted')) }
  if (!response.ok) throw new Error(importError(response.status, raw))
  return JSON.parse(raw)
}
function importGroups(issues) { // [{code, count}] -> the groups that have something to say
  const counts = new Map(issues.map(x => [x.code, x.count]))
  return IMPORT_GROUPS.map(([title, codes]) => ({
    title, rows: Object.keys(codes).filter(code => counts.get(code) > 0).map(code => ({ text: codes[code], count: IMPORT_ONCE.includes(code) ? 0 : counts.get(code) })),
  })).filter(group => group.rows.length)
}

const IMPORT_STORE = 'typst_imports' // summaries of the last imports in this browser: [[document, issues], ...]
let importKept = null // the same list while the browser's storage is full
function importStored() {
  let list = importKept
  try { list ||= JSON.parse(localStorage.getItem(IMPORT_STORE)) } catch (e) {}
  return Array.isArray(list) ? list.filter(x => Array.isArray(x) && Array.isArray(x[1])) : []
}
function keepImport(id, issues) {
  const list = [[id, issues], ...importStored()].slice(0, 20)
  try { localStorage.setItem(IMPORT_STORE, JSON.stringify(list)); importKept = null } catch (e) { importKept = list }
}
window.importNotes = () => docId ? importStored().find(([id]) => id === docId)?.[1] : null
window.showImportNotes = () => {
  const issues = window.importNotes() || [], groups = importGroups(issues), draft = issues.find(x => x.code === 'draft') // draft: from LaTeX
  if (!groups.length && !draft) return
  const body = el('div', 'mBody impNotes')
  body.append(el('p', 'mText', t(draft ? 'import.draft' : 'import.intro', { name: docTitle })))
  if (draft?.count) body.append(el('p', 'mText', t(draft.count === 1 ? 'import.markOne' : 'import.markMany', { n: draft.count })))
  for (const { title, rows } of groups) {
    const head = el('div', 'mLabel', t(title)), list = el('ul')
    list.setAttribute('aria-label', head.textContent)
    for (const { text, count } of rows) {
      const row = el('li'); row.append(el('span', null, t(text)))
      if (count) row.append(' ', el('b', null, String(count)))
      list.append(row)
    }
    body.append(head, list)
  }
  ask(t('import.summary'), { body, noInput: true, noCancel: true, ok: t('common.close') })
}
async function openImportedFile(result) {
  if (result.issues.length) keepImport(result.id, result.issues)
  await openImportedProject(result)
  const n = importGroups(result.issues).flatMap(group => group.rows).reduce((sum, row) => sum + (row.count || 1), 0), draft = result.issues.some(x => x.code === 'draft') // from LaTeX: always worth a look
  if (!n && !draft || docId !== result.id) return
  toast({ title: t('import.imported', { name: docTitle }), description: t(!n ? 'import.compare' : n === 1 ? 'import.toCheckOne' : 'import.toCheckMany', { n }), type: 'success', duration: 15000,
    action: { label: t('import.show'), onClick: async () => { if (docId !== result.id) await openDoc(result.id); if (docId === result.id) window.showImportNotes() } } })
}
