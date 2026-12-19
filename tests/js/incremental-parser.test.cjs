const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const compSrc = fs.readFileSync('web/js/20-completions.js', 'utf8')

let CMV
test.before(async () => { CMV = await import('../../vendor-cm.js') })

function loadInstaller() {
  const start = compSrc.indexOf('function installIncrementalTypstParser(')
  const end = compSrc.indexOf('installIncrementalTypstParser(typstSupport.language.parser)')
  assert.ok(start > 0 && end > start, 'installIncrementalTypstParser bounds found')
  const ctx = vm.createContext({ WeakMap, RangeError, Math, Array, RegExp })
  vm.runInContext(compSrc.slice(start, end), ctx)
  return ctx.installIncrementalTypstParser
}

function makeTrackedParser() {
  const install = loadInstaller()
  const sup = CMV.typst_lezer()
  const parser = sup.language.parser
  const stats = { calls: 0, chars: 0, sizes: [], reset() { this.calls = 0; this.chars = 0; this.sizes = [] } }
  const orig = parser.createParse.bind(parser)
  parser.createParse = (input, fragments, ranges) => {
    stats.calls++
    stats.chars += input.length
    stats.sizes.push(input.length)
    return orig(input, fragments, ranges)
  }
  install(parser)
  return { sup, parser, stats }
}

const strInput = s => ({ length: s.length, lineChunks: false, chunk: p => s.slice(p), read: (a, b) => s.slice(a, b) })

function flat(tree) {
  const out = []
  tree.iterate({ enter(n) { out.push(`${n.name}:${n.from}-${n.to}`) } })
  return out
}

function parseDoc(parser, text, frags = [], stopAt = null) {
  const p = parser.createParse(strInput(text), frags, [{ from: 0, to: text.length }])
  if (stopAt != null) p.stopAt(stopAt)
  return p.advance()
}

function applyEdit(parser, prevTree, prevText, edit) {
  const nextText = prevText.slice(0, edit.from) + edit.insert + prevText.slice(edit.to)
  const delta = edit.insert.length - (edit.to - edit.from)
  const frags = []
  if (edit.from > 0) frags.push({ from: 0, to: edit.from, offset: 0, tree: prevTree })
  if (edit.to < prevText.length) frags.push({ from: edit.from + edit.insert.length, to: nextText.length, offset: -delta, tree: prevTree })
  const nextTree = parseDoc(parser, nextText, frags)
  return { text: nextText, tree: nextTree }
}

function assertMatchesVendor(refParser, tree, text, label, stopAt = null) {
  const expected = stopAt == null ? refParser.parse(text) : parseDoc(refParser, text, [], stopAt)
  assert.deepEqual(flat(tree), flat(expected), `${label}: AST mismatch`)
  assert.equal(tree.toString(), expected.toString(), `${label}: toString mismatch`)
}

function makeNestedThesis(paras = 40) {
  return '#let thesis = [\n' + ('This is *normal* prose with @sec1 and $ x $ interspersed. '.repeat(22) + '\n\n').repeat(paras) + ']'
}

function makeProsePages(pages = 100) {
  const block = k => [
    `= Section ${k} <sec:p${k}>`,
    `This is *normal* prose in section ${k} with @sec:p1 and $ E_${k} = m c^2 + sum_(i=1)^${k} x_i $ interspersed. `.repeat(6),
    '',
    `Another paragraph for section ${k} mentioning _emphasis_, #lorem(30), and https://example.com/s/${k}#top.`,
    `More prose with "smart quotes" and half-open interval $ [0, ${k}) $ plus inline \`code_${k}\`. `.repeat(5),
    '',
    `- List item A in section ${k}`,
    `- List item B in section ${k}`,
    '',
    '#pagebreak()',
    '',
  ].join('\n')
  return '#set heading(numbering: "1.")\n\n' + Array.from({ length: pages }, (_, i) => block(i + 1)).join('\n')
}

