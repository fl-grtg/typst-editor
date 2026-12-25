const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const zlib = require('node:zlib')

// The letter map of fixtures/paper/main.typ as the patched compiler wrote it (compiler/README.md).
const dir = 'tests/js/fixtures/paper/'
const main = fs.readFileSync(dir + 'main.typ', 'utf8').replace(/\r/g, ''), chapter = fs.readFileSync(dir + 'chapter.typ', 'utf8').replace(/\r/g, '')
const M = vm.runInThisContext(fs.readFileSync('web/js/features/paper.js', 'utf8') + ';({ paperParse, paperText, paperWord, paperBlock, paperHit, paperBoxes, paperOrigin, paperHome, paperShare, paperReach, paperAim, paperPress, paperAnchor, paperPlaces, paperCopy, paperMove })')
const load = () => M.paperParse(new Uint8Array(zlib.gunzipSync(fs.readFileSync(dir + 'map.bin.gz'))), new Map([['', main], ['chapter.typ', chapter]]), '/__doc__.typ')
const P = load()

function find(text, nth = 0) { // the nth printed copy of a text
  const chars = [...text]
  let i = -1
  for (let k = 0; k <= nth; k++) i = P.units.findIndex((_, j) => j > i && chars.every((c, n) => P.units[j + n]?.s === c))
  assert.ok(i >= 0, text)
  return [i, i + chars.length]
}
const source = o => (o.key ? chapter : main).slice(o.from, o.to)
const anchor = (text, nth) => source(M.paperAnchor(P, ...find(text, nth)))
const all = M.paperText(P, 0, P.n, true)

test('copied text reads like the document, not like its lines', () => {
  assert.match(all, /fifteen consecutive days, which is considerably longer than the originally anticipated measurement period\./)
  assert.match(all, /\n• First point about speed\n• Second point about cost\n1\. Nested detail\n/)
  assert.match(all, /\nName\tValue\tUnit\nSpeed\t12\tm\/s\nMass\t12\tkg\n/)
  assert.match(all, /1 Introduction\t1\n1\.1 Method\t1\n/)
  assert.match(all, /def run\(x\):\n {4}return x \+ 1/)
  assert.match(all, /مرحبا بالعالم/)
  assert.doesNotMatch(all, /Annual Report/) // running headers stay out
  assert.match(all, /1Water needs care\.$/) // footnotes follow the text they interrupt
})

test('a paragraph over a column break is one paragraph', () => {
  const [i] = find('left column')
  assert.equal(M.paperText(P, ...M.paperBlock(P, i)), 'The left column holds one short argument about cost and speed, followed by more words to fill it.')
})

test('a word broken over two lines is one word', () => {
  assert.equal(M.paperText(P, ...M.paperWord(P, find('ably')[0])), 'considerably')
})

test('a comment lands on the code that printed the text', () => {
  assert.equal(anchor('office workflow'), 'office workflow')
  assert.equal(anchor('Lumen'), '#product')
  assert.equal(anchor('product Lumen ships'), 'product #product ships')
  assert.equal(anchor('calibration'), 'calibration') // printed by a function
  assert.equal(anchor('SMALL'), 'small') // changed by the layout
  assert.equal(anchor('•'), 'First point about speed') // generated: the text beside it
  assert.equal(M.paperAnchor(P, ...find('repeats the title')).key, 'chapter.typ')
})

test('text printed twice keeps its copies apart', () => {
  const second = find('office in Paris'), o = M.paperAnchor(P, ...second), places = M.paperPlaces(P, o.key, o.from, o.to)
  assert.deepEqual(places.map(p => M.paperText(P, p.from, p.to)), ['office in Berlin', 'office in Paris'])
  assert.deepEqual(M.paperCopy(P, places, 2), [places[1]])
  // a copy added or removed before it changes the number, not the words
  assert.deepEqual(M.paperCopy(P, places, 1, 'office in Paris'), [places[1]])
  assert.deepEqual(M.paperCopy(P, places, 3, 'in  Berlin'), [places[0]])
  assert.deepEqual(M.paperCopy(P, places, 2, 'office in'), [places[1]]) // in both: the number decides
  assert.deepEqual(M.paperCopy(P, places, 2, 'gone'), [places[1]])
  const heading = M.paperAnchor(P, ...find('Method', 1)), copies = M.paperPlaces(P, heading.key, heading.from, heading.to)
  assert.equal(copies.length, 2) // table of contents and heading
  assert.deepEqual(M.paperCopy(P, copies, 0), [copies[1]])
})

test('every printed word can be commented and its mark comes back to the page', () => {
  let words = 0, home = 0
  for (let i = 0; i < P.n;) {
    if (/\s/.test(P.units[i].s) || P.runs[P.runOf[i]].kind === 11) { i++; continue } // 11: dotted leaders
    const [a, b] = M.paperWord(P, i), o = M.paperAnchor(P, a, b)
    i = Math.max(i + 1, b)
    words++
    assert.ok(o, M.paperText(P, a, b))
    const hits = M.paperPlaces(P, o.key, o.from, o.to)
    assert.ok(hits.length, M.paperText(P, a, b))
    if (hits.some(p => p.hits.some(h => h >= a && h < b))) home++
  }
  assert.ok(home / words > .9, home + ' of ' + words) // the rest are numbers and bullets, marked at the text beside them
})

test('a point on a letter finds this letter', () => {
  for (const i of [find('efficient')[0], find('Speed', 0)[0], find('right column')[0]]) {
    const [[page, [box]]] = M.paperBoxes(P, i, i + 1), { m, x, x1, y, h } = box, u = (x + x1) / 2, v = y + h / 2
    const hit = M.paperHit(P, page, m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5])
    assert.equal(hit.i, i)
    assert.equal(hit.on, true)
  }
})

