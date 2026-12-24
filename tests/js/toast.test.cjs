const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

// Only the toast helper and its module state: no imports, no DOM.
const src = fs.readFileSync('web/js/00-imports.js', 'utf8')
const toastSrc = src.slice(src.indexOf('const TOAST_DUP_MS'), src.indexOf('\nconst sleep'))
const shellSrc = fs.readFileSync('web/index.shell.html', 'utf8').match(/<script>\s*(var shellI18n = null[\s\S]*?)<\/script>/)[1]

function makeNode(tag, doc) {
  const node = {
    tagName: tag.toUpperCase(), _className: '', _attrs: {}, _events: {}, _children: [],
    style: {}, textContent: '', innerHTML: '', hidden: false, parentNode: null, type: '', title: '',
    scrollHeight: 0, clientHeight: 0, scrollTop: 0,
    get children() { return this._children },
    get firstElementChild() { return this._children[0] || null },
    get nextElementSibling() {
      const parent = this.parentNode
      if (!parent) return null
      const index = parent._children.indexOf(this)
      return index >= 0 ? parent._children[index + 1] || null : null
    },
    get isConnected() { let n = this; while (n) { if (doc && n === doc.body) return true; n = n.parentNode } return false },
    focus(...args) { if (doc && Object.prototype.hasOwnProperty.call(doc, 'activeElement')) { doc.activeElement = this; this.focusOptions = args[0] } },
    querySelector(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : null
      const walk = node => {
        for (const child of node._children) {
          if (cls ? child.classList.contains(cls) : child.tagName.toLowerCase() === sel.toLowerCase()) return child
          const nested = walk(child)
          if (nested) return nested
        }
        return null
      }
      return walk(this)
    },
    set className(v) { this._className = String(v) },
    get className() { return this._className },
    setAttribute(k, v) { this._attrs[k] = String(v) },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null },
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this._children.push(c); return c },
    removeChild(c) { const i = this._children.indexOf(c); if (i >= 0) { this._children.splice(i, 1); c.parentNode = null } return c },
    replaceChildren(...cs) { for (const c of this._children) c.parentNode = null; this._children.length = 0; for (const c of cs) this.appendChild(c) },
    remove() { if (this.parentNode) this.parentNode.removeChild(this) },
    addEventListener(type, fn) { (this._events[type] ||= []).push(fn) },
    dispatch(type, event = {}) { for (const fn of this._events[type] || []) fn(event) },
    contains(c) { return c === this || this._children.some(x => x === c || x.contains(c)) },
  }
  node.classList = {
    _set: () => new Set(node._className.split(/\s+/).filter(Boolean)),
    add: (...names) => { const set = node.classList._set(); names.forEach(n => set.add(n)); node._className = [...set].join(' ') },
    remove: (...names) => { const set = node.classList._set(); names.forEach(n => set.delete(n)); node._className = [...set].join(' ') },
    contains: name => node.classList._set().has(name),
    toggle: (name, force) => {
      const on = force === undefined ? !node.classList.contains(name) : !!force
      node.classList[on ? 'add' : 'remove'](name)
      return on
    },
  }
  return node
}

function toastRealm(opts = {}) {
  const doc = { activeElement: null, createElement: tag => makeNode(tag, doc), body: null }
  const body = doc.body = makeNode('body', doc)
  doc.activeElement = body
  const timers = new Map()
  const observed = new Set()
  function FakeResizeObserver() {}
  FakeResizeObserver.prototype.observe = target => { observed.add(target) }
  FakeResizeObserver.prototype.unobserve = target => { observed.delete(target) }
  let now = 0, seq = 0
  const c = vm.createContext({
    ...(opts.intl === false ? { Intl: undefined } : {}),
    window: {},
    $: id => body.children.find(n => n.id === id) || null,
    document: doc,
    t: key => key,
    ResizeObserver: FakeResizeObserver,
    Date: { now: () => now },
    setTimeout: (fn, ms) => { timers.set(++seq, { fn, at: now + (ms || 0) }); return seq },
    clearTimeout: id => { timers.delete(id) },
  })
  vm.runInContext(toastSrc, c)
  // advance(ms) runs every timer that comes due, including timers they schedule on the way.
  const advance = ms => {
    const target = now + ms
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)
      if (!due.length) break
      const [id, t] = due[0]
      timers.delete(id)
      now = Math.max(now, t.at)
      t.fn()
    }
    now = target
  }
  const box = () => body.children.find(n => n.id === 'toast') || null
  const toasts = () => box() ? [...box().children] : []
  return { c, box, toasts, advance, doc, body, observed }
}