test('long nested ContentBlock (#let thesis = [...]) parses in 1 call on cold, incremental, partial, and 0 calls on no-op', () => {
  const refParser = CMV.typst_lezer().language.parser
  const { parser, stats } = makeTrackedParser()
  const doc0 = makeNestedThesis(40)
  assert.ok(doc0.length > 50000)

  // Cold full parse: must be exactly 1 vendor call, exact doc.length chars
  stats.reset()
  const t0 = parseDoc(parser, doc0)
  assertMatchesVendor(refParser, t0, doc0, 'nested thesis cold')
  assert.equal(stats.calls, 1, `expected 1 cold call, got ${stats.calls}`)
  assert.equal(stats.chars, doc0.length)

  // No-op re-parse with full unchanged fragment: 0 vendor calls, returns cached tree
  stats.reset()
  const tNoop = parseDoc(parser, doc0, [{ from: 0, to: doc0.length, offset: 0, tree: t0 }])
  assert.equal(tNoop, t0)
  assert.equal(stats.calls, 0)
  assert.equal(stats.chars, 0)

  // Incremental edit in the middle of the nested block: 1 call, exact length
  stats.reset()
  const mid = Math.floor(doc0.length / 2)
  const e1 = applyEdit(parser, t0, doc0, { from: mid, to: mid, insert: 'edited ' })
  assertMatchesVendor(refParser, e1.tree, e1.text, 'nested thesis incremental mid')
  assert.equal(stats.calls, 1, `expected 1 incremental call, got ${stats.calls}`)
  assert.equal(stats.chars, e1.text.length)

  // Incremental edit inserting a blank-line paragraph inside the nested block: 1 call
  stats.reset()
  const e2 = applyEdit(parser, e1.tree, e1.text, { from: mid + 20, to: mid + 20, insert: '\n\nNew paragraph *inside* thesis.\n\n' })
  assertMatchesVendor(refParser, e2.tree, e2.text, 'nested thesis incremental parbreak')
  assert.equal(stats.calls, 1)
  assert.equal(stats.chars, e2.text.length)

  // Partial stopAt parse + extension to full length: 1 call each
  stats.reset()
  const tPart = parseDoc(parser, doc0, [], 12000)
  assertMatchesVendor(refParser, tPart, doc0, 'nested thesis stopAt(12000)', 12000)
  assert.equal(stats.calls, 1)
  assert.equal(stats.chars, 12000)

  stats.reset()
  const tExt = parseDoc(parser, doc0, [{ from: 0, to: 12000, offset: 0, tree: tPart }])
  assertMatchesVendor(refParser, tExt, doc0, 'nested thesis extend after stopAt')
  assert.equal(stats.calls, 1)
  assert.equal(stats.chars, doc0.length)
})

test('all other long multi-paragraph nested constructs parse in 1 call (cold & incremental) and match vendor AST', () => {
  const refParser = CMV.typst_lezer().language.parser
  const para = 'This is *normal* prose with @sec1 and $ x $ interspersed. '.repeat(22) + '\n\n'
  const cases = [
    ['CodeBlock', '#let f = {\n' + ('  let v = 1 + 2\n\n'.repeat(200)) + '}'],
    ['Array', '#let xs = (\n' + ('  "item with text",\n\n'.repeat(160)) + ')'],
    ['CodeString', '#let s = "\n' + ('plain string line with words\n\n'.repeat(120)) + '"'],
    ['Equation', '$\n' + ('x_1 + y_2 = z_3\n\n'.repeat(180)) + '$'],
    ['NestedBlockComment', '/* outer /* inner */\n' + para.repeat(12) + '*/'],
    ['RawBlock3', '```typ\n' + para.repeat(12) + '```'],
    ['RawBlock4WithTriple', '````\n```\n' + para.repeat(12) + '````'],
    ['ShowClosureContent', '#show: doc => [\n' + para.repeat(12) + ']'],
    ['RefContentBlock', '@sec1[\n' + para.repeat(12) + ']'],
  ]
  for (const [name, doc] of cases) {
    assert.ok(doc.length > 2500, `${name} exceeds CHUNK_MIN_DOC`)
    const { parser, stats } = makeTrackedParser()
    const t0 = parseDoc(parser, doc)
    assertMatchesVendor(refParser, t0, doc, `${name} cold`)
    assert.equal(stats.calls, 1, `${name} cold calls=${stats.calls}`)
    assert.equal(stats.chars, doc.length, `${name} cold chars=${stats.chars}`)

    stats.reset()
    const pos = Math.floor(doc.length / 2)
    const e1 = applyEdit(parser, t0, doc, { from: pos, to: pos, insert: 'x' })
    assertMatchesVendor(refParser, e1.tree, e1.text, `${name} incremental`)
    assert.equal(stats.calls, 1, `${name} incremental calls=${stats.calls}`)
    assert.equal(stats.chars, e1.text.length, `${name} incremental chars=${stats.chars}`)
  }
})

