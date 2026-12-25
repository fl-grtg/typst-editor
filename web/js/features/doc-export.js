// Word and LaTeX export: the server converts (backend/services/doc_export.py) and says what the reader has to check.
const EXPORT_NAMES = { docx: 'Word', tex: 'LaTeX' }
const EXPORT_ISSUES = { // issue codes of the server in the order of the list
  image: 'downloads.issueImage', too_many_images: 'downloads.issueTooManyImages', left_out: 'downloads.issueLeftOut', nested: 'downloads.issueNested', heading: 'downloads.issueHeading',
  formula: 'import.formula', picture: 'downloads.issuePicture', bibliography: 'downloads.issueBibliography', script: 'downloads.issueScript',
}
const EXPORT_ERRORS = { busy: 'import.busy', conversion_timeout: 'downloads.convTooComplex', too_complex: 'downloads.convTooComplex' }
window.canConvert = () => importReady // Pandoc does both directions
window.openExport = fmt => openExportDlg(fmt) // for the menu
function exportIssues(header) { // [{code, count}] as JSON -> [{text, count}]
  let found = []
  try { found = JSON.parse(header) || [] } catch (e) {}
  const counts = new Map(found.map(x => [x.code, x.count]))
  return Object.keys(EXPORT_ISSUES).filter(code => counts.get(code) > 0).map(code => ({ text: EXPORT_ISSUES[code], count: ['bibliography', 'script'].includes(code) ? 0 : counts.get(code) }))
}
function exportNotes(rows) { // the export panel after the download
  const box = el('div', 'impNotes'), list = el('ul')
  box.setAttribute('role', 'status')
  box.append(el('p', 'sub', t('downloads.convDone')), list)
  for (const { text, count } of rows) {
    const row = el('li'); row.append(el('span', null, t(text)))
    if (count) row.append(' ', el('b', null, String(count)))
    list.append(row)
  }
  return box
}