function shellRealm() {
  const doc = {
    activeElement: null, body: null,
    createElement: tag => makeNode(tag, doc),
    addEventListener() {},
    querySelector() { return null },
  }
  const body = doc.body = makeNode('body', doc)
  doc.activeElement = body
  const app = doc.createElement('div'); app.id = 'app'; app.classList.add('on'); body.appendChild(app)
  const live = doc.createElement('div'); live.id = 'toastLiveAssertive'; body.appendChild(live)
  const walk = (node, visit) => {
    for (const child of node._children) {
      if (visit(child)) return child
      const hit = walk(child, visit)
      if (hit) return hit
    }
    return null
  }
  doc.getElementById = id => walk(body, node => node.id === id)
  let now = 0, seq = 0
  const timers = new Map()
  const observed = new Set()
  let onError = null, onObserve = null
  function FakeResizeObserver(cb) { onObserve = cb }
  FakeResizeObserver.prototype.observe = target => { observed.add(target) }
  FakeResizeObserver.prototype.unobserve = target => { observed.delete(target) }
  const win = {
    addEventListener(type, fn) { if (type === 'error') onError = fn },
  }
  const context = vm.createContext({
    window: win, document: doc, console: { error() {} },
    location: { search: '', reload() {} }, navigator: { language: 'en-US' },
    localStorage: { getItem: () => null }, URLSearchParams, ResizeObserver: FakeResizeObserver,
    Date: { now: () => now },
    setTimeout: (fn, ms) => { timers.set(++seq, { fn, at: now + (ms || 0) }); return seq },
    clearTimeout: id => { timers.delete(id) },
  })
  vm.runInContext(shellSrc, context)
  const advance = ms => {
    const target = now + ms
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)
      if (!due.length) break
      const [id, t] = due[0]
      timers.delete(id)
      now = Math.max(now, t.at)
      t.fn()
    }
    now = target
  }
  const box = () => doc.getElementById('toast')
  const toasts = () => box() ? [...box().children] : []
  return {
    doc, body, live, observed, box, toasts, advance,
    fire: message => onError({ message }),
    fireResizeObserver: () => onObserve(),
  }
}

test('legacy toast renders a status item and removes it after its timer', () => {
  const { c, box, toasts, body, advance } = toastRealm()
  c.toast('Saved')
  const host = box()
  assert.ok(host)
  assert.equal(host.hidden, false)
  assert.equal(toasts().length, 1)
  const item = toasts()[0]
  assert.equal(item.className, 'toast')
  assert.equal(item.getAttribute('role'), 'group')
  assert.equal(item.getAttribute('aria-live'), null)
  const live = body.children.find(n => n.id === 'toastLivePolite')
  assert.ok(live)
  assert.equal(live.getAttribute('role'), 'status')
  assert.equal(live.getAttribute('aria-live'), 'polite')
  assert.equal(item.children[0].className, 'toastBody')
  assert.equal(item.children[0].children[0].className, 'toastTitle')
  assert.equal(item.children[0].children[0].textContent, 'Saved')
  assert.equal(item.children.filter(n => n.tagName === 'BUTTON').length, 1)
  assert.equal(item.children.find(n => n.tagName === 'BUTTON').className, 'toastClose')
  advance(3499)
  assert.equal(live.textContent, 'Saved')
  assert.equal(toasts().length, 1)
  advance(1)
  assert.ok(item.classList.contains('leaving'))
  assert.equal(item.getAttribute('aria-hidden'), 'true')
  assert.equal(item.getAttribute('inert'), '')
  assert.equal(toasts().length, 1)
  advance(180)
  assert.equal(toasts().length, 0)
  assert.equal(host.hidden, true)
})

test('a new action toast keeps its own timer when the previous toast fades', () => {
  const { c, box, toasts, advance } = toastRealm()
  let acted = 0
  c.toast('Formatted', false, '', 1000)
  advance(1000) // the old toast starts fading; its hide timer is now pending
  c.toast('Shortcut cleared', () => { acted++ }, 'Undo', 5000)
  advance(180) // the old hide timer fires, the new toast stays put
  assert.equal(toasts().length, 1)
  const item = toasts()[0]
  assert.equal(item.children[0].children[0].textContent, 'Shortcut cleared')
  assert.equal(item.getAttribute('role'), 'group')
  const action = item.children.find(n => n.tagName === 'BUTTON')
  assert.equal(action.className, 'toastAction')
  assert.equal(action.textContent, 'Undo')
  assert.equal(action.getAttribute('aria-describedby'), item.children.find(n => n.className === 'toastBody').children[0].id)
  assert.equal(item.children.filter(n => n.className === 'toastClose').length, 1)
  action.onclick()
  assert.equal(acted, 1)
  assert.equal(toasts().length, 0)
  assert.equal(box().hidden, true)
  advance(5000)
  assert.equal(toasts().length, 0)
})

test('multiple toasts stack and hide independently', () => {
  const { c, box, toasts, advance } = toastRealm()
  c.toast('First', null, null, 1000)
  advance(100)
  c.toast('Second', null, null, 1000)
  assert.equal(toasts().length, 2)
  assert.equal(toasts()[0].children[0].children[0].textContent, 'First')
  assert.equal(toasts()[1].children[0].children[0].textContent, 'Second')
  advance(900) // now 1000: First fades, Second stays
  assert.ok(toasts()[0].classList.contains('leaving'))
  assert.equal(toasts()[1].classList.contains('leaving'), false)
  advance(100) // now 1100: Second fades too
  assert.ok(toasts()[0].classList.contains('leaving'))
  assert.ok(toasts()[1].classList.contains('leaving'))
  advance(80) // now 1180: First is gone
  assert.equal(toasts().length, 1)
  assert.equal(toasts()[0].children[0].children[0].textContent, 'Second')
  advance(100) // now 1280: Second is gone
  assert.equal(toasts().length, 0)
  assert.equal(box().hidden, true)
})