test('mixed prose + long nested block + prose reuses untouched chunks across all regions', () => {
  const refParser = CMV.typst_lezer().language.parser
  const { parser, stats } = makeTrackedParser()
  const lead = makeProsePages(15)
  const nested = makeNestedThesis(25)
  const trail = makeProsePages(15)
  const doc0 = lead + '\n\n' + nested + '\n\n' + trail

  // Cold parse: every character parsed exactly once (no growing-prefix retries)
  const t0 = parseDoc(parser, doc0)
  assertMatchesVendor(refParser, t0, doc0, 'mixed cold')
  assert.equal(stats.chars, doc0.length, `expected 1.0x cold chars, got ${stats.chars}/${doc0.length}`)

  // Edit in leading prose: 1 small chunk call, reuses nested block + trailing prose
  stats.reset()
  const leadPos = lead.indexOf('Section 5')
  const e1 = applyEdit(parser, t0, doc0, { from: leadPos, to: leadPos, insert: 'X' })
  assertMatchesVendor(refParser, e1.tree, e1.text, 'mixed edit leading prose')
  assert.equal(stats.calls, 1)
  assert.ok(stats.chars < 4000, `expected small leading edit, got ${stats.chars} chars`)

  // Edit in trailing prose: 1 small chunk call, reuses leading prose + nested block
  stats.reset()
  const trailPos = e1.text.lastIndexOf('Section 10')
  const e2 = applyEdit(parser, e1.tree, e1.text, { from: trailPos, to: trailPos, insert: 'Y' })
  assertMatchesVendor(refParser, e2.tree, e2.text, 'mixed edit trailing prose')
  assert.equal(stats.calls, 1)
  assert.ok(stats.chars < 4000, `expected small trailing edit, got ${stats.chars} chars`)

  // Edit inside nested block: 1 call for only the nested chunk, reuses both leading and trailing prose
  stats.reset()
  const nestedStart = e2.text.indexOf('#let thesis = [')
  const nestedPos = nestedStart + Math.floor(nested.length / 2)
  const e3 = applyEdit(parser, e2.tree, e2.text, { from: nestedPos, to: nestedPos, insert: 'Z' })
  assertMatchesVendor(refParser, e3.tree, e3.text, 'mixed edit inside nested block')
  assert.equal(stats.calls, 1)
  assert.ok(stats.chars < nested.length + 3000, `expected only nested chunk re-parsed, got ${stats.chars} vs nested ${nested.length}`)
})

test('100-page prose ordinary edits reuse nearly entire tree with strict work bounds', () => {
  const refParser = CMV.typst_lezer().language.parser
  const { parser, stats } = makeTrackedParser()
  const doc0 = makeProsePages(100)
  assert.ok(doc0.length > 100000, `expected large 100-page doc, got ${doc0.length}`)

  // Cold parse: exact 1.0x chars
  let curText = doc0
  let curTree = parseDoc(parser, curText)
  assertMatchesVendor(refParser, curTree, curText, '100-page cold')
  assert.equal(stats.chars, curText.length)

  const edits = [
    ['offset 0 insert', s => ({ from: 0, to: 0, insert: '// header\n' })],
    ['early prose', s => { const p = s.indexOf('Section 3 '); return { from: p + 8, to: p + 8, insert: 'edited ' } }],
    ['middle prose', s => { const p = s.indexOf('Section 50 '); return { from: p + 8, to: p + 8, insert: 'mid ' } }],
    ['late prose', s => { const p = s.indexOf('Section 95 '); return { from: p + 8, to: p + 8, insert: 'late ' } }],
    ['EOF append', s => ({ from: s.length, to: s.length, insert: '\n= Appendix\nDone.\n' })],
    ['split paragraph', s => { const p = s.indexOf('Another paragraph for section 40'); return { from: p + 15, to: p + 15, insert: '\n\n' } }],
    ['merge split paragraph', s => { const p = s.indexOf('Another paragra\n\nph for section 40'); return { from: p + 15, to: p + 17, insert: '' } }],
    ['merge chunk boundary parbreak', s => { const p = s.indexOf('\n\n= Section 55 '); return { from: p, to: p + 2, insert: '\n' } }],
  ]
  for (const [label, mkEdit] of edits) {
    stats.reset()
    const next = applyEdit(parser, curTree, curText, mkEdit(curText))
    curText = next.text
    curTree = next.tree
    assertMatchesVendor(refParser, curTree, curText, `100-page ${label}`)
    assert.ok(stats.calls <= 3, `${label}: too many calls (${stats.calls})`)
    assert.ok(stats.chars < 6000, `${label}: re-parsed ${stats.chars} chars on ${curText.length}-char doc`)
  }
})

