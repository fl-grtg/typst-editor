const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')

const load = (file, names) => new Function('window', fs.readFileSync('web/js/features/' + file, 'utf8') + `\nreturn { ${names} }`)({ I18N_LANG: 'en' })
const { deckRead, deckSource, DECK_NOTES, talkClock, clockAt, clockToggle, clockReset, clockText } = load('present-deck.js',
  'deckRead, deckSource, DECK_NOTES, talkClock, clockAt, clockToggle, clockReset, clockText')
const { qrCode } = load('present-qr.js', 'qrCode')
// one page as Touying, Polylux and Presentate mark it
const page = (p, label, step, ...notes) => [{ p, t: 'NewSlide', v: null }, { p, t: 'Idx', v: p - 1 }, { p, t: 'Overlay', v: step }, { p, t: 'LogicalSlide', v: label }, ...notes.map(v => ({ p, t: 'Note', v }))]
const spans = deck => deck.slides.map(s => [s.first, s.last])

test('a document without marks: every page is a slide without notes', () => {
  assert.deepEqual(deckRead([], 3), { slides: [0, 1, 2].map(k => ({ first: k, last: k, notes: [] })), of: [0, 1, 2], notes: ['', '', ''] })
  assert.deepEqual(deckRead(null, 0), { slides: [], of: [], notes: [] })
})

test('animation steps count as one slide', () => {
  const deck = deckRead([...page(1, 1, 0), ...page(2, 1, 1), ...page(3, 1, 2), ...page(4, 2, 0), ...page(5, 3, 0), ...page(6, 3, 1)], 6)
  assert.deepEqual(spans(deck), [[0, 2], [3, 3], [4, 5]])
  assert.deepEqual(deck.of, [0, 0, 0, 1, 2, 2])
})

test('handout pages and unnumbered slides stay slides of their own', () => {
  assert.deepEqual(spans(deckRead([...page(1, 1, 0), ...page(2, 2, 0)], 2)), [[0, 0], [1, 1]])
  assert.deepEqual(spans(deckRead([...page(1, 1, 0), ...page(2, 1, 0)], 2)), [[0, 0], [1, 1]]) // same number, but no step
  assert.deepEqual(spans(deckRead([...page(1, 1, 0), ...page(3, 1, 1)], 3)), [[0, 0], [1, 1], [2, 2]]) // text ran over onto page 2
})

test('a step shows its own note, or the ones of its slide; repeated notes appear once', () => {
  const deck = deckRead([...page(1, 1, 0, 'Hello'), ...page(2, 1, 1, 'Hello', 'And more'), ...page(3, 1, 2), ...page(4, 2, 0, '  ')], 4)
  assert.deepEqual(deck.notes, ['Hello', 'Hello\n\nAnd more', 'Hello\n\nAnd more', ''])
  assert.deepEqual(deckRead([{ p: 2, t: 'Note', v: 'a\n\n\n\nb ' }, { p: 9, t: 'Note', v: 'gone' }], 2).notes, ['', 'a\n\nb'])
})

test('the note query quotes the path and only runs for documents that can have notes', () => {
  assert.ok(deckSource('/a "b"/__doc__.typ').startsWith('#include "/a \\"b\\"/__doc__.typ"\n'))
  for (const text of ['#metadata[Hi] <note>', '#pdfpc.speaker-note("Hi")', '#import "@preview/touying:0.8.1": *']) assert.ok(DECK_NOTES.test(text), text)
  assert.ok(!DECK_NOTES.test('= Slides\nA note on @notes'))
})

test('the clock pauses, goes on and resets', () => {
  let c = talkClock(1000)
  assert.equal(clockAt(c, 6000), 5000)
  c = clockToggle(c, 6000)
  assert.equal(clockAt(c, 99000), 5000)
  c = clockToggle(c, 99000)
  assert.equal(clockAt(c, 100000), 6000)
  assert.equal(clockAt(clockReset(c, 100000), 101000), 1000) // still running
  assert.equal(clockAt(clockReset(clockToggle(c, 100000), 100000), 101000), 0) // still paused
  assert.deepEqual([0, 59999, 60000, 754000, 3600000, 36610000].map(clockText), ['0:00', '0:59', '1:00', '12:34', '1:00:00', '10:10:10'])
})

test('QR codes are the ones a scanner has read', () => {
  // sizes at the edge of each version; read back with zxing when these sums were taken
  const text = n => 'https://ex.org/?remote#'.repeat(20).slice(0, n)
  for (const [n, size] of [[5, 21], [14, 21], [15, 25], [62, 33], [63, 37], [106, 41], [107, 45], [180, 53], [181, 57], [213, 57]]) assert.equal(qrCode(text(n)).length, size)
  assert.equal(qrCode(text(214)), null)
  const sum = crypto.createHash('sha256').update([14, 62, 106, 122, 181, 213].map(n => qrCode(text(n)).map(r => r.join('')).join('\n')).join('\n\n')).digest('hex')
  assert.equal(sum, '1ee0b7fb4fb17f74521385375a1c8f1865a1201690931409a9e38349f740b60e')
})
