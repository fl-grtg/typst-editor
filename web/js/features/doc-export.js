// Word and LaTeX export: the server converts (backend/services/doc_export.py), the file downloads by itself.
const EXPORT_LOSSES = { // issue codes of the server -> what is missing or different in the file
  text: 'downloads.lostText', image: 'downloads.lostImages', left_out: 'downloads.lostLayout', nested: 'downloads.lostNested', heading: 'downloads.lostHeadings',
  formula: 'downloads.lostFormulas', bibliography: 'downloads.lostSources', style: 'downloads.lostStyle', page: 'downloads.lostPages', script: 'downloads.lostCharacters',
}
const EXPORT_ERRORS = { busy: 'import.busy', conversion_timeout: 'downloads.convTooComplex', too_complex: 'downloads.convTooComplex' }
window.canConvert = () => importReady // Pandoc does both directions
window.exportRunning = false
function exportLosses(header) { // [{code, count}] as JSON -> one sentence per kind
  let found = []
  try { found = JSON.parse(header) || [] } catch (e) {}
  const counts = new Map(found.map(x => [x.code, x.count]))
  return Object.keys(EXPORT_LOSSES).filter(code => counts.get(code) > 0)
    .map(code => t(code === 'image' && counts.get(code) === 1 ? 'downloads.lostImage' : EXPORT_LOSSES[code], { n: counts.get(code) }))
}
window.exportAs = async (fmt, doc = docId, title = docTitle) => {
  if (!doc || window.exportRunning) return
  const named = text => doc === docId ? text : title + ': ' + text // another document is open by now
  const busy = on => {
    window.exportRunning = on
    for (const id of ['exportBtn', 'mobileExport']) { $(id).classList.toggle('exporting', on); $(id).setAttribute('aria-busy', String(on)) }
  }
  busy(true)
  try {
    const losses = exportLosses(await expServer(fmt, { doc }))
    if (losses.length) toast({ description: named(losses.join(' ')), type: 'warning', duration: 10000 + 4000 * losses.length })
  } catch (e) {
    toast(named(t('downloads.expServerFail', { msg: e.message || '' })), () => window.exportAs(fmt, doc, title))
  } finally { busy(false) }
}
