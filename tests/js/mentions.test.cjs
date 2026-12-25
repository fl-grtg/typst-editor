const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const commentsSrc = fs.readFileSync('web/js/70-comments-popovers.js', 'utf8')
const insertSrc = fs.readFileSync('web/js/86-insert-tools.js', 'utf8')

function fakeDom() {
  const mkNode = (nodeType, tagName = '', cls = '') => {
    const classes = new Set((cls || '').split(/\s+/).filter(Boolean))
    const listeners = new Map()
    const node = {
      nodeType,
      tagName: tagName.toUpperCase(),
      className: cls,
      childNodes: [],
      get children() { return this.childNodes.filter(n => n.nodeType === 1) },
      parentNode: null,
      dataset: {},
      style: { props: {}, setProperty(k, v) { this.props[k] = v } },
      title: '',
      innerHTML: '',
      contentEditable: '',
      classList: {
        add: x => classes.add(x),
        toggle: (x, on) => (on ? classes.add(x) : classes.delete(x)),
        has: x => classes.has(x),
      },
      get isConnected() { return !!this.parentNode || this.tagName === 'ROOT' },
      get previousSibling() {
        if (!this.parentNode) return null
        const i = this.parentNode.childNodes.indexOf(this)
        return i > 0 ? this.parentNode.childNodes[i - 1] : null
      },
      get textContent() {
        if (this.nodeType === 3) return this.nodeValue
        return this.childNodes.map(n => n.textContent).join('')
      },
      set textContent(v) {
        this.childNodes = []
        if (v !== '' && v != null) this.appendChild(mkText(String(v)))
      },
      appendChild(child) {
        if (child.parentNode) child.remove()
        child.parentNode = this
        this.childNodes.push(child)
        return child
      },
      append(...items) { items.forEach(x => this.appendChild(x)) },
      insertBefore(child, ref) {
        if (child.parentNode) child.remove()
        child.parentNode = this
        const i = this.childNodes.indexOf(ref)
        if (i < 0) this.childNodes.push(child)
        else this.childNodes.splice(i, 0, child)
        return child
      },
      replaceChildren(...items) {
        this.childNodes.forEach(n => { n.parentNode = null })
        this.childNodes = []
        items.forEach(x => this.appendChild(x))
      },
      remove() {
        if (!this.parentNode) return
        const list = this.parentNode.childNodes
        const i = list.indexOf(this)
        if (i >= 0) list.splice(i, 1)
        this.parentNode = null
      },
      contains(target) {
        let cur = target
        while (cur) { if (cur === this) return true; cur = cur.parentNode }
        return false
      },
      setAttribute() {},
      addEventListener(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(fn) },
      dispatchEvent(ev) { for (const fn of listeners.get(ev.type) || []) fn(ev) },
      focus() {},
      getBoundingClientRect: () => ({ left: 20, top: 20, bottom: 46 }),
      offsetWidth: 180,
      offsetHeight: 80,
    }
    return node
  }
  const mkText = v => Object.assign(mkNode(3), { nodeValue: String(v) })
  let selRange = null, selCollapsed = true
  const selection = {
    get rangeCount() { return selRange ? 1 : 0 },
    get isCollapsed() { return selCollapsed },
    getRangeAt: () => selRange,
    removeAllRanges() { selRange = null },
    addRange(r) { selRange = r; selCollapsed = true },
  }
  const document = {
    createElement: tag => mkNode(1, tag),
    createTextNode: mkText,
    createRange: () => ({
      startContainer: null, startOffset: 0,
      setStart(n, o) { this.startContainer = n; this.startOffset = o },
      collapse() {},
    }),
  }
  const el = (tag, cls, text) => {
    const d = mkNode(1, tag, cls || '')
    if (text !== undefined) d.textContent = text
    return d
  }
  return {
    el, mkNode, mkText, document, selection,
    setCaret(node, offset) { selRange = { startContainer: node, startOffset: offset }; selCollapsed = true },
    setRange(r) { selRange = r; selCollapsed = false },
    getCaret: () => selRange,
  }
}

