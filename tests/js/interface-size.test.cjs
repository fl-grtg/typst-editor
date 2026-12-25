const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const vm = require('node:vm')
const read = f => fs.readFileSync(__dirname + '/../../web/' + f, 'utf8')
const cut = (s, a, b) => s.slice(s.indexOf(a), s.indexOf(b, s.indexOf(a)))

function shell(size = '') {
  const c = vm.createContext({ document: { documentElement: { style: { fontSize: size } } } })
  vm.runInContext(cut(read('index.shell.html'), 'var uiMediaRules', 'if (document.documentElement'), c)
  return c
}

test('breakpoints move with the interface size and leave no window width between them', () => {
  const { uiQuery } = shell()
  assert.equal(uiQuery('(max-width: 720px)', 1), '(max-width: 720px)')
  assert.equal(uiQuery('(max-width:720px), (pointer:coarse) and (max-height:540px)', 1.5), '(max-width: 1081.48px), (pointer:coarse) and (max-height: 811.48px)')
  const limit = q => +/([\d.]+)px/.exec(q)[1]
  for (let z = 75; z <= 150; z += 5) {
    const max = limit(uiQuery('(max-width: 720px)', z / 100)), min = limit(uiQuery('(min-width: 721px)', z / 100))
    for (let w = 500; w < 1200; w++) assert.equal(+(w <= max) + (w >= min), 1, `${w}px at ${z} %`)
  }
})

test('a style sheet follows every size and is untouched again at 100 %', () => {
  const c = shell('24px'), media = text => ({ mediaText: text })
  const inner = media('(max-width: 359px)'), outer = media('(max-width: 720px)'), dark = media('(prefers-color-scheme: dark)')
  const doc = { styleSheets: [{ cssRules: [{ media: outer, cssRules: [{ media: inner }] }, { media: dark }, {}] }] }
  c.uiFit(doc)
  assert.deepEqual([outer.mediaText, inner.mediaText, dark.mediaText], ['(max-width: 1081.48px)', '(max-width: 539.98px)', '(prefers-color-scheme: dark)'])
  c.document.documentElement.style.fontSize = '12px'
  c.uiFit(doc)
  assert.equal(outer.mediaText, '(max-width: 540.73px)')
  c.document.documentElement.style.fontSize = '16px'
  c.uiFit(doc)
  assert.deepEqual([outer.mediaText, inner.mediaText], ['(max-width: 720px)', '(max-width: 359px)'])
})

test('a stored size is clamped to 75-150 % in steps of 5', () => {
  const c = vm.createContext({})
  vm.runInContext(cut(read('js/00-imports.js'), 'const UI_MIN', 'let uiScale') + '; this.uiClamp = uiClamp', c)
  assert.deepEqual([50, 75, 101, 113, 150, 200, NaN].map(c.uiClamp), [75, 75, 100, 115, 150, 150, 100])
})