test('Typst boundary semantics match vendor parser across all subtle constructs (cold and incremental)', () => {
  const refParser = CMV.typst_lezer().language.parser
  const filler = ('Regular paragraph prose with *bold*, _italics_, @sec1, and $ a + b $. '.repeat(20) + '\n\n')

  const cases = [
    ['unclosed top-level markup bracket', filler + 'prefix [ open bracket\n\n' + filler + 'closing ] bracket\n\n' + filler],
    ['list item + indented continuation', filler + '- list item\n\n  indented continuation paragraph\n\n' + filler],
    ['list item + line comment + indented', filler + '- list item\n\n// comment between\n  indented continuation\n\n' + filler],
    ['list item + block comment + indented', filler + '- list item\n\n/* comment */\n  indented continuation\n\n' + filler],
    ['enum item + indented continuation', filler + '+ enum item\n\n  indented continuation\n\n' + filler],
    ['term item + indented continuation', filler + '/ term: description\n\n  indented continuation\n\n' + filler],
    ['shebang at offset 0 vs after parbreak', '#!shebang line\n\n' + filler + '#!not-a-shebang\n\n' + filler],
    ['leading spaces after parbreak', filler + 'paragraph\n\n  indented line\n\n' + filler],
    ['spaces on blank line', filler + 'paragraph\n   \nnext paragraph\n\n' + filler],
    ['CRLF line endings', (filler + '= Heading\n\nBody text.\n\n' + filler).replace(/\n/g, '\r\n')],
    ['half-open math interval and math string', filler + '$ [0, 1) $ and $ #let s = "a$b"; s $\n\n' + filler],
    ['URL with hash and slashes before block', filler + 'See https://example.com/a#b and #let x = [\n\n' + filler + ']\n\n' + filler],
    ['escaped delimiters in markup', filler + 'escaped \\[ and \\\\[\n\n' + filler + ']\n\n' + filler],
    ['markup quotes after embedded code', filler + '#foo(1) "quote\n\nstill markup"\n\n#foo"quote2\n\nstill2"\n\n#let a = 1; "quote3\n\nstill3"\n\n#[x] "q4\n\ns4"\n\n' + filler],
    ['unclosed strong and emph at parbreak', filler + '*unclosed strong\n\nnext* and _unclosed emph\n\nnext_\n\n' + filler],
    ['nested stmt closed by bracket', filler + '#[#let x = 1]\n\n#[#let y = "a\n\nb"]\n\n#if true [\n\na\n\n] else [\n\nb\n\n]\n\n' + filler],
  ]

  for (const [name, doc] of cases) {
    assert.ok(doc.length > 2000, `${name} exceeds CHUNK_MIN_DOC`)
    const { parser, stats } = makeTrackedParser()
    const t0 = parseDoc(parser, doc)
    assertMatchesVendor(refParser, t0, doc, `boundary cold: ${name}`)
    assert.ok(stats.chars <= doc.length * 2, `boundary cold work bound: ${name} (${stats.chars}/${doc.length})`)
  }

  // Incremental boundary transitions:
  // 1. Adding lone '[' in chunk 1 changes ']' in chunk 3 from Error to Text
  {
    const { parser } = makeTrackedParser()
    const doc0 = filler + 'chunk one text\n\n' + filler + 'chunk three ] text\n\n' + filler
    const t0 = parseDoc(parser, doc0)
    assertMatchesVendor(refParser, t0, doc0, 'incr top [ before')
    const p = doc0.indexOf('chunk one')
    const e1 = applyEdit(parser, t0, doc0, { from: p, to: p, insert: '[ ' })
    assertMatchesVendor(refParser, e1.tree, e1.text, 'incr top [ after open')
    const e2 = applyEdit(parser, e1.tree, e1.text, { from: p, to: p + 2, insert: '' })
    assertMatchesVendor(refParser, e2.tree, e2.text, 'incr top [ after close')
  }

  // 2. Indenting a line after a list item's parbreak merges it into ListItem
  {
    const { parser } = makeTrackedParser()
    const doc0 = filler + '- item one\n\nparagraph after\n\n' + filler
    const t0 = parseDoc(parser, doc0)
    assertMatchesVendor(refParser, t0, doc0, 'incr list before')
    const p = doc0.indexOf('paragraph after')
    const e1 = applyEdit(parser, t0, doc0, { from: p, to: p, insert: '  ' })
    assertMatchesVendor(refParser, e1.tree, e1.text, 'incr list after indent')
    const e2 = applyEdit(parser, e1.tree, e1.text, { from: p, to: p + 2, insert: '' })
    assertMatchesVendor(refParser, e2.tree, e2.text, 'incr list after unindent')
  }

  // 3. Inserting '#!' right after a parbreak must NOT produce Shebang
  {
    const { parser } = makeTrackedParser()
    const doc0 = filler + 'normal line\n\n' + filler
    const t0 = parseDoc(parser, doc0)
    const p = doc0.indexOf('normal line')
    const e1 = applyEdit(parser, t0, doc0, { from: p, to: p, insert: '#!' })
    assertMatchesVendor(refParser, e1.tree, e1.text, 'incr #! after parbreak')
  }
})