test('duplicate suppression matches text and normalized type', () => {
  const { c, toasts, advance } = toastRealm()
  c.toast('Saved')
  c.toast('Saved')
  assert.equal(toasts().length, 1)
  c.toast({ title: 'Save failed', type: 'success' })
  c.toast({ title: 'Save failed', type: 'success' })
  c.toast({ title: 'Save failed', kind: 'error' })
  assert.equal(toasts().length, 3)
  advance(2000)
  c.toast('Saved')
  assert.equal(toasts().length, 4)
})

test('structured actions always stack even with identical text', () => {
  const { c, toasts } = toastRealm()
  const actionTitles = () => toasts().map(item => {
    const action = item.children.find(n => n.className === 'toastAction')
    return action ? action.textContent : null
  })
  c.toast('Retry me', null, null, 1000)
  c.toast({ title: 'Retry me', action: { label: 'Retry', onClick: () => {} }, duration: 1000 })
  assert.deepEqual(actionTitles(), [null, 'Retry'])
  c.toast({ title: 'Retry me', action: { label: 'Retry', onClick: () => {} }, duration: 1000 })
  assert.deepEqual(actionTitles(), [null, 'Retry', 'Retry'])
})

test('structured toasts render title, description, type icon, action and close', () => {
  const { c, box, toasts } = toastRealm()
  let clicked = 0
  c.toast({
    title: 'Sync complete',
    description: 'All files are up to date',
    type: 'success',
    action: { label: 'View', onClick: () => { clicked++ } },
  })
  assert.equal(toasts().length, 1)
  const item = toasts()[0]
  assert.equal(item.className, 'toast success')
  assert.equal(item.getAttribute('role'), 'group')
  assert.equal(item.getAttribute('aria-live'), null)
  const icon = item.children.find(n => n.className === 'toastIco')
  assert.ok(icon)
  assert.match(icon.innerHTML, /<svg/)
  const body = item.children.find(n => n.className === 'toastBody')
  assert.equal(item.getAttribute('aria-labelledby'), body.children[0].id)
  assert.equal(body.children.length, 2)
  assert.equal(body.children[0].className, 'toastTitle')
  assert.equal(body.children[0].textContent, 'Sync complete')
  assert.equal(body.children[1].className, 'toastDesc')
  assert.equal(body.children[1].textContent, 'All files are up to date')
  const action = item.children.find(n => n.className === 'toastAction')
  assert.equal(action.textContent, 'View')
  assert.equal(action.getAttribute('aria-describedby'), body.children[0].id + ' ' + body.children[1].id)
  const close = item.children.find(n => n.className === 'toastClose')
  assert.equal(close.getAttribute('aria-label'), 'common.close: Sync complete All files are up to date')
  action.onclick()
  assert.equal(clicked, 1)
  assert.equal(toasts().length, 0)
  assert.equal(box().hidden, true)
})

test('duration 0 keeps a toast until it is closed', () => {
  const { c, toasts, advance } = toastRealm()
  c.toast({ title: 'Persistent', description: 'Needs attention', kind: 'error', duration: 0 })
  assert.equal(toasts().length, 1)
  const item = toasts()[0]
  assert.equal(item.className, 'toast error')
  assert.equal(item.getAttribute('role'), 'group')
  advance(60_000)
  assert.equal(toasts().length, 1)
  assert.equal(item.classList.contains('leaving'), false)
  const close = item.children.find(n => n.className === 'toastClose')
  close.onclick()
  assert.equal(toasts().length, 0)
})

test('the toast stack caps at four and drops the oldest', () => {
  const { c, toasts } = toastRealm()
  for (let i = 1; i <= 5; i++) c.toast('Message ' + i, null, null, 5000)
  assert.equal(toasts().length, 4)
  assert.deepEqual(toasts().map(n => n.children[0].children[0].textContent), ['Message 2', 'Message 3', 'Message 4', 'Message 5'])
})

test('protected over-cap toasts are trimmed on the next insertion', () => {
  const { c, toasts } = toastRealm()
  for (let i = 1; i <= 4; i++) c.toast('Protected ' + i, null, null, 5000)
  for (const item of toasts()) item.dispatch('focusin', { relatedTarget: null })
  c.toast('Overflow', null, null, 5000)
  assert.equal(toasts().length, 5)
  for (const item of toasts()) item.dispatch('focusout', { relatedTarget: null })
  assert.equal(toasts().length, 5)
  c.toast('Next', null, null, 5000)
  assert.equal(toasts().length, 4)
  assert.deepEqual(toasts().map(n => n.children[0].children[0].textContent), ['Protected 3', 'Protected 4', 'Overflow', 'Next'])
})

test('hover and focus pause independently and only resume when both end', () => {
  const { c, toasts, advance } = toastRealm()
  c.toast('Hover then focus', null, null, 1000)
  const item = toasts()[0]
  advance(400)
  item.dispatch('pointerenter', { pointerType: 'mouse' })
  item.dispatch('focusin', { relatedTarget: null })
  advance(2000)
  assert.equal(toasts().length, 1)
  item.dispatch('pointerleave', { pointerType: 'mouse' })
  advance(5000)
  assert.equal(toasts().length, 1) // focus still pauses
  item.dispatch('focusout', { relatedTarget: null })
  advance(599)
  assert.equal(item.classList.contains('leaving'), false)
  advance(1)
  assert.ok(item.classList.contains('leaving'))
  advance(180)
  assert.equal(toasts().length, 0)

  c.toast('Focus then hover', null, null, 1000)
  const second = toasts()[0]
  advance(300)
  second.dispatch('focusin', { relatedTarget: null })
  second.dispatch('pointerenter', { pointerType: 'mouse' })
  second.dispatch('focusout', { relatedTarget: null })
  advance(5000)
  assert.equal(toasts().length, 1) // hover still pauses
  second.dispatch('pointerleave', { pointerType: 'mouse' })
  advance(699)
  assert.equal(second.classList.contains('leaving'), false)
  advance(1)
  assert.ok(second.classList.contains('leaving'))
})

