const assert = require('node:assert/strict')
const { test } = require('node:test')
const { readFileSync } = require('node:fs')
const vm = require('node:vm')

test('symbol uses follow imports, aliases and lexical scopes, not text matches', async () => {
  const { typstParser } = await import('../../vendor-cm.js')
  const ctx = vm.createContext({ typstParser, bibRef: path => path })
  vm.runInContext(readFileSync('web/js/features/typst-index.js', 'utf8'), ctx)
  const lib = { path: 'lib.typ', text: '#let badge(x) = x' }
  const doc = { doc_id: 'doc', text: `#import "lib.typ": badge
#badge(1) badge // #badge()
#let test(badge) = badge
#other(badge: badge) #obj.badge
#{ let badge = 2; badge }
#badge(3) @paper. #cite(<book>) \`@raw\`` }
  const alias = { path: 'other.typ', text: '#import "lib.typ": badge as b\n#b(1)' }
  const qualified = { doc_id: 'two', text: '#import "lib.typ"\n#lib.badge(2)' }
  const index = ctx.typstIndex([doc, lib, alias, qualified])
  const symbol = index.symbols.find(s => s.def.file === lib)
  assert.equal(symbol.signature, '(x)')
  assert.deepEqual(Array.from(symbol.uses, hit => hit.file), [lib, doc, doc, doc, doc, alias, qualified])
  assert.deepEqual(Array.from(index.citations, c => c.name), ['paper', 'book'])
  assert.equal(index.links.find(l => l.file === alias && l.from === alias.text.lastIndexOf('b')).target, symbol.def)
  const nested = { doc_id: 'nested', text: '#let f() = {\n import "lib.typ": badge\n  \n}\nOutside' }
  const inside = ctx.typstIndex([nested, lib], nested, nested.text.indexOf('  ') + 1)
  assert.equal(inside.visible.get('badge').def.file, lib)
  assert.equal(ctx.typstIndex([nested, lib], nested, nested.text.length).visible.has('badge'), false)
})

test('rename guards lexical names in affected files, including wildcard imports', async () => {
  const { typstParser } = await import('../../vendor-cm.js')
  const ctx = vm.createContext({ typstParser, bibRef: path => path })
  vm.runInContext(readFileSync('web/js/features/typst-index.js', 'utf8'), ctx)
  const index = ctx.typstIndex([
    { path: 'lib.typ', text: '#let badge = 1' },
    { doc_id: 'one', text: '#import "lib.typ": badge\n#text(fill: obj.color)[#badge]' },
    { doc_id: 'two', text: '#import "lib.typ": *\n#let reserved = 2' },
    { path: 'bridge.typ', text: '#import "lib.typ": *\n#let badge = 2' },
    { doc_id: 'downstream', text: '#import "bridge.typ": *\n#table[valid]' },
    { doc_id: 'other', text: '#let unrelated(size) = size' },
  ])
  const names = index.renameNames(index.symbols[0])
  for (const key of ['reserved', 'text', 'obj', 'table']) assert.ok(names.has(key), key)
  for (const key of ['fill', 'color', 'size', 'unrelated']) assert.ok(!names.has(key), key)
})