test('adversarial unclosed delimiters and errors stay strictly linear and recover incremental reuse', () => {
  const refParser = CMV.typst_lezer().language.parser
  const doc0 = makeProsePages(35)

  const openClosePairs = [
    ['block comment', '\n/* unclosed ', ' */\n', '= Section 22 '],
    ['content bracket', '\n#let b = [\n', '\n]\n', '= Section 22 '],
    ['equation', '\n$ a + ', ' $\n', 'This is *normal* prose in section 10'],
    ['raw fence', '\n```typ\n', '\n```\n', '= Section 22 '],
    ['incomplete call', '\n#ref(<sec:p', '>)\n', '= Section 10 '],
  ]

  for (const [name, openStr, closeStr, closeTarget] of openClosePairs) {
    const { parser, stats } = makeTrackedParser()
    let curText = doc0
    let curTree = parseDoc(parser, curText)
    assertMatchesVendor(refParser, curTree, curText, `adversarial init ${name}`)

    // Open unclosed construct before section 10
    stats.reset()
    const pOpen = curText.indexOf('= Section 10 ')
    const eOpen = applyEdit(parser, curTree, curText, { from: pOpen, to: pOpen, insert: openStr })
    curText = eOpen.text; curTree = eOpen.tree
    assertMatchesVendor(refParser, curTree, curText, `adversarial open ${name}`)
    assert.ok(stats.chars <= curText.length, `open ${name}: chars ${stats.chars} exceeded doc length ${curText.length}`)
    assert.ok(stats.calls <= 3, `open ${name}: expected <= 3 calls, got ${stats.calls}`)

    // Edit while unclosed: prefix before section 10 stays reused, still linear & bounded calls
    stats.reset()
    const pMid = curText.indexOf('Section 20 ')
    const eMid = applyEdit(parser, curTree, curText, { from: pMid, to: pMid, insert: 'typing ' })
    curText = eMid.text; curTree = eMid.tree
    assertMatchesVendor(refParser, curTree, curText, `adversarial edit while open ${name}`)
    assert.ok(stats.chars <= curText.length, `while open ${name}: chars ${stats.chars} exceeded doc length`)
    assert.ok(stats.calls <= 3, `while open ${name}: expected <= 3 calls, got ${stats.calls}`)

    // Close construct
    stats.reset()
    const pClose = curText.indexOf(closeTarget)
    const eClose = applyEdit(parser, curTree, curText, { from: pClose, to: pClose, insert: closeStr })
    curText = eClose.text; curTree = eClose.tree
    assertMatchesVendor(refParser, curTree, curText, `adversarial close ${name}`)
    assert.ok(stats.chars <= curText.length * 1.5, `close ${name}: chars ${stats.chars} exceeded linear bound`)

    // Next ordinary edit near section 30 must be back to O(1) incremental reuse!
    stats.reset()
    const pRec = curText.indexOf('Section 30 ')
    const eRec = applyEdit(parser, curTree, curText, { from: pRec + 8, to: pRec + 8, insert: 'ok ' })
    curText = eRec.text; curTree = eRec.tree
    assertMatchesVendor(refParser, curTree, curText, `adversarial recovered ${name}`)
    assert.equal(stats.calls, 1, `recovered ${name}: expected 1 call, got ${stats.calls}`)
    assert.ok(stats.chars < 5000, `recovered ${name}: expected small re-parse, got ${stats.chars}`)
  }

  // Math-parity flip turning `$ [0, k) $` into unmatched markup `[` must keep trailing `]` as Text matching vendor
  {
    const { parser, stats } = makeTrackedParser()
    let curText = doc0 + '\n]\n'
    let curTree = parseDoc(parser, curText)
    const pOpen = curText.indexOf('= Section 10 ')
    ;({ text: curText, tree: curTree } = applyEdit(parser, curTree, curText, { from: pOpen, to: pOpen, insert: '\n$ a + ' }))
    const pClose = curText.indexOf('= Section 22 ')
    stats.reset()
    ;({ text: curText, tree: curTree } = applyEdit(parser, curTree, curText, { from: pClose, to: pClose, insert: ' $\n' }))
    assertMatchesVendor(refParser, curTree, curText, 'math-parity flipped bracket semantics')
    assert.ok(stats.chars <= curText.length * 1.5)
  }

  // Stray local syntax error ('*/') near start must NOT trigger quadratic re-parsing
  {
    const { parser, stats } = makeTrackedParser()
    const curTree = parseDoc(parser, doc0)
    stats.reset()
    const pErr = doc0.indexOf('Section 2 ')
    const eErr = applyEdit(parser, curTree, doc0, { from: pErr, to: pErr, insert: '*/ ' })
    assertMatchesVendor(refParser, eErr.tree, eErr.text, 'adversarial stray */')
    assert.ok(stats.chars <= eErr.text.length * 1.5, `stray */ chars=${stats.chars} vs len=${eErr.text.length}`)
  }
})