test('touch pointers do not pause or freeze the dismiss timer', () => {
  const { c, toasts, advance } = toastRealm()
  c.toast('Tap me', null, null, 1000)
  const item = toasts()[0]
  advance(400)
  item.dispatch('pointerenter', { pointerType: 'touch' })
  advance(600)
  assert.ok(item.classList.contains('leaving'))
  advance(180)
  assert.equal(toasts().length, 0)
})

test('the stack cap skips hovered and focused toasts when evicting', () => {
  const { c, toasts } = toastRealm()
  c.toast('One', null, null, 5000)
  c.toast('Two', null, null, 5000)
  c.toast('Three', null, null, 5000)
  c.toast('Four', null, null, 5000)
  toasts()[0].dispatch('focusin', { relatedTarget: null })
  toasts()[1].dispatch('pointerenter', { pointerType: 'mouse' })
  c.toast('Five', null, null, 5000)
  assert.deepEqual(toasts().map(n => n.children[0].children[0].textContent), ['One', 'Two', 'Three', 'Four', 'Five'].filter(x => x !== 'Three'))
  // Once the stack still has four removable entries, the next toast evicts the oldest unprotected one.
  toasts()[0].dispatch('focusout', { relatedTarget: null })
  toasts()[1].dispatch('pointerleave', { pointerType: 'mouse' })
  c.toast('Six', null, null, 5000)
  assert.equal(toasts().length, 4)
  assert.equal(toasts()[0].children[0].children[0].textContent, 'Two')
})

test('focus entering from an external element pauses and returns there after closing', () => {
  const { c, doc, body, toasts, advance } = toastRealm()
  const previous = doc.createElement('button')
  body.appendChild(previous)
  previous.focus()
  c.toast({ title: 'Saved', close: true, duration: 1000 })
  const item = toasts()[0]
  const close = item.children.find(n => n.className === 'toastClose')
  advance(400)
  close.focus()
  item.dispatch('focusin', { relatedTarget: previous })
  assert.equal(doc.activeElement, close)
  advance(5000)
  assert.equal(toasts().length, 1)
  close.onclick()
  assert.equal(toasts().length, 0)
  assert.equal(doc.activeElement, previous)
  assert.equal(previous.focusOptions, undefined)
})

test('focus return ignores buttons inside the toast stack', () => {
  const { c, doc, body, toasts, advance } = toastRealm()
  const original = doc.createElement('button')
  body.appendChild(original)
  original.focus()
  const editor = doc.createElement('div')
  editor.id = 'cm'
  body.appendChild(editor)
  c.toast({ title: 'First', duration: 1000 })
  c.toast({ title: 'Second', duration: 5000 })
  const [first, second] = toasts()
  const firstClose = first.children.find(n => n.className === 'toastClose')
  const secondClose = second.children.find(n => n.className === 'toastClose')
  // Tabbing from one toast to another must not replace the pre-toast return target.
  firstClose.focus()
  first.dispatch('focusin', { relatedTarget: original })
  secondClose.focus()
  first.dispatch('focusout', { relatedTarget: secondClose })
  second.dispatch('focusin', { relatedTarget: firstClose })
  advance(1180) // first toast disappears while the second keeps focus
  assert.equal(toasts().length, 1)
  assert.equal(doc.activeElement, secondClose)
  secondClose.onclick()
  assert.equal(toasts().length, 0)
  assert.equal(doc.activeElement, original)
})

test('new toasts inherit the focus return target from the toast stack', () => {
  const { c, doc, body, toasts, advance } = toastRealm()
  const original = doc.createElement('button')
  body.appendChild(original)
  original.focus()
  const editor = doc.createElement('div')
  editor.id = 'cm'
  body.appendChild(editor)
  c.toast({ title: 'First', duration: 1000 })
  const first = toasts()[0]
  const firstClose = first.children.find(n => n.className === 'toastClose')
  firstClose.focus()
  first.dispatch('focusin', { relatedTarget: original })
  c.toast({ title: 'Second', duration: 5000 }) // created while focus is inside the stack
  const second = toasts()[1]
  const secondClose = second.children.find(n => n.className === 'toastClose')
  secondClose.focus()
  first.dispatch('focusout', { relatedTarget: secondClose })
  second.dispatch('focusin', { relatedTarget: firstClose })
  second.dispatch('focusin', { relatedTarget: doc.createElement('button') }) // detached target is ignored
  advance(1180) // first toast disappears while the second keeps focus
  assert.equal(toasts().length, 1)
  secondClose.onclick()
  assert.equal(toasts().length, 0)
  assert.equal(doc.activeElement, original)
})