function makeMentionCtx() {
  const dom = fakeDom()
  const c = vm.createContext({
    el: dom.el, document: dom.document, window: { getSelection: () => dom.selection },
    innerWidth: 1000, innerHeight: 800, user: 'alice',
    layRect: el => el.getBoundingClientRect(), layVV: () => ({ w: 1000, h: 800, x: 0, y: 0 }),
    colOf: name => 'col:' + name,
    t: (k, p) => (k === 'settings.agentBy' ? `${p.name} · Agent of ${p.owner}` : k),
    Event: class { constructor(type) { this.type = type } },
    queueMicrotask,
    setTimeout,
  })
  vm.runInContext(commentsSrc.slice(commentsSrc.indexOf('function bindPick('), commentsSrc.indexOf('function kb(')), c)
  vm.runInContext(commentsSrc.slice(commentsSrc.indexOf('function agentLabel'), commentsSrc.indexOf('function commentProposal')), c)
  vm.runInContext(insertSrc.slice(insertSrc.indexOf('// --- @-mentions:')), c)
  const setData = (m, a) => { c._m = m; c._a = a; vm.runInContext('members = _m; mentionAgents = _a', c) }
  return { c, dom, setData }
}

test('matchTypedMention converts full syntax, unique agents, closing punctuation, and protects prefixes and humans', () => {
  const { c, setData } = makeMentionCtx()
  setData(['alice', 'bob'], [
    { name: 'claude', owner: 'alice' },
    { name: 'claude.ai', owner: 'bob' },
    { name: 'alice', owner: 'bob' },
    { name: 'Math', owner: 'alice' },
    { name: 'Math helper', owner: 'alice' },
    { name: 'Dup', owner: 'alice' },
    { name: 'Dup', owner: 'bob' },
  ])
  assert.deepEqual(JSON.parse(JSON.stringify(c.matchTypedMention('@[Math helper](alice) '))), { kind: 'agent', name: 'Math helper', owner: 'alice', length: 22, delim: ' ' })
  assert.deepEqual(JSON.parse(JSON.stringify(c.matchTypedMention('@[claude](alice),'))), { kind: 'agent', name: 'claude', owner: 'alice', length: 17, delim: ',' })
  assert.equal(c.matchTypedMention('@[claude](bob) '), null)
  assert.deepEqual(JSON.parse(JSON.stringify(c.matchTypedMention('hi @claude '))), { kind: 'agent', name: 'claude', owner: 'alice', length: 8, delim: ' ' })
  assert.deepEqual(JSON.parse(JSON.stringify(c.matchTypedMention('(@claude)'))), { kind: 'agent', name: 'claude', owner: 'alice', length: 8, delim: ')' })
  assert.equal(c.matchTypedMention('@claude.'), null) // always deferred at "." until next char or submit
  assert.deepEqual(JSON.parse(JSON.stringify(c.matchTypedMention('@claude.', true))), { kind: 'agent', name: 'claude', owner: 'alice', length: 8, delim: '.' })
  assert.deepEqual(JSON.parse(JSON.stringify(c.matchTypedMention('@claude.ai '))), { kind: 'agent', name: 'claude.ai', owner: 'bob', length: 11, delim: ' ' })
  assert.deepEqual(JSON.parse(JSON.stringify(c.matchTypedMention('@claude. '))), { kind: 'agent', name: 'claude', owner: 'alice', length: 9, delim: '. ' }) // commits shorter agent once longer name ruled out
  assert.equal(c.matchTypedMention('@claude.com '), null) // domain-like continuation never splits into agent
  setData(['alice', 'bob'], [{ name: 'solo', owner: 'alice' }]) // even with no dotted agent registered, @solo. defers so @solo.com is never rewritten
  assert.equal(c.matchTypedMention('@solo.'), null)
  assert.equal(c.matchTypedMention('@solo.com '), null)
  assert.deepEqual(JSON.parse(JSON.stringify(c.matchTypedMention('@solo. '))), { kind: 'agent', name: 'solo', owner: 'alice', length: 7, delim: '. ' })
  setData(['alice', 'bob'], [
    { name: 'claude', owner: 'alice' },
    { name: 'claude.ai', owner: 'bob' },
    { name: 'alice', owner: 'bob' },
    { name: 'Math', owner: 'alice' },
    { name: 'Math helper', owner: 'alice' },
    { name: 'Dup', owner: 'alice' },
    { name: 'Dup', owner: 'bob' },
  ])
  assert.equal(c.matchTypedMention('email me@claude '), null) // email address is not a mention
  assert.equal(c.matchTypedMention('@Math '), null) // deferred on space because "Math helper" can still match
  assert.deepEqual(JSON.parse(JSON.stringify(c.matchTypedMention('@Math check', true))), { kind: 'agent', name: 'Math', owner: 'alice', length: 11, delim: ' check' })
  assert.deepEqual(JSON.parse(JSON.stringify(c.matchTypedMention('@Math check '))), { kind: 'agent', name: 'Math', owner: 'alice', length: 12, delim: ' check ' })
  assert.deepEqual(JSON.parse(JSON.stringify(c.matchTypedMention('@Math)'))), { kind: 'agent', name: 'Math', owner: 'alice', length: 6, delim: ')' })
  assert.deepEqual(JSON.parse(JSON.stringify(c.matchTypedMention('please @Math helper '))), { kind: 'agent', name: 'Math helper', owner: 'alice', length: 13, delim: ' ' })
  assert.equal(c.matchTypedMention('@Dup '), null) // ambiguous short name stays untouched without owner
  assert.deepEqual(JSON.parse(JSON.stringify(c.matchTypedMention('hey @alice '))), { kind: 'user', name: 'alice', length: 7, delim: ' ' }) // human wins over same-named agent
  assert.deepEqual(JSON.parse(JSON.stringify(c.matchTypedMention('hey @bob '))), { kind: 'user', name: 'bob', length: 5, delim: ' ' })
  assert.equal(c.matchTypedMention('@nobody '), null)
})