test('CodeMirror EditorState integration matches vendor AST with bounded work on prose and nested docs', () => {
  const refSup = CMV.typst_lezer()
  const refParser = refSup.language.parser

  // Nested 51k doc in EditorState
  {
    const { sup, stats } = makeTrackedParser()
    const doc = makeNestedThesis(40)
    let state = CMV.EditorState.create({ doc, extensions: [sup.language] })
    const t0 = CMV.syntaxTree(state)
    const exp0 = t0.length === doc.length ? refParser.parse(doc) : parseDoc(refParser, doc, [], t0.length)
    assert.deepEqual(flat(t0), flat(exp0), 'EditorState nested cold AST matches')
    assert.equal(stats.calls, 1, `EditorState nested cold calls=${stats.calls}`)

    stats.reset()
    state = state.update({ changes: { from: 25000, to: 25000, insert: 'abc' } }).state
    const t1 = CMV.syntaxTree(state)
    const s1 = state.doc.toString()
    const exp1 = t1.length === s1.length ? refParser.parse(s1) : parseDoc(refParser, s1, [], t1.length)
    assert.deepEqual(flat(t1), flat(exp1), 'EditorState nested incremental AST matches')
    assert.equal(stats.calls, 1, `EditorState nested incremental calls=${stats.calls}`)
  }

  // 100-page prose doc in EditorState: partial viewport parse -> full tree -> incremental O(1) edit
  {
    const { sup, stats } = makeTrackedParser()
    const doc = makeProsePages(100)
    let state = CMV.EditorState.create({ doc, extensions: [sup.language] })
    const t0 = CMV.syntaxTree(state)
    assert.ok(stats.chars <= t0.length * 1.1)

    // First update triggers CM6's full parse (from partial viewport tree to full doc)
    state = state.update({ changes: { from: 1500, to: 1500, insert: 'xyz' } }).state
    const t1 = CMV.syntaxTree(state)
    assert.equal(t1.length, state.doc.length)
    assertMatchesVendor(refParser, t1, state.doc.toString(), 'EditorState 100-page full AST')

    // Subsequent ordinary edit in the middle of the 100-page doc must reuse nearly entire tree
    stats.reset()
    const mid = state.doc.toString().indexOf('Section 50 ')
    state = state.update({ changes: { from: mid + 8, to: mid + 8, insert: 'fast ' } }).state
    const t2 = CMV.syntaxTree(state)
    assertMatchesVendor(refParser, t2, state.doc.toString(), 'EditorState 100-page incremental edit')
    assert.equal(stats.calls, 1, `EditorState 100-page incremental calls=${stats.calls}`)
    assert.ok(stats.chars < 5000, `EditorState 100-page edit parsed ${stats.chars} chars`)
  }
})

