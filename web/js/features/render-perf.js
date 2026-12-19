// --- Render performance profiler: stage timings ring buffer + window.__pvPerf + inspector dialog ---
const PV_PERF_MAX = 50
const pvPerfRing = []
let pvPerfEwma = 0 // rolling EWMA of recent compile latency (drives burst-aware adaptive debounce)
let pvPerfLastQ = 0 // timestamp of previous queueRender() call

function pvPerfNow() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()
}

function pvPerfRecord(entry) {
  if (!entry) return
  pvPerfRing.push(entry)
  if (pvPerfRing.length > PV_PERF_MAX) pvPerfRing.shift()
  if (!entry.skipped && !entry.cacheHit && Number.isFinite(entry.workerCompileMs) && entry.workerCompileMs > 0) {
    pvPerfEwma = pvPerfEwma ? pvPerfEwma * 0.65 + entry.workerCompileMs * 0.35 : entry.workerCompileMs
  }
  return entry
}

function pvPerfPatch(id, fields) {
  for (let i = pvPerfRing.length - 1; i >= 0; i--) {
    if (pvPerfRing[i].id === id) { Object.assign(pvPerfRing[i], fields); return pvPerfRing[i] }
  }
  return null
}

function pvPerfDelay() { // isolated edits compile promptly; rapid typing bursts on heavy docs coalesce cleanly
  const now = pvPerfNow()
  const gap = pvPerfLastQ ? now - pvPerfLastQ : Infinity
  pvPerfLastQ = now
  if (gap > 200) return pvPerfEwma > 0 && pvPerfEwma <= 25 ? Math.min(25, RENDER_MS) : RENDER_MS
  if (pvPerfEwma <= 160) return RENDER_MS
  return Math.min(240, Math.max(RENDER_MS, Math.round(pvPerfEwma * 0.45)))
}

function pvPerfSummary() {
  const done = pvPerfRing.filter(r => !r.skipped && Number.isFinite(r.totalMs))
  if (!done.length) return { count: 0, totalRecorded: pvPerfRing.length, last: null, avgMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0, incrementalRate: 0, cacheHitRate: 0, ewmaCompileMs: Math.round(pvPerfEwma * 10) / 10, avgByStage: {} }
  const totals = done.map(r => r.totalMs).sort((a, b) => a - b)
  const round1 = v => Math.round(v * 10) / 10
  const stages = ['filesMs', 'fontsMs', 'queueMs', 'workerShadowMs', 'workerCompileMs', 'pdfLoadMs', 'layoutMs', 'preDrawMs', 'swapMs', 'diagMs', 'bgTextMs', 'outlineMs', 'syncMapMs']
  const avgByStage = {}
  for (const k of stages) {
    const vals = done.map(r => r[k]).filter(v => Number.isFinite(v))
    if (vals.length) avgByStage[k] = round1(vals.reduce((a, b) => a + b, 0) / vals.length)
  }
  const inc = done.filter(r => !r.full).length
  const hits = done.filter(r => r.cacheHit).length
  return {
    count: done.length,
    totalRecorded: pvPerfRing.length,
    last: done[done.length - 1],
    avgMs: round1(totals.reduce((a, b) => a + b, 0) / totals.length),
    p50Ms: round1(totals[Math.floor(totals.length / 2)]),
    p95Ms: round1(totals[Math.min(totals.length - 1, Math.floor(totals.length * 0.95))]),
    maxMs: round1(totals[totals.length - 1]),
    incrementalRate: Math.round((inc / done.length) * 1000) / 1000,
    cacheHitRate: Math.round((hits / done.length) * 1000) / 1000,
    ewmaCompileMs: round1(pvPerfEwma),
    avgByStage,
  }
}

window.__pvPerf = {
  record: pvPerfRecord,
  patch: pvPerfPatch,
  summary: pvPerfSummary,
  history: () => pvPerfRing.slice(),
  last: () => pvPerfRing[pvPerfRing.length - 1] || null,
  reset: () => { pvPerfRing.length = 0; pvPerfEwma = 0; pvPerfLastQ = 0 },
  delay: pvPerfDelay,
}