test('focus restoration skips refusing targets and falls back to the editor', () => {
  const { c, doc, body, toasts } = toastRealm()
  const previous = doc.createElement('button')
  previous.focus = () => {}
  body.appendChild(previous)
  doc.activeElement = previous
  const editor = doc.createElement('div')
  editor.id = 'cm'
  body.appendChild(editor)
  c.toast({ title: 'Blocked target', close: true })
  const item = toasts()[0]
  const close = item.children.find(n => n.className === 'toastClose')
  close.focus()
  item.dispatch('focusin', { relatedTarget: previous })
  close.onclick()
  assert.equal(toasts().length, 0)
  assert.equal(doc.activeElement, editor)
  assert.equal(editor.focusOptions, undefined)

  c.toast({ title: 'First' })
  c.toast({ title: 'Second' })
  c.toast({ title: 'Third' })
  const [first, second, third] = toasts()
  const firstClose = first.children.find(n => n.className === 'toastClose')
  second.children.find(n => n.className === 'toastClose').focus = () => {}
  const thirdClose = third.children.find(n => n.className === 'toastClose')
  firstClose.focus()
  first.dispatch('focusin', { relatedTarget: null })
  firstClose.onclick()
  assert.equal(toasts().length, 2)
  assert.equal(doc.activeElement, thirdClose)
})

test('removing a focused toast moves focus to a remaining toast button', () => {
  const { c, doc, toasts } = toastRealm()
  c.toast({ title: 'First' })
  c.toast({ title: 'Second' })
  const [first, second] = toasts()
  const close = first.children.find(n => n.className === 'toastClose')
  close.focus()
  first.dispatch('focusin', { relatedTarget: null })
  close.onclick()
  assert.equal(toasts().length, 1)
  assert.equal(toasts()[0], second)
  assert.ok(doc.activeElement && doc.activeElement.className === 'toastClose')
  assert.ok(second.contains(doc.activeElement))
  assert.equal(doc.activeElement.focusOptions, undefined)
})

test('whitespace-only titles are treated as empty content', () => {
  const { c, toasts } = toastRealm()
  c.toast({ title: '   ', description: '  ', close: true })
  assert.equal(toasts().length, 0)
  c.toast('   ', null, null, 5000)
  assert.equal(toasts().length, 1)
  assert.equal(toasts()[0].children[0].children[0].textContent, 'common.unexpectedError')
  c.toast({ title: '   ', description: 'Visible detail', close: true })
  const item = toasts()[1]
  const body = item.children.find(n => n.className === 'toastBody')
  assert.equal(body.children.length, 1)
  assert.equal(body.children[0].className, 'toastDesc')
  assert.equal(body.children[0].textContent, 'Visible detail')
  assert.equal(item.getAttribute('aria-labelledby'), body.children[0].id)
})

test('overflow observation follows a replaced host and ignores stale removal', () => {
  const { c, body, box, observed, advance } = toastRealm()
  c.toast('Old host', null, null, 1000)
  const oldHost = box(), oldItem = oldHost.children[0]
  assert.ok(observed.has(oldHost) && observed.has(oldItem))
  oldHost.remove()
  c.toast('New host', null, null, 5000)
  const newHost = box()
  assert.notEqual(newHost, oldHost)
  assert.equal(observed.has(oldHost), false)
  assert.equal(observed.has(newHost), true)
  advance(1180)
  assert.equal(observed.has(oldHost), false)
  assert.equal(observed.has(newHost), true)
  assert.equal(observed.has(oldItem), false)
  assert.equal(body.children.filter(n => n.id === 'toast').length, 1)
})

test('shell fallback suppresses duplicates, pauses timers and restores focus', () => {
  const { doc, body, fire, toasts, advance } = shellRealm()
  fire('Duplicate'); fire('Duplicate')
  assert.equal(toasts().length, 1)
  advance(2001); fire('Duplicate')
  assert.equal(toasts().length, 2)
  for (const item of toasts()) item.querySelector('.toastClose').onclick({ detail: 1, stopPropagation() {} })
  assert.equal(toasts().length, 0)

  fire('Paused')
  const item = toasts()[0]
  assert.equal(item.querySelector('.toastTitle').textContent, 'Something went wrong: Paused')
  advance(1000)
  item.dispatch('pointerenter', { pointerType: 'mouse' })
  item.dispatch('focusin', { relatedTarget: null })
  advance(5000)
  assert.equal(toasts().length, 1)
  item.dispatch('pointerleave', { pointerType: 'mouse' })
  advance(5000)
  assert.equal(toasts().length, 1)
  item.dispatch('focusout', {})
  advance(3999)
  assert.equal(toasts().length, 1)
  advance(1)
  assert.equal(toasts().length, 0)

  const external = doc.createElement('button')
  body.appendChild(external)
  external.focus()
  fire('Focus one')
  const firstClose = toasts()[0].querySelector('.toastClose')
  firstClose.focus()
  toasts()[0].dispatch('focusin', { relatedTarget: external })
  fire('Focus two')
  const secondClose = toasts()[1].querySelector('.toastClose')
  firstClose.focus()
  firstClose.onclick({ detail: 0, stopPropagation() {} })
  assert.equal(toasts().length, 1)
  assert.equal(doc.activeElement, secondClose)
  secondClose.onclick({ detail: 0, stopPropagation() {} })
  assert.equal(toasts().length, 0)
  assert.equal(doc.activeElement, external)

  doc.activeElement = body
  fire('Newest one')
  const newestExternal = doc.createElement('button')
  body.appendChild(newestExternal)
  newestExternal.focus()
  fire('Newest two')
  const newestFirstClose = toasts()[0].querySelector('.toastClose')
  const newestSecondClose = toasts()[1].querySelector('.toastClose')
  newestSecondClose.focus()
  toasts()[1].dispatch('focusin', { relatedTarget: newestExternal })
  newestSecondClose.onclick({ detail: 0, stopPropagation() {} })
  assert.equal(doc.activeElement, newestFirstClose)
  newestFirstClose.onclick({ detail: 0, stopPropagation() {} })
  assert.equal(toasts().length, 0)
  assert.equal(doc.activeElement, newestExternal)
})

