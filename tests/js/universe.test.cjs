const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const source = fs.readFileSync('web/js/features/universe.js', 'utf8')
const { UNIVERSE_FIRST, universeHits } = new Function(source + '\nreturn { UNIVERSE_FIRST, universeHits }')()
const entry = (name, category = 'paper', hay = '') => ({ name, hay: `${name} ${category} ${hay}`, template: { categories: [category] } })
const names = (list, query = '', category = '') => universeHits(list, query, category).map(p => p.name)

test('the hand-picked templates come first, the others keep their order', () => {
  assert.equal(new Set(UNIVERSE_FIRST).size, UNIVERSE_FIRST.length)
  const list = ['uni-thesis', ...[...UNIVERSE_FIRST].reverse(), 'exam'].map(n => entry(n))
  assert.deepEqual(names(list), [...UNIVERSE_FIRST, 'uni-thesis', 'exam'])
  assert.deepEqual(names(list, '  '), names(list))
})

test('a picked template the registry no longer has is skipped', () => {
  const left = UNIVERSE_FIRST.slice(1)
  assert.deepEqual(names(['exam', ...left].map(n => entry(n))), [...left, 'exam'])
  assert.deepEqual(names([entry('exam')]), ['exam'])
})

test('a search or a category keeps the usual order without the picks', () => {
  const [a, b] = UNIVERSE_FIRST
  const list = [entry('zz', 'paper', 'ieee'), entry(b, 'thesis'), entry('ieee-x'), entry(a)]
  assert.deepEqual(names(list, '', 'paper'), ['zz', 'ieee-x', a])
  assert.deepEqual(names(list, 'IEEE'), ['ieee-x', a, 'zz']) // names before descriptions
  assert.deepEqual(names(list, 'ieee', 'thesis'), [])
})