test('a selection stays on its text when something before it changes', () => {
  const next = load(), [from, to] = find('Water needs care')
  next.units = [...next.units.slice(0, 40), { s: 'x' }, { s: 'y' }, ...next.units.slice(40)]; next.n += 2
  assert.deepEqual(M.paperMove(P, next, from, to), [from + 2, to + 2])
})

test('a long selection is one passage of source, without far definitions', () => {
  const from = find('product Lumen')[0], to = find('raw code')[1], o = M.paperOrigin(P, from, to)
  assert.ok(source(o).startsWith('product #product ships'), source(o).slice(0, 60))
  assert.ok(source(o).endsWith('raw code'), source(o).slice(-60))
  assert.equal(M.paperOrigin(P, 0, P.n, 'chapter.typ').key, 'chapter.typ') // the share of another file
})

// Middle of a printed text, as a pointer sees it.
const spot = range => { const [page, boxes] = [...M.paperBoxes(P, ...range)][0], b = boxes[0], m = b.m, x = (b.x + b.x1) / 2, y = b.y + b.h / 2; return [page, m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] }
const dragged = (from, to) => { const p = M.paperAim(P, ...to, M.paperReach(P, from[0])).p; return M.paperText(P, Math.min(from[0], p), Math.max(from[1], p)) }

test('a drag that begins in the page header goes on into the text', () => {
  const head = find('Annual Report'), [page, x, y] = spot(head)
  assert.match(dragged(head, spot(find('fifteen'))), /^Annual Report\n[^]*Introduction[^]*took fif/)
  assert.equal(M.paperAim(P, page, x + 500, y, M.paperReach(P, head[0])).i, head[1] - 1) // within the header it stays there
  assert.match(dragged(find('This report'), spot(head)), /^\w* ?Report\n[^]*This report$/) // and up into it
})

test('a drag from the text only takes in the header of the page it began on', () => {
  const from = find('Coloured'), [page, x, y] = spot(find('Annual Report'))
  const start = P.runs[P.runOf[from[0]]].page
  if (start !== page) assert.notEqual(P.runs[P.runOf[M.paperAim(P, page, x, y, M.paperReach(P, from[0])).i]].stream, 1)
  assert.doesNotMatch(M.paperText(P, find('This report')[0], from[1]), /Annual/)
})

test('a drag may cross from the text into a footnote and back', () => {
  const body = find('our website'), note = find('Water needs care.', 1)
  assert.equal(P.runs[P.runOf[note[0]]].stream, 2)
  assert.match(dragged(body, spot(note)), /^our website[^]*Water/)
  assert.match(dragged(note, spot(body)), /site for details[^]*Water needs care\.$/)
  const o = M.paperOrigin(P, find('Water needs care.')[0], note[1])
  assert.ok(source(o).startsWith('Water needs care.#footnote[Water needs care.]'), source(o).slice(0, 60))
})

test('a selection belongs to its file, across files to the one that includes them', () => {
  const at = main.indexOf('#include'), sites = new Map([['', [{ at, end: at + '#include "chapter.typ"'.length, key: 'chapter.typ' }]], ['chapter.typ', []]])
  const a = find('raw code'), b = find('repeats the title')
  assert.equal(M.paperHome(P, ...b, sites), 'chapter.typ')
  assert.equal(M.paperHome(P, ...find('Annual Report'), sites), '')
  assert.equal(M.paperHome(P, a[0], b[1], sites), '')
  const both = M.paperShare(P, a[0], b[1], '', sites)
  assert.ok(source(both).startsWith('raw code') && source(both).endsWith('#include "chapter.typ"'), source(both).slice(-60))
  assert.equal(source(M.paperShare(P, ...b, '', sites)), '#include "chapter.typ"') // seen from the document
  assert.equal(M.paperShare(P, ...a, 'chapter.typ', sites), null)
  assert.ok(source(M.paperShare(P, 0, find('fifteen')[1], '', sites)).endsWith('took fifteen')) // the contents list the chapter, that is not its text
})

test('every printed piece can be pressed, and headers, footers and notes lead on into the text', () => {
  // A cover page with narrow margins, headers with a line, notes, placed text, columns, a watermark and a tall formula.
  const text = fs.readFileSync(dir + 'pages.typ', 'utf8').replace(/\r/g, '')
  const Q = M.paperParse(new Uint8Array(zlib.gunzipSync(fs.readFileSync(dir + 'pages.bin.gz'))), new Map([['', text]]), '/__doc__.typ')
  const at = (i, share) => { const r = Q.runs[Q.runOf[i]], u = Q.units[i], m = r.m, x = u.x0 + (u.x1 - u.x0) * share, y = -(r.asc + r.desc) / 2; return [r.page, m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] }
  const say = r => 'page ' + r.page + ': ' + Q.units.slice(r.at, r.end).map(u => u.s).join('')
  const runs = Q.runs.filter(r => /\S/.test(Q.units[r.at].s) && r.kind !== 11), back = r => M.paperReach(Q, r.at).back
  assert.deepEqual([...new Set(runs.filter(back).map(say))], ['page ' + runs.find(back)?.page + ': SECRET'])
  for (const r of runs) assert.equal(M.paperPress(Q, ...at(r.at, .5)).i, r.at, say(r))
  for (const a of runs) for (const b of runs) {
    if (a.page !== b.page || !a.stream || back(a) || back(b)) continue
    assert.equal(M.paperAim(Q, ...at(b.at, .5), M.paperReach(Q, a.at)).i, b.at, say(a) + ' -> ' + say(b))
  }
})
