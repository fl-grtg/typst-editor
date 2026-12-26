// --- Laser pointer and pen on a slide ---
// A stage lies over every place that shows the current slide: the audience's page and the presenter's copy of it.
// All stages show the same drawing. It lives in this tab only and never reaches the document.
const INK_COLORS = [['#e5252a', 'presentation.red'], ['#1f6feb', 'presentation.blue'], ['#1a9e4b', 'presentation.green'], ['#ffc400', 'presentation.yellow']]
const INK_HOLD = 350 // ms: a longer press is the laser, a shorter one a tap, a swipe or a toggle
const inkSlides = new Map() // document + slide -> { strokes: [{ color, points }], cleared }
const inkStages = new Set() // { box, svg, dot }
let inkTool = '', inkColor = INK_COLORS[0][0], inkStroke = null
let inkAt = null, inkHeld = false, inkHoldT = 0, inkKeyT = 0, inkUsed = false // last spot of the pointer; laser by holding; inkUsed: this touch was no swipe
document.addEventListener('pointerdown', e => { if (e.isPrimary) inkUsed = false }, true) // a new touch, the stage may claim it

function inkSlide() {
  const key = docId + '|' + window.Present.slide()
  if (!inkSlides.has(key)) inkSlides.set(key, { strokes: [], cleared: null })
  return inkSlides.get(key)
}
const inkPoints = s => s.points.map(p => p.map(v => v.toFixed(1)).join()).join(' ')
function inkLine(stroke) {
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline')
  line.setAttribute('stroke', stroke.color)
  line.setAttribute('points', inkPoints(stroke))
  return line
}
function inkPaint() {
  const { strokes } = inkSlide(), ratio = window.Present.ratio()
  for (const { box, svg } of inkStages) {
    svg.setAttribute('viewBox', '0 0 1000 ' + 1000 * ratio) // the slide is 1000 wide
    svg.replaceChildren(...strokes.map(inkLine))
    box.dataset.tool = inkTool
  }
  inkDot()
}
function inkDot() {
  const show = inkAt && (inkTool === 'laser' || inkHeld), ratio = window.Present.ratio()
  for (const { dot } of inkStages) {
    dot.hidden = !show
    if (show) { dot.style.left = inkAt[0] / 10 + '%'; dot.style.top = inkAt[1] / 10 / ratio + '%' }
  }
}
function inkSpot(e, box) {
  const r = box.getBoundingClientRect(), f = 1000 / Math.max(1, r.width)
  return [(e.clientX - r.left) * f, (e.clientY - r.top) * f]
}
function inkStage() { // a new stage; the caller puts it over a slide
  const box = el('div', 'talkStage'), svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), dot = el('i', 'talkDot')
  svg.setAttribute('aria-hidden', 'true')
  dot.hidden = true
  box.append(svg, dot)
  box.addEventListener('pointerdown', e => {
    if (e.button || !e.isPrimary) return
    inkUsed = !!inkTool
    inkAt = inkSpot(e, box)
    if (inkTool === 'pen') {
      box.setPointerCapture(e.pointerId)
      inkStroke = { color: inkColor, points: [inkAt, inkAt] } // twice: a tap is a dot
      const slide = inkSlide()
      slide.strokes.push(inkStroke); slide.cleared = null
      for (const s of inkStages) s.svg.append(inkLine(inkStroke))
      window.Present.repaint()
    } else if (!inkTool) {
      const hold = () => { inkHeld = inkUsed = true; box.setPointerCapture(e.pointerId); inkDot() }
      if (e.pointerType === 'touch') inkHoldT = setTimeout(hold, INK_HOLD)
      else hold()
    } else inkDot()
  })
  box.addEventListener('pointermove', e => {
    if (!e.isPrimary) return
    const at = inkSpot(e, box)
    if (inkHoldT && inkAt && Math.hypot(at[0] - inkAt[0], at[1] - inkAt[1]) > 15) { clearTimeout(inkHoldT); inkHoldT = 0 } // a swipe
    if (!inkHoldT) inkAt = at
    if (inkStroke) {
      for (const p of e.getCoalescedEvents?.() || []) inkStroke.points.push(inkSpot(p, box))
      inkStroke.points.push(at)
      const points = inkPoints(inkStroke)
      for (const s of inkStages) s.svg.lastChild?.setAttribute('points', points)
    } else inkDot()
  })
  const up = () => { clearTimeout(inkHoldT); inkHoldT = 0; inkStroke = null; inkHeld = false; inkDot() }
  box.addEventListener('pointerup', up)
  box.addEventListener('pointercancel', up)
  box.addEventListener('pointerleave', () => { if (!inkStroke && !inkHeld) { inkAt = null; inkDot() } })
  const stage = { box, svg, dot }
  inkStages.add(stage)
  return stage
}
function inkUse(tool) { inkTool = inkTool === tool ? '' : tool; window.Present.repaint() }
function inkUndo() {
  const s = inkSlide()
  if (s.strokes.length) s.strokes.pop()
  else if (s.cleared) { s.strokes = s.cleared; s.cleared = null }
  window.Present.repaint()
}
function inkClear() {
  const s = inkSlide()
  if (s.strokes.length) { s.cleared = s.strokes; s.strokes = [] }
  window.Present.repaint()
}
function inkLaserKey(down, repeat) { // a tap on the key switches the laser, holding it shows it that long
  if (down && !repeat) { inkKeyT = Date.now(); inkUse('laser') }
  else if (!down) {
    if (inkTool === 'laser' && inkKeyT && Date.now() - inkKeyT > INK_HOLD) inkUse('laser')
    inkKeyT = 0
  }
}