test('shell fallback evicts with cleanup and tracks overflow', () => {
  const { doc, fire, toasts, box, observed, fireResizeObserver, advance } = shellRealm()
  for (let n = 1; n <= 4; n++) fire('Fallback ' + n)
  const host = box()
  assert.equal(toasts().length, 4)
  assert.ok(observed.has(host))
  assert.ok(toasts().every(item => observed.has(item)))
  assert.equal(host.classList.contains('overflowing'), false)
  host.clientHeight = 100
  host.scrollHeight = 260
  fireResizeObserver()
  assert.equal(host.classList.contains('overflowing'), true)

  const first = toasts()[0], second = toasts()[1], third = toasts()[2]
  const firstClose = first.querySelector('.toastClose')
  firstClose.focus()
  first.dispatch('focusin', { relatedTarget: null })
  second.dispatch('pointerenter', { pointerType: 'mouse' })
  fire('Fallback 5')
  assert.equal(toasts().length, 4)
  assert.equal(observed.has(third), false)
  assert.equal(observed.has(toasts()[3]), true)
  assert.deepEqual(toasts().map(item => item.querySelector('.toastTitle').textContent), [
    'Something went wrong: Fallback 1',
    'Something went wrong: Fallback 2',
    'Something went wrong: Fallback 4',
    'Something went wrong: Fallback 5',
  ])
  assert.equal(doc.activeElement, firstClose)
  assert.equal(host.scrollTop, 260)

  for (const item of toasts()) item.dispatch('focusin', { relatedTarget: null })
  fire('Fallback 6')
  assert.equal(toasts().length, 5)
  for (const item of toasts()) {
    item.dispatch('focusout', {})
    item.dispatch('pointerleave', { pointerType: 'mouse' })
  }
  fire('Fallback 7')
  assert.equal(toasts().length, 4)

  host.scrollHeight = 100
  for (const item of toasts()) item.querySelector('.toastClose').onclick({ detail: 1, stopPropagation() {} })
  assert.equal(toasts().length, 0)
  assert.equal(host.hidden, true)
  assert.equal(host.classList.contains('overflowing'), false)
  assert.equal([...observed].every(node => node === host), true)
  advance(5000)
  assert.equal(toasts().length, 0)

  fire('Foreign one')
  const foreign = doc.createElement('div')
  box().appendChild(foreign)
  fire('Foreign two'); fire('Foreign three'); fire('Foreign four')
  assert.equal(toasts().length, 4)
  fire('Foreign five')
  assert.equal(toasts().length, 4)
  assert.ok(toasts().includes(foreign))
  foreign.remove()
  for (const item of toasts()) item.querySelector('.toastClose').onclick({ detail: 1, stopPropagation() {} })
  assert.equal(toasts().length, 0)
})

test('legacy error toasts keep the error class and 3500 ms default', () => {
  const { c, toasts, advance } = toastRealm()
  c.toast('Legacy error', null, null, 0, 'error')
  assert.equal(toasts().length, 1)
  assert.equal(toasts()[0].className, 'toast error')
  assert.equal(toasts()[0].getAttribute('role'), 'group')
  assert.ok(toasts()[0].children.find(n => n.className === 'toastIco'))
  advance(3499)
  assert.equal(toasts()[0].classList.contains('leaving'), false)
  advance(1)
  assert.ok(toasts()[0].classList.contains('leaving'))
  advance(180)
  assert.equal(toasts().length, 0)
})

test('structured toasts honor close false and the 3500 ms default', () => {
  const { c, toasts, advance } = toastRealm()
  c.toast({ title: 'Persistent', close: false })
  const item = toasts()[0]
  assert.equal(item.children.filter(n => n.tagName === 'BUTTON').length, 0)
  advance(3499)
  assert.equal(item.classList.contains('leaving'), false)
  advance(1)
  assert.ok(item.classList.contains('leaving'))
  advance(180)
  assert.equal(toasts().length, 0)
})

test('close labels include description when there is no title', () => {
  const { c, toasts } = toastRealm()
  c.toast({ description: 'Only detail', close: true })
  const item = toasts()[0]
  const desc = item.children.find(n => n.className === 'toastBody').children[0]
  assert.equal(item.getAttribute('aria-labelledby'), desc.id)
  const close = item.children.find(n => n.className === 'toastClose')
  assert.equal(close.getAttribute('aria-label'), 'common.close: Only detail')
})

test('close labels keep long titles to a bounded single-line context', () => {
  const { c, toasts } = toastRealm()
  c.toast({ title: '  Long   title\n' + 'x'.repeat(100), close: true })
  const close = toasts()[0].children.find(n => n.className === 'toastClose')
  const label = close.getAttribute('aria-label')
  assert.equal(label, 'common.close: Long title ' + 'x'.repeat(66) + '...')
})