test('richText renders canonical agent chips and human chips without rewriting emails or bare text', () => {
  const { c, setData } = makeMentionCtx()
  setData(['alice', 'bob'], [{ name: 'claude', owner: 'alice' }, { name: 'alice', owner: 'bob' }, { name: 'Math helper', owner: 'bob' }])
  const p = c.richText('Ask @[Math helper](bob), @alice, Thanks @bob. Not @bob.com, @claude or me@claude.com')
  const chips = p.children.filter(n => n.classList.has('mentionChip'))
  assert.equal(chips.length, 3)
  assert.ok(chips[0].classList.has('is-agent') && chips[0].textContent === 'Math helper' && chips[0].children[0].innerHTML.includes('<svg'))
  assert.equal(chips[0].title, 'Math helper · Agent of bob')
  assert.ok(chips[1].classList.has('is-user') && chips[1].textContent === '@alice') // human not hijacked by same-named agent
  assert.ok(chips[2].classList.has('is-user') && chips[2].textContent === '@bob' && chips[2].style.props['--mention-col'] === 'col:bob') // sentence-ending period allowed, @bob.com excluded
  assert.equal(c.serializeMentions(p), 'Ask @[Math helper](bob), @alice, Thanks @bob. Not @bob.com, @claude or me@claude.com')
  assert.equal(c.plainMentionText('Check @[Math helper](bob) now'), 'Check @Math helper now')
})