test('seeded fuzz test: 60 mixed Typst documents and 300 random edits match vendor AST with linear work bounds', () => {
  const refParser = CMV.typst_lezer().language.parser
  let seed = 0x51a7c0de
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000 }
  const pick = arr => arr[Math.floor(rand() * arr.length)]

  const blocks = [
    '= Heading <sec:h>\nSome *bold* and _emph_ prose with @sec:h and $ x^2 + y^2 $.\n',
    'Regular text with "smart quotes" and https://example.com/p#a plus \\$ escape.\n',
    '- list item one\n  indented line\n- list item two\n',
    '+ enum item\n\n  indented continuation\n',
    '/ term: definition\n\n  more details\n',
    '#let box1 = [\n  Nested *content* with $ [0, 1) $.\n\n  Second nested paragraph.\n]\n',
    '#let arr = (\n  1,\n\n  2,\n)\n',
    '#let s = "multiline\n\nstring"\n',
    '/* comment /* nested */\n\nstill comment */\n',
    '```typ\n#let raw = [\n\n]\n```\n',
    '$ #let a = "x$y"; a + b\n\n+ c $\n',
    '#foo(1) "quote after call\n\nstill markup"\n',
    '#[#let k = 1]\n\n',
    'foo [ open\n\nbar ] close\n',
    '*unclosed strong\n\nnext\n',
    '#!not-shebang\n',
    '// line comment\n  maybe indented\n',
    '  leading space line\n',
  ]
  const muts = [
    'abc', '\n\n', '/* ', ' */ ', '[ ', ' ] ', '$ ', '```', '"', '#let z = [\n', '  ', '#!', '*/', '\\[',
  ]

  for (let d = 0; d < 60; d++) {
    const { parser, stats } = makeTrackedParser()
    let text = ''
    while (text.length < 3200) text += pick(blocks) + (rand() < 0.7 ? '\n\n' : '\n')
    let tree = parseDoc(parser, text)
    assertMatchesVendor(refParser, tree, text, `fuzz doc #${d} cold`)
    assert.ok(stats.chars <= text.length * 2, `fuzz doc #${d} cold chars=${stats.chars}/${text.length}`)

    for (let e = 0; e < 5; e++) {
      stats.reset()
      const from = Math.floor(rand() * (text.length + 1))
      const delLen = rand() < 0.35 ? Math.min(text.length - from, Math.floor(rand() * 25)) : 0
      const insert = rand() < 0.8 ? pick(muts) : ''
      const next = applyEdit(parser, tree, text, { from, to: from + delLen, insert })
      text = next.text; tree = next.tree
      assertMatchesVendor(refParser, tree, text, `fuzz doc #${d} edit #${e}`)
      assert.ok(stats.chars <= text.length * 2 + 2000, `fuzz doc #${d} edit #${e} chars=${stats.chars}/${text.length}`)
    }
  }
})