test('close labels truncate graphemes and fall back to code points', () => {
  const { c, toasts } = toastRealm()
  c.toast({ title: 'x'.repeat(76) + '👨‍👩‍👧' + 'y'.repeat(10), close: true })
  const close = toasts()[0].children.find(n => n.className === 'toastClose')
  assert.equal(close.getAttribute('aria-label'), 'common.close: ' + 'x'.repeat(76) + '👨‍👩‍👧...')

  const fallback = toastRealm({ intl: false })
  fallback.c.toast({ title: 'x'.repeat(76) + '😀'.repeat(5), close: true })
  const fallbackClose = fallback.toasts()[0].children.find(n => n.className === 'toastClose')
  assert.equal(fallbackClose.getAttribute('aria-label'), 'common.close: ' + 'x'.repeat(76) + '😀...')
})

test('toasts announce through persistent live regions and stacked actions get unique context', () => {
  const { c, body, toasts, advance } = toastRealm()
  c.toast({ title: 'Plain notice' })
  const polite = body.children.find(n => n.id === 'toastLivePolite')
  assert.ok(polite)
  assert.equal(polite.getAttribute('role'), 'status')
  assert.equal(polite.getAttribute('aria-live'), 'polite')
  advance(0)
  assert.equal(polite.textContent, 'Plain notice')

  c.toast({ title: 'First action', description: 'First detail', action: { label: 'Retry', onClick: () => {} } })
  c.toast({ title: 'Second action', action: { label: 'Retry', onClick: () => {} } })
  const assertive = body.children.find(n => n.id === 'toastLiveAssertive')
  assert.ok(assertive)
  assert.equal(assertive.getAttribute('role'), 'alert')
  assert.equal(assertive.getAttribute('aria-live'), 'assertive')
  assert.equal(body.children.filter(n => n.id === 'toastLiveAssertive').length, 1)
  advance(0)
  assert.equal(assertive.textContent, 'First action. First detail. common.toastAction: Retry')
  advance(120)
  assert.equal(assertive.textContent, 'Second action. common.toastAction: Retry')

  const actionToasts = toasts().slice(1)
  const actions = actionToasts.map(t => t.children.find(n => n.className === 'toastAction'))
  const bodies = actionToasts.map(t => t.children.find(n => n.className === 'toastBody'))
  const titles = bodies.map(body => body.children[0])
  const firstDesc = bodies[0].children[1]
  assert.equal(actions[0].getAttribute('aria-describedby'), titles[0].id + ' ' + firstDesc.id)
  assert.equal(actions[1].getAttribute('aria-describedby'), titles[1].id)
  assert.notEqual(titles[0].id, titles[1].id)

  c.toast('Boom', null, null, 5000, 'error')
  assert.equal(body.children.filter(n => n.id === 'toastLivePolite').length, 1)
  advance(120)
  assert.equal(assertive.textContent, 'Boom')
})

test('toast announcements trim whitespace and separate sentences cleanly', () => {
  const { c, body, advance } = toastRealm()
  c.toast({ title: '  Saved.  ', description: '  All good  ' })
  c.toast({ title: '  Pending  ', description: 'Later' })
  const polite = body.children.find(n => n.id === 'toastLivePolite')
  advance(0)
  assert.equal(polite.textContent, 'Saved. All good')
  advance(120)
  assert.equal(polite.textContent, 'Pending. Later')
})

test('announcement queue order and post-drain cooldown hold', () => {
  const { c, body, advance } = toastRealm()
  c.toast('First notice', null, null, 5000)
  c.toast('Second notice', null, null, 5000)
  const polite = body.children.find(n => n.id === 'toastLivePolite')
  assert.equal(polite.textContent, '')
  advance(0)
  assert.equal(polite.textContent, 'First notice')
  advance(120)
  assert.equal(polite.textContent, 'Second notice')
  advance(60)
  c.toast('Third notice', null, null, 5000)
  advance(0)
  assert.equal(polite.textContent, 'Second notice')
  advance(60)
  assert.equal(polite.textContent, 'Third notice')
})

test('announcement queues drop old pending messages beyond the cap', () => {
  const { c, body, advance } = toastRealm()
  for (let n = 1; n <= 8; n++) c.toast('Notice ' + n, null, null, 5000)
  const polite = body.children.find(n => n.id === 'toastLivePolite')
  advance(0)
  assert.equal(polite.textContent, 'Notice 1')
  for (const n of [5, 6, 7, 8]) {
    advance(120)
    assert.equal(polite.textContent, 'Notice ' + n)
  }
})

test('structured actions require an onClick and keep the close button', () => {
  const { c, toasts } = toastRealm()
  c.toast({ title: 'Invalid action', action: { label: 'View' } })
  const invalid = toasts()[0]
  assert.equal(invalid.children.filter(n => n.className === 'toastAction').length, 0)
  assert.equal(invalid.children.filter(n => n.className === 'toastClose').length, 1)
})

test('negative and non-finite structured durations fall back to the default', () => {
  const { c, toasts, advance } = toastRealm()
  for (const duration of [-1, Infinity, NaN]) {
    c.toast({ title: 'Structured default', duration })
    assert.equal(toasts().length, 1)
    advance(3499)
    assert.equal(toasts()[0].classList.contains('leaving'), false)
    advance(1)
    assert.ok(toasts()[0].classList.contains('leaving'))
    advance(180)
    assert.equal(toasts().length, 0)
  }
})