test('wireMentions handles chips, copy/cut canonical syntax, max length, and stale autocomplete dismissal', () => {
  const { c, dom, setData } = makeMentionCtx()
  setData(['alice', 'bob'], [
    { name: 'claude', owner: 'alice' },
    { name: 'Math helper', owner: 'alice' },
    { name: 'Math helper', owner: 'bob' },
  ])
  const wrap = dom.mkNode(1, 'ROOT')
  const inp = c.commentField({ id: 'popNew', placeholder: 'Write', ariaLabel: 'New', maxLength: 25 })
  wrap.appendChild(inp)

  // Typing @claude + Space replaces raw syntax with a clean agent chip + trailing space
  const t1 = dom.mkText('hi @claude ')
  inp.appendChild(t1)
  dom.setCaret(t1, t1.nodeValue.length)
  inp.dispatchEvent({ type: 'input' })
  assert.equal(inp.children.length, 1)
  assert.ok(inp.children[0].classList.has('is-agent'))
  assert.equal(inp.children[0].textContent, 'claude')
  assert.equal(inp.value, 'hi @[claude](alice) ')

  // Copy serializes selected agent chips back to canonical @[name](owner) syntax
  let copied = ''
  dom.setRange({ commonAncestorContainer: inp, cloneContents: () => inp })
  inp.dispatchEvent({ type: 'copy', preventDefault() {}, clipboardData: { setData(t, v) { if (t === 'text/plain') copied = v } } })
  assert.equal(copied, 'hi @[claude](alice) ')

  // Serialized max length is enforced and shown inline
  inp.value = 'hi @[claude](alice) extra text'
  assert.equal(c.commentTooLong(inp), true)
  assert.ok(inp.classList.has('overLimit'))
  assert.equal(inp._limitNote.hidden, false)
  assert.equal(inp._limitNote.textContent, `${inp.value.length} / 25`)
  inp.value = 'short'
  assert.equal(c.commentTooLong(inp), false)
  assert.equal(inp._limitNote.hidden, true)

  // Autocomplete shows both same-named agents with owner metadata and picks the second on ArrowDown+Enter
  inp.value = ''
  const t2 = dom.mkText('@Math')
  inp.appendChild(t2)
  dom.setCaret(t2, t2.nodeValue.length)
  inp.dispatchEvent({ type: 'input' })
  const mbox = wrap.children.find(n => n.className === 'mbox')
  assert.ok(mbox)
  assert.equal(mbox.children.length, 2)
  assert.equal(mbox.children[1].children[2].textContent, 'bob')
  inp.dispatchEvent({ type: 'keydown', key: 'ArrowDown', preventDefault() {}, stopImmediatePropagation() {}, stopPropagation() {} })
  inp.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {}, stopImmediatePropagation() {}, stopPropagation() {} })
  assert.equal(wrap.children.find(n => n.className === 'mbox'), undefined)
  assert.equal(inp.children[0].textContent, 'Math helper')
  assert.equal(inp.value, '@[Math helper](bob) ')

  // Typing @[ opens agent autocomplete (excluding humans) and replaces @[ prefix cleanly
  inp.value = ''
  const t3 = dom.mkText('@[cl')
  inp.appendChild(t3)
  dom.setCaret(t3, t3.nodeValue.length)
  inp.dispatchEvent({ type: 'input' })
  const mbox2 = wrap.children.find(n => n.className === 'mbox')
  assert.ok(mbox2 && mbox2.children.length === 1)
  inp.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {}, stopImmediatePropagation() {}, stopPropagation() {} })
  assert.equal(inp.value, '@[claude](alice) ')

  // Moving caret away from activeSpan (including Home at offset 0 on leading @cl) invalidates autocomplete before Enter
  inp.value = ''
  const t4 = dom.mkText('@cl')
  inp.appendChild(t4)
  dom.setCaret(t4, t4.nodeValue.length)
  inp.dispatchEvent({ type: 'input' })
  assert.ok(wrap.children.find(n => n.className === 'mbox'))
  dom.setCaret(t4, 0) // Home before '@' at offset 0
  let prevented = false
  inp.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() { prevented = true }, stopImmediatePropagation() {}, stopPropagation() {} })
  assert.equal(prevented, false)
  assert.equal(wrap.children.find(n => n.className === 'mbox'), undefined)
  assert.equal(inp.value, '@cl')

  // Pressing Enter on "Thanks @claude." with "claude.ai" open in menu resolves shorter exact "@claude." instead of picking "claude.ai"
  setData(['alice', 'bob'], [{ name: 'claude', owner: 'alice' }, { name: 'claude.ai', owner: 'bob' }])
  inp.value = ''
  const t5 = dom.mkText('Thanks @claude.')
  inp.appendChild(t5)
  dom.setCaret(t5, t5.nodeValue.length)
  inp.dispatchEvent({ type: 'input' })
  assert.ok(wrap.children.find(n => n.className === 'mbox'))
  let prev2 = false
  inp.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() { prev2 = true }, stopImmediatePropagation() {}, stopPropagation() {} })
  assert.equal(prev2, false)
  assert.equal(wrap.children.find(n => n.className === 'mbox'), undefined)
  assert.equal(inp.value, 'Thanks @[claude](alice).')

  // Submitting "@Math check" without a trailing delimiter still resolves deferred "@Math"
  setData(['alice', 'bob'], [{ name: 'Math', owner: 'alice' }, { name: 'Math helper', owner: 'alice' }, { name: 'Solo', owner: 'alice' }])
  inp.value = ''
  const t6 = dom.mkText('@Math check')
  inp.appendChild(t6)
  dom.setCaret(t6, t6.nodeValue.length)
  inp.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {}, stopImmediatePropagation() {}, stopPropagation() {} })
  assert.equal(inp.value, '@[Math](alice) check')

  // Moving caret right after "." in "See @Solo.com" and pressing Enter does not split the domain; caret before trailing "@Solo." still resolves it
  inp.value = ''
  const t7 = dom.mkText('See @Solo.com')
  inp.appendChild(t7)
  dom.setCaret(t7, 'See @Solo.'.length)
  inp.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {}, stopImmediatePropagation() {}, stopPropagation() {} })
  assert.equal(inp.value, 'See @Solo.com')
  inp.value = ''
  const t8 = dom.mkText('See @Solo.')
  inp.appendChild(t8)
  dom.setCaret(t8, 0)
  inp.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {}, stopImmediatePropagation() {}, stopPropagation() {} })
  assert.equal(inp.value, 'See @[Solo](alice).')

  // With an earlier deferred "@Math check " before a chip, pressing Enter while autocomplete is open for "@So" selects Solo without sending
  inp.value = '@Math check @[Solo](alice) '
  const t9 = dom.mkText('@So')
  inp.appendChild(t9)
  dom.setCaret(t9, t9.nodeValue.length)
  inp.dispatchEvent({ type: 'input' })
  assert.ok(wrap.children.find(n => n.className === 'mbox'))
  let prev3 = false
  inp.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() { prev3 = true }, stopImmediatePropagation() {}, stopPropagation() {} })
  assert.equal(prev3, true) // autocomplete consumed Enter; comment was NOT sent
  assert.equal(inp.value, '@Math check @[Solo](alice) @[Solo](alice) ')

  // Mid-node caret: "@So check @Math " with caret after "@So" lets Enter pick Solo without converting the later "@Math " or sending
  inp.value = ''
  const t10 = dom.mkText('@So check @Math ')
  inp.appendChild(t10)
  dom.setCaret(t10, 3)
  inp.dispatchEvent({ type: 'input' })
  assert.ok(wrap.children.find(n => n.className === 'mbox'))
  let prev4 = false
  inp.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() { prev4 = true }, stopImmediatePropagation() {}, stopPropagation() {} })
  assert.equal(prev4, true)
  assert.equal(inp.value, '@[Solo](alice) check @Math ')

  // Mid-node caret in "@Math |helper, please": Enter selects "Math helper", consumes "helper", avoids space before comma, and does not submit
  inp.value = ''
  const t11 = dom.mkText('@Math helper, please')
  inp.appendChild(t11)
  dom.setCaret(t11, '@Math '.length)
  inp.dispatchEvent({ type: 'input' })
  assert.ok(wrap.children.find(n => n.className === 'mbox'))
  let prev5 = false
  inp.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() { prev5 = true }, stopImmediatePropagation() {}, stopPropagation() {} })
  assert.equal(prev5, true)
  assert.equal(inp.value, '@[Math helper](alice), please')
})