function openRenderPerf() {
  const { dialog, head, list } = navDialog(t('preview.perfTitle'))
  dialog.classList.add('perfDialog')
  head.prepend(el('b', null, t('preview.perfTitle')))
  const s = pvPerfSummary()
  const body = el('div', 'perfBody')
  if (!s.count) {
    body.append(el('div', 'empty', t('preview.perfEmpty')))
    list.append(body)
    dialog.showModal()
    return
  }
  const last = s.last
  const fmt = v => (Number.isFinite(v) ? v.toFixed(1) + ' ms' : '—')
  const pct = v => Math.round(v * 100) + '%'
  const cards = el('div', 'perfCards')
  const card = (label, val) => {
    const c = el('div', 'perfCard')
    c.append(el('small', null, label), el('strong', null, val))
    return c
  }
  cards.append(
    card(t('preview.perfLast'), fmt(last.totalMs)),
    card('p50 / p95', `${fmt(s.p50Ms)} / ${fmt(s.p95Ms)}`),
    card(t('preview.perfIncremental'), `${pct(s.incrementalRate)} · ${pct(s.cacheHitRate)}`),
    card(t('preview.perfDoc'), `${last.pages || 0}p · ${fmtSize(last.pdfBytes || 0)}`),
  )
  body.append(cards)

  const stageRows = [
    ['filesMs', t('preview.perfStageFiles'), '#6366f1'],
    ['fontsMs', t('preview.perfStageFonts'), '#8b5cf6'],
    ['queueMs', t('preview.perfStageQueue'), '#64748b'],
    ['workerShadowMs', t('preview.perfStageShadow'), '#f59e0b'],
    ['workerCompileMs', t('preview.perfStageCompile'), '#ef4444'],
    ['pdfLoadMs', t('preview.perfStagePdf'), '#ec4899'],
    ['layoutMs', t('preview.perfStageLayout'), '#14b8a6'],
    ['preDrawMs', t('preview.perfStageDraw'), '#0ea5e9'],
    ['swapMs', t('preview.perfStageSwap'), '#22c55e'],
  ]
  const bar = el('div', 'perfBar')
  const sum = Math.max(0.1, stageRows.reduce((a, [k]) => a + (last[k] || 0), 0))
  for (const [k, label, color] of stageRows) {
    const v = last[k] || 0
    if (v <= 0) continue
    const seg = el('span', 'perfSeg')
    seg.style.width = Math.max(1.5, (v / sum) * 100) + '%'
    seg.style.background = color
    seg.title = `${label}: ${fmt(v)}`
    bar.append(seg)
  }
  body.append(bar)

  const table = el('div', 'perfTable')
  const bgRows = [
    ['bgTextMs', t('preview.perfStageText'), '#94a3b8'],
    ['outlineMs', t('preview.perfStageOutline'), '#94a3b8'],
    ['syncMapMs', t('preview.perfStageSync'), '#94a3b8'],
  ]
  for (const [k, label, color] of [...stageRows, ...bgRows]) {
    const row = el('div', 'perfRow')
    const dot = el('span', 'perfDot')
    dot.style.background = color
    row.append(dot, el('span', 'perfLabel', label), el('code', null, fmt(last[k])), el('small', null, fmt(s.avgByStage[k])))
    table.append(row)
  }
  body.append(table)

  const actions = el('div', 'perfActions')
  const copy = el('button', 'ibtn', t('preview.perfCopy'))
  copy.onclick = () => {
    const payload = JSON.stringify({ summary: s, history: pvPerfRing.slice(-20) }, null, 2)
    navigator.clipboard?.writeText(payload).then(() => toast(t('preview.perfCopied'))).catch(() => {})
  }
  const reset = el('button', 'ibtn', t('preview.perfReset'))
  reset.onclick = () => { window.__pvPerf.reset(); dialog.close(); toast(t('preview.perfResetDone')) }
  actions.append(copy, reset)
  body.append(actions)
  list.append(body)
  dialog.showModal()
}