test('pointer dismissal skips focus restoration while keyboard dismissal restores it', () => {
  const { c, doc, body, toasts } = toastRealm()
  const previous = doc.createElement('button')
  body.appendChild(previous)
  previous.focus()
  c.toast({ title: 'Pointer', close: true })
  const item = toasts()[0]
  const close = item.children.find(n => n.className === 'toastClose')
  close.focus()
  item.dispatch('focusin', { relatedTarget: previous })
  let stopped = false
  close.onclick({ detail: 1, stopPropagation() { stopped = true } })
  assert.equal(stopped, true)
  assert.equal(toasts().length, 0)
  assert.notEqual(doc.activeElement, previous)

  c.toast({ title: 'Keyboard', close: true })
  const keyboardItem = toasts()[0]
  const keyboardClose = keyboardItem.children.find(n => n.className === 'toastClose')
  keyboardClose.focus()
  keyboardItem.dispatch('focusin', { relatedTarget: previous })
  keyboardClose.onclick({ detail: 0, stopPropagation() {} })
  assert.equal(doc.activeElement, previous)
})

test('legacy edge inputs stay visible and negative timeouts expire at once', () => {
  const { c, toasts, advance } = toastRealm()
  c.toast(undefined)
  assert.equal(toasts().length, 1)
  assert.equal(toasts()[0].children[0].children[0].textContent, 'common.unexpectedError')
  advance(3499)
  assert.equal(toasts()[0].classList.contains('leaving'), false)
  advance(1)
  advance(180)
  assert.equal(toasts().length, 0)

  c.toast('Expired at once', null, null, -1)
  const item = toasts()[0]
  assert.ok(item.classList.contains('leaving'))
  advance(180)
  assert.equal(toasts().length, 0)

  for (const duration of [Infinity, NaN]) {
    c.toast('Legacy default', null, null, duration)
    assert.equal(toasts().length, 1)
    advance(3499)
    assert.equal(toasts()[0].classList.contains('leaving'), false)
    advance(1)
    assert.ok(toasts()[0].classList.contains('leaving'))
    advance(180)
    assert.equal(toasts().length, 0)
  }
})

test('replacement groups replace their own toasts while other toasts stack', () => {
  const { c, toasts } = toastRealm()
  const titles = () => toasts().map(n => n.children[0].children[0].textContent)
  c.toast({ title: 'Plain notice', duration: 0 })
  c.toast('Save failed', () => {}, 'Retry', 5000)
  c.toast({ title: 'Shortcut saved once', duration: 8000, replaceGroup: 'shortcut-undo', action: { label: 'Undo', onClick: () => {} } })
  assert.deepEqual(titles(), ['Plain notice', 'Save failed', 'Shortcut saved once'])
  c.toast({ title: 'Shortcut saved twice', duration: 8000, replaceGroup: 'shortcut-undo', action: { label: 'Undo', onClick: () => {} } })
  assert.deepEqual(titles(), ['Plain notice', 'Save failed', 'Shortcut saved twice'])
  c.toast('Trash moved', () => {}, 'Restore', 5000)
  assert.deepEqual(titles(), ['Plain notice', 'Save failed', 'Shortcut saved twice', 'Trash moved'])
})

test('group replacement keeps notices and hands focus to a remaining toast', () => {
  const { c, doc, body, toasts } = toastRealm()
  const external = doc.createElement('button')
  body.appendChild(external)
  external.focus()
  c.toast({ title: 'Notice stays', duration: 0 })
  c.toast({ title: 'Shortcut saved', duration: 8000, replaceGroup: 'shortcut-undo', action: { label: 'Undo', onClick: () => {} } })
  const [notice, actionItem] = toasts()
  const actionBtn = actionItem.children.find(n => n.className === 'toastAction')
  actionBtn.focus()
  actionItem.dispatch('focusin', { relatedTarget: external })
  c.toast({ title: 'Next shortcut saved', duration: 8000, replaceGroup: 'shortcut-undo', action: { label: 'Undo', onClick: () => {} } })
  assert.deepEqual(toasts().map(n => n.children[0].children[0].textContent), ['Notice stays', 'Next shortcut saved'])
  assert.equal(doc.activeElement, notice.children.find(n => n.className === 'toastClose'))
})

test('closing a stacked toast falls back to the newest external focus target', () => {
  const { c, doc, body, toasts } = toastRealm()
  c.toast({ title: 'First', duration: 0 })
  const external = doc.createElement('button')
  body.appendChild(external)
  external.focus()
  c.toast({ title: 'Second', duration: 0 })
  const [first, second] = toasts()
  const firstClose = first.children.find(n => n.className === 'toastClose')
  const secondClose = second.children.find(n => n.className === 'toastClose')
  secondClose.focus()
  second.dispatch('focusin', { relatedTarget: external })
  secondClose.onclick()
  assert.equal(doc.activeElement, firstClose)
  firstClose.onclick()
  assert.equal(doc.activeElement, external)
})

test('unexpected error helper uses localized strings and the structured error duration', () => {
  const { c, toasts, advance } = toastRealm()
  c.window.toastUnexpectedError('boom')
  assert.equal(toasts().length, 1)
  const item = toasts()[0]
  assert.equal(item.className, 'toast error')
  assert.equal(item.children.find(n => n.className === 'toastBody').children[0].textContent, 'common.unexpectedError: boom')
  advance(4999)
  assert.equal(item.classList.contains('leaving'), false)
  advance(1)
  assert.ok(item.classList.contains('leaving'))
})
