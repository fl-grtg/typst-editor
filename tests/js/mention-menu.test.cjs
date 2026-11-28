const assert = require('node:assert/strict')
const { test } = require('node:test')
const { readFileSync } = require('node:fs')
const vm = require('node:vm')
const source = readFileSync('web/js/86-insert-tools.js', 'utf8')

class Element {
  constructor(tag) {
    this.tagName = tag
    this.children = []
    this.style = {}
    this.className = ''
    this.parentNode = null
    this.offsetWidth = 160
    this.offsetHeight = 160
  }
  appendChild(child) { this.children.push(child); child.parentNode = this; return child }
  remove() {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(n => n !== this)
    this.parentNode = null
  }
}
function context(rect) {
  const doc = {
    listeners: new Set(),
    addEventListener(type, fn, capture) { this.listeners.add(type + (capture ? ':capture' : '')) },
    removeEventListener(type, fn, capture) { this.listeners.delete(type + (capture ? ':capture' : '')) },
    createElement: tag => new Element(tag),
  }
  doc.body = new Element('body')
  const win = {
    listeners: new Set(),
    addEventListener(type) { this.listeners.add(type) },
    removeEventListener(type) { this.listeners.delete(type) },
  }
  const c = vm.createContext({
    document: doc, window: win, members: ['Alice', 'Bob'], user: 'me', innerWidth: 800, innerHeight: 600,
    el: (tag, cls, text) => { const n = new Element(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n },
    setTimeout: () => {},
  })
  vm.runInContext(source.slice(source.indexOf('function wireMentions'), source.indexOf('function richText')), c)
  const parent = new Element('div')
  const inp = {
    value: '@', selectionStart: 1, parentNode: parent, listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn },
    getBoundingClientRect: () => rect,
    focus() {},
  }
  c.wireMentions(inp)
  return { doc, win, inp, parent }
}

test('mention suggestions render on the page above the comment input', () => {
  const { doc, win, inp, parent } = context({ top: 500, bottom: 526, left: 100 })
  inp.listeners.input()
  const box = doc.body.children[0]
  assert.equal(box.className, 'mbox')
  assert.equal(parent.children.length, 0) // inside the card, its scroll area would clip the menu
  assert.equal(box.style.top, '334px')
  assert.equal(box.style.left, '100px')
  assert.deepEqual(box.children.map(b => b.textContent), ['@Alice', '@Bob'])
  assert.ok(doc.listeners.has('scroll:capture'))
  assert.ok(win.listeners.has('resize'))
})

test('mention suggestions flip below an input without room above', () => {
  const { doc, inp } = context({ top: 100, bottom: 126, left: 100 })
  inp.listeners.input()
  assert.equal(doc.body.children[0].style.top, '132px')
})

test('mention suggestions and their listeners go away with the mention', () => {
  const { doc, win, inp } = context({ top: 500, bottom: 526, left: 100 })
  inp.listeners.input()
  inp.value = 'no mention'
  inp.selectionStart = 10
  inp.listeners.input()
  assert.equal(doc.body.children.length, 0)
  assert.equal(doc.listeners.size, 0)
  assert.equal(win.listeners.size, 0)
})
