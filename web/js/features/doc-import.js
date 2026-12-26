// A Word or Markdown file becomes a new project (backend/services/doc_import.py). gallery.js holds the dialog.
const IMPORT_MB = 32
let importReady = false // this server can convert files (GET /api/me)
const IMPORT_GROUPS = [ // issue codes of the server in the order of the summary
  ['import.leftOut', {
    image_missing: 'import.imageMissing', image_remote: 'import.imageRemote', image_format: 'import.imageFormat', image_too_large: 'import.imageTooLarge',
    too_many_images: 'import.tooManyImages', drawing: 'import.drawing', comment: 'import.comment', header_footer: 'import.headerFooter', html: 'import.html', metadata: 'import.metadata',
  }],
  ['import.changed', {
    tracked_change: 'import.trackedChange', guessed_heading: 'import.guessedHeading', renumbered: 'import.renumbered', link_target: 'import.linkTarget', duplicate_label: 'import.duplicateLabel',
  }],
  ['import.check', {
    hidden_text: 'import.hiddenText', formula: 'import.formula', raw_code: 'import.rawCode', citation: 'import.citation', bibliography_missing: 'import.bibliographyMissing', references_twice: 'import.referencesTwice',
    typst_error: 'import.typstError', not_checked: 'import.notChecked',
  }],
]
const IMPORT_ONCE = ['header_footer', 'bibliography_missing', 'references_twice', 'not_checked'] // yes or no: a number says nothing
const IMPORT_ERRORS = {
  invalid_file: 'import.invalidFile', not_utf8: 'import.notUtf8', too_large: 'import.tooLarge', too_large_unpacked: 'import.tooLargeUnpacked', document_too_long: 'import.tooLong', unsupported_file: 'import.invalid',
  no_document: 'import.noDocument', several_documents: 'import.severalDocuments', conversion_failed: 'import.failed', conversion_timeout: 'import.tooComplex', too_complex: 'import.tooComplex',
  pandoc_missing: 'import.unavailable', busy: 'import.busy', quota: 'import.quota',
  rate_limited: 'import.rateLimited', import_failed: 'import.failed',
}
const importable = name => importReady && /\.(docx|md|markdown)$/i.test(name)
function importZipText(entries, others, size) { // the one Markdown file of a ZIP without Typst files
  const texts = importReady && !entries.length && size <= IMPORT_MB * 1024 * 1024 ? others.filter(name => /\.(md|markdown)$/i.test(name)) : []
  return texts.length === 1 ? texts[0] : ''
}
function importNote(file, inZip = '') { // what the dialog says before the import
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
async function importFile(file, name) {
  const body = new FormData(); body.append('f', file); body.append('name', name)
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
  const groups = importGroups(window.importNotes() || [])
  if (!groups.length) return
  const body = el('div', 'mBody impNotes')
  body.append(el('p', 'mText', t('import.intro', { name: docTitle })))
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
  const n = importGroups(result.issues).flatMap(group => group.rows).reduce((sum, row) => sum + (row.count || 1), 0)
  if (!n || docId !== result.id) return
  toast({ title: t('import.imported', { name: docTitle }), description: t(n === 1 ? 'import.toCheckOne' : 'import.toCheckMany', { n }), type: 'success', duration: 15000,
    action: { label: t('import.show'), onClick: async () => { if (docId !== result.id) await openDoc(result.id); if (docId === result.id) window.showImportNotes() } } })
}
