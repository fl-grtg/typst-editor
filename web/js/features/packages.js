// Typst Universe packages while typing #import "@preview/…": names first, then versions.
let pkgList = null, pkgListLoad = null, pkgListRetry = 0
function loadPackages() { // about 110 KB compressed, fetched on first use and kept until the page reloads
  return pkgListLoad ||= api('GET', '/api/packages').then(r => pkgList = r).finally(() => { pkgListLoad = null })
}
function packageComplete(query, pos, to, explicit) { // query: the text between the opening quote and the cursor
  const from = pos - query.length
  const insert = (text, back = 0, more = false) => (view, c, a, b) => {
    view.dispatch({ changes: { from: a, to: b, insert: text }, selection: { anchor: a + text.length - back }, userEvent: 'input.complete' })
    if (more) startCompletion(view)
  }
  const m = query.match(/^@preview\/([a-z0-9-]*)(?::([\d.]*))?$/)
  if (!m) {
    if (!'@preview/'.startsWith(query)) return null
    return { from, to, filter: false, options: [{ label: '@preview/', detail: 'Typst Universe', type: 'namespace', apply: insert('@preview/"', 1, true) }] }
  }
  if (!pkgList) { // offline: no list, and no new request for every key
    if (Date.now() < pkgListRetry) return null
    return loadPackages().then(() => packageComplete(query, pos, to, explicit), () => { pkgListRetry = Date.now() + 10_000; return null })
  }
  const [, name, version] = m
  if (version === undefined) {
    const rank = p => p.name === name ? 0 : p.name.startsWith(name) ? 1 : p.name.includes('-' + name) ? 2 : p.name.includes(name) ? 3
      : name.length > 2 && p.description.toLowerCase().includes(name) ? 4 : 5
    const options = pkgList.map(p => ({ p, r: rank(p) })).filter(x => x.r < 5).sort((a, b) => a.r - b.r).slice(0, 50)
      .map(({ p }) => ({ label: p.name, detail: p.description, type: 'namespace', apply: insert(`@preview/${p.name}:"`, 1, true) }))
    return options.length ? { from, to, filter: false, options } : null
  }
  const pkg = pkgList.find(p => p.name === name)
  if (!pkg) return null
  const newer = new Set(pkg.unsupported)
  // Ctrl+Space on a finished import lists every version, otherwise a complete one needs no help.
  const known = pkg.versions.includes(version)
  const versions = known ? (explicit ? pkg.versions : []) : pkg.versions.filter(v => v.startsWith(version))
  const options = [...versions.filter(v => !newer.has(v)), ...versions.filter(v => newer.has(v))].slice(0, 50)
    .map(v => ({ label: v, type: 'constant', ...(newer.has(v) ? { detail: t('editor.pkgNewerTypst') } : {}), apply: insert(v + '"') }))
  return options.length ? { from: pos - version.length, to, filter: false, options } : null
}
