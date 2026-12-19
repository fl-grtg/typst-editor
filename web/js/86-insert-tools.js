// --- Symbols: search + insert at cursor ---
const SYMS = ('→ ← ↑ ↓ ⇒ ⇐ ⇔ ∀ ∃ ∅ ∈ ∉ ⊂ ⊃ ⊆ ⊇ ∪ ∩ ∧ ∨ ¬ ⊕ ⊗ ⊥ ∥ ∠ ° ′ ″ ∞ ∑ ∏ ∫ √ ∂ ∇ ≈ ≠ ≡ ≤ ≥ ≪ ≫ ± ∓ × ÷ ⋅ ⋆ ★ ☆ ♣ ♦ ♥ ♠ • ◦ ▪ ▲ ► ● ◆ ✓ ✕ ☐ ☑ § ¶ © ® ™ € £ ¥ … – — „ “ ” ‘ ’ « » † ‡ ⌘ ⏎ ⇥ ⎋ α β γ δ ε ζ η θ ι κ λ μ ν ξ π ρ σ τ υ φ χ ψ ω Γ Δ Θ Λ Ξ Π Σ Υ Φ Ψ Ω').split(' ')
const SYN = { pfeil: '→←↑↓⇒⇐⇔', euro: '€', dollar: '$', alpha: 'α', beta: 'β', pi: 'π', summe: '∑', wurzel: '√', unendlich: '∞', kreuz: '✕✓', herz: '♥', stern: '★☆', strich: '–—', anfuhr: '„“”‘’«»', para: '§¶', copyright: '©®™' } // German search keys
function renderSym(q = '') {
  const p = $('symPop'); p.replaceChildren()
  const inp = el('input'); inp.placeholder = t('symbols.searchPh'); inp.value = q; inp.setAttribute('autocomplete', 'off'); inp.setAttribute('aria-label', t('symbols.searchAria'))
  inp.oninput = () => {
    const v = inp.value
    renderSym(v)
    const ni = p.querySelector('input'); ni.focus(); ni.setSelectionRange(v.length, v.length)
  }
  p.appendChild(inp)
  const g = el('div', 'grid')
  const ql = q.toLowerCase()
  SYMS.filter(s => !q || s.includes(q) || (SYN[ql] || '').includes(s)).slice(0, 120).forEach(s => {
    const b = el('button', null, s); b.title = t('symbols.insertSym', { s }); b.setAttribute('aria-label', b.title)
    b.onclick = () => {
      if (!cm.state.facet(EditorView.editable)) return
      const m = cm.state.selection.main
      cm.dispatch({ changes: { from: m.from, to: m.to, insert: s }, selection: { anchor: m.from + s.length } })
      cm.focus()
    }
    g.appendChild(b)
  })
  p.appendChild(g)
}
$('symBtn').onclick = e => {
  e.stopPropagation()
  if (showPop('symPop')) { renderSym(); setTimeout(() => $('symPop').querySelector('input').focus(), 30) }
}
// --- Color: wrap selection with #text(fill: rgb("..")) ---
$('colPick').onchange = () => {
  if (!cm.state.facet(EditorView.editable)) return
  const v = $('colPick').value, m = cm.state.selection.main
  const ins = `#text(fill: rgb("${v}"))[${getT().slice(m.from, m.to) || 'Text'}]`
  cm.dispatch({ changes: { from: m.from, to: m.to, insert: ins }, selection: { anchor: m.from + ins.length } })
  cm.focus()
}
// --- @-mentions: inline chips while typing (autocomplete or Space), colored in cards ---
let members = [], mentionAgents = []
const MENTION_SCAN = /@\[([^\]\n]{1,40})\]\(([\w.-]+)\)|(?<![A-Za-z0-9_@.-])@([A-Za-z0-9_-]+)(?![A-Za-z0-9_-]|\.[A-Za-z0-9])/g
function uniqueAgentByName(name) {
  const low = name.toLowerCase()
  const hits = mentionAgents.filter(a => a.name.toLowerCase() === low)
  return hits.length === 1 ? hits[0] : null
}
function memberByName(name) {
  const low = name.toLowerCase()
  return members.find(m => m.toLowerCase() === low) || null
}
function plainMentionText(text) {
  return String(text || '').replace(/@\[([^\]\n]{1,40})\]\(([\w.-]+)\)/g, '@$1')
}
function makeMentionChip(item, editable = false) {
  const chip = el('span', 'mentionChip ' + (item.kind === 'agent' ? 'is-agent' : 'is-user'))
  if (editable) chip.contentEditable = 'false'
  if (item.kind === 'agent') {
    chip.dataset.mention = `@[${item.name}](${item.owner})`
    chip.title = agentLabel(item.name, item.owner)
    const ico = el('span', 'mentionIco')
    ico.innerHTML = ICO_AGENT
    chip.append(ico, el('span', 'mentionName', item.name))
  } else {
    chip.dataset.mention = '@' + item.name
    chip.style.setProperty('--mention-col', colOf(item.name))
    chip.textContent = '@' + item.name
  }
  return chip
}
function appendMentionNodes(into, text, editable = false) {
  if (!text) return
  const str = String(text)
  MENTION_SCAN.lastIndex = 0
  let last = 0, m
  while ((m = MENTION_SCAN.exec(str))) {
    if (m.index > last) into.appendChild(document.createTextNode(str.slice(last, m.index)))
    if (m[1]) {
      if (editable && !mentionAgents.some(a => a.name === m[1] && a.owner === m[2])) into.appendChild(document.createTextNode(m[0]))
      else into.appendChild(makeMentionChip({ kind: 'agent', name: m[1], owner: m[2] }, editable))
    } else {
      const mem = memberByName(m[3])
      into.appendChild(mem ? makeMentionChip({ kind: 'user', name: mem }, editable) : document.createTextNode(m[0]))
    }
    last = MENTION_SCAN.lastIndex
  }
  if (last < str.length) into.appendChild(document.createTextNode(str.slice(last)))
}
function serializeMentions(root) {
  let out = ''
  for (const node of root.childNodes) {
    if (node.nodeType === 3) out += node.nodeValue.replace(/\u00A0/g, ' ')
    else if (node.nodeType === 1) {
      if (node.dataset?.mention) out += node.dataset.mention
      else if (node.tagName !== 'BR') out += serializeMentions(node)
    }
  }
  return out
}
function matchTypedMention(before, commit = false) { // before ends with space/punctuation when commit=false; commit=true also resolves deferred mid-sentence mentions on submit
  const endDelim = /[ \u00A0,.!?:;)\]}"']$/.test(before)
  const delim = before.slice(-1), body = before.slice(0, -1), delimLow = delim === '\u00A0' ? ' ' : delim.toLowerCase()
  const byLen = [...mentionAgents].sort((a, b) => b.name.length - a.name.length)
  if (endDelim) {
    const full = body.match(/(?:^|[\s([{"'])(@\[([^\]\n]{1,40})\]\(([\w.-]+)\))$/)
    if (full) {
      const hit = mentionAgents.find(a => a.name.toLowerCase() === full[2].toLowerCase() && a.owner.toLowerCase() === full[3].toLowerCase())
      return hit ? { kind: 'agent', name: hit.name, owner: hit.owner, length: full[1].length + 1, delim } : null
    }
    const userM = body.match(/(?:^|[\s([{"'])(@([A-Za-z0-9_-]+))$/)
    if (userM && (commit || delim !== '.')) {
      const mem = memberByName(userM[2])
      if (mem) return { kind: 'user', name: mem, length: userM[1].length + 1, delim }
    }
    const lowBody = body.toLowerCase()
    if (commit || delim !== '.') {
      for (const a of byLen) {
        if (!uniqueAgentByName(a.name) || memberByName(a.name)) continue
        const lowName = a.name.toLowerCase()
        if (!commit && mentionAgents.some(o => o.name.toLowerCase().startsWith(lowName + delimLow))) continue
        const token = '@' + lowName
        if (lowBody.endsWith(token)) {
          const idx = body.length - token.length
          if (idx === 0 || /[\s([{"']/.test(body[idx - 1])) return { kind: 'agent', name: a.name, owner: a.owner, length: token.length + 1, delim }
        }
      }
    }
    const dotUser = body.match(/(?:^|[\s([{"'])(@([A-Za-z0-9_-]+))\.$/)
    if (dotUser && !/^[A-Za-z0-9]/.test(delim)) {
      const mem = memberByName(dotUser[2])
      if (mem) return { kind: 'user', name: mem, length: dotUser[1].length + 2, delim: '.' + delim }
    }
  }
  // Commit a previously deferred match (period or prefix collision) once following text rules out domain/longer continuations
  const lowFull = before.replace(/\u00A0/g, ' ').toLowerCase()
  for (const a of byLen) {
    if (!uniqueAgentByName(a.name) || memberByName(a.name)) continue
    const lowName = a.name.toLowerCase(), token = '@' + lowName
    const idx = lowFull.lastIndexOf(token)
    if (idx < 0 || (idx > 0 && !/[\s([{"']/.test(before[idx - 1]))) continue
    const rest = before.slice(idx + token.length)
    if (rest.length < 2 || rest.includes('@')) continue
    const d1 = rest[0], d1Low = d1 === '\u00A0' ? ' ' : d1.toLowerCase()
    if (!/[ \u00A0,.!?:;)\]}"']/.test(d1)) continue
    if (d1 !== '.' && !mentionAgents.some(o => o.name.toLowerCase().startsWith(lowName + d1Low))) continue
    if (d1 === '.' && /^[A-Za-z0-9]/.test(rest.slice(1))) continue // don't split domains like @Claude.com
    if (mentionAgents.some(o => o.name.toLowerCase().startsWith(lowName + rest.replace(/\u00A0/g, ' ').toLowerCase()))) continue
    return { kind: 'agent', name: a.name, owner: a.owner, length: token.length + rest.length, delim: rest }
  }
  return null
}
async function loadMembers() {
  const doc = docId, epoch = openN
  let next = {}
  try { next = await api('GET', `/api/docs/${doc}/members`) } catch (e) { console.warn(e) }
  if (doc !== docId || epoch !== openN) return
  members = next.members || []
  mentionAgents = next.agents || []
  if (popAnchor != null && !$('pop').contains(document.activeElement)
      && ![...$('pop').querySelectorAll('input,[data-comment-input]')].some(i => i.value.trim())) renderPop() // refresh @-colors, keep drafts untouched
}
function wireMentions(inp) {
  Object.defineProperty(inp, 'value', {
    get: () => serializeMentions(inp),
    set: v => {
      inp.replaceChildren()
      appendMentionNodes(inp, String(v ?? ''), true)
    },
    configurable: true,
  })
  let box = null, at = 0, items = [], activeSpan = null, mutating = false, userPicked = false
  const onSelChange = () => { if (box && !spanValid()) close() }
  const close = () => {
    if (box) { box.remove(); box = null; items = []; activeSpan = null; userPicked = false; document.removeEventListener?.('selectionchange', onSelChange) }
  }
  const caretInText = () => {
    const sel = window.getSelection?.()
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null
    const r = sel.getRangeAt(0)
    if (!inp.contains(r.startContainer)) return null
    if (r.startContainer.nodeType === 3) return { node: r.startContainer, offset: r.startOffset }
    if (r.startContainer === inp && r.startOffset > 0) {
      const prev = inp.childNodes[r.startOffset - 1]
      if (prev?.nodeType === 3) return { node: prev, offset: prev.nodeValue.length }
    }
    return null
  }
  const insertChip = (node, start, end, item, delim = ' ') => {
    const after = node.nodeValue.slice(end)
    const addDelim = delim === ' ' && /^[ \u00A0,.!?:;)\]}"']/.test(after) ? '' : delim
    const sel = window.getSelection?.()
    if (typeof document.execCommand === 'function' && sel) {
      const rep = document.createRange()
      rep.setStart(node, start)
      rep.setEnd(node, end)
      sel.removeAllRanges()
      sel.addRange(rep)
      const tmp = document.createElement('div')
      tmp.appendChild(makeMentionChip(item, true))
      if (addDelim) tmp.appendChild(document.createTextNode(addDelim.replace(/ $/, '\u00A0')))
      mutating = true
      try { document.execCommand('insertHTML', false, tmp.innerHTML) } finally { mutating = false }
      return
    }
    const before = node.nodeValue.slice(0, start)
    const chip = makeMentionChip(item, true)
    const tail = document.createTextNode(addDelim + after)
    const parent = node.parentNode
    if (before) parent.insertBefore(document.createTextNode(before), node)
    parent.insertBefore(chip, node)
    parent.insertBefore(tail, node)
    node.remove()
    if (sel) {
      const r = document.createRange()
      r.setStart(tail, addDelim.length)
      r.collapse(true)
      sel.removeAllRanges()
      sel.addRange(r)
    }
  }
  const spanValid = () => {
    if (!activeSpan || !activeSpan.node.isConnected) return false
    if (activeSpan.node.nodeValue.slice(activeSpan.start, activeSpan.end) !== activeSpan.text) return false
    const cur = caretInText()
    return !!cur && cur.node === activeSpan.node && cur.offset > activeSpan.start && cur.offset <= activeSpan.end
  }
  const commitDeferred = (onlyCaret = false) => {
    if (onlyCaret) {
      if (!spanValid() || activeSpan.end !== activeSpan.node.nodeValue.length) return false
      const head = activeSpan.node.nodeValue
      const exact = matchTypedMention(head, true)
      if (!exact || activeSpan.end - exact.length !== activeSpan.start) return false
      const { node, start, end } = activeSpan
      close()
      insertChip(node, start, end, exact, exact.delim)
      return true
    }
    let changed = false
    for (let guard = 0; guard < 16; guard++) {
      let step = false
      for (const node of [...inp.childNodes]) {
        if (node.nodeType !== 3 || !node.nodeValue.includes('@')) continue
        const exact = matchTypedMention(node.nodeValue, true)
        if (!exact) continue
        close()
        insertChip(node, node.nodeValue.length - exact.length, node.nodeValue.length, exact, exact.delim)
        changed = step = true
        break
      }
      if (!step) break
    }
    return changed
  }
  inp.commitMentions = () => commitDeferred(false)
  const pick = item => {
    if (!item || !spanValid()) { close(); return }
    const { node, start, end, text } = activeSpan
    let replaceEnd = end
    const typed = text.replace(/^@\[?/, ''), tail = node.nodeValue.slice(end)
    if (item.name.toLowerCase().startsWith(typed.toLowerCase())) {
      const rest = item.name.slice(typed.length)
      if (rest && tail.toLowerCase().startsWith(rest.toLowerCase()) && !/^[A-Za-z0-9_-]/.test(tail.slice(rest.length))) replaceEnd += rest.length
    }
    insertChip(node, start, replaceEnd, item)
    inp.focus(); close()
  }
  const mark = i => { at = (i + box.children.length) % box.children.length; [...box.children].forEach((b, j) => b.classList.toggle('on', j === at)) }
  const copySelected = (e, cut) => {
    const sel = window.getSelection?.()
    if (!sel || !sel.rangeCount || sel.isCollapsed || !e.clipboardData) return
    const r = sel.getRangeAt(0)
    if (!inp.contains(r.commonAncestorContainer)) return
    const anc = r.commonAncestorContainer
    const inChip = (anc.nodeType === 1 ? anc : anc.parentElement)?.closest?.('[data-mention]')
    const text = inChip ? inChip.dataset.mention : serializeMentions(r.cloneContents())
    e.preventDefault()
    e.clipboardData.setData('text/plain', text)
    if (cut) {
      if (typeof document.execCommand === 'function') document.execCommand('delete')
      else {
        if (inChip) inChip.remove()
        else r.deleteContents()
        inp.dispatchEvent(new Event('input', { bubbles: true }))
      }
    }
  }
  inp.addEventListener('copy', e => copySelected(e, false))
  inp.addEventListener('cut', e => copySelected(e, true))
  inp.addEventListener('beforeinput', e => {
    if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') e.preventDefault()
  })
  inp.addEventListener('paste', e => {
    e.preventDefault()
    const raw = (e.clipboardData?.getData('text/plain') || '').replace(/[\r\n]+/g, ' ')
    if (!raw) return
    const sel = window.getSelection?.()
    if (!sel || !sel.rangeCount) return
    if (typeof document.execCommand === 'function') {
      const tmp = document.createElement('div')
      appendMentionNodes(tmp, raw, true)
      mutating = true
      try { document.execCommand('insertHTML', false, tmp.innerHTML) } finally { mutating = false }
      inp.dispatchEvent(new Event('input', { bubbles: true }))
      return
    }
    const r = sel.getRangeAt(0)
    r.deleteContents()
    const frag = document.createDocumentFragment()
    appendMentionNodes(frag, raw, true)
    const last = frag.lastChild
    r.insertNode(frag)
    if (last) {
      const next = document.createRange()
      next.setStartAfter(last); next.collapse(true)
      sel.removeAllRanges(); sel.addRange(next)
    }
    inp.dispatchEvent(new Event('input', { bubbles: true }))
  })
  inp.addEventListener('input', () => {
    if (mutating) return
    if (!serializeMentions(inp) && inp.childNodes.length) inp.replaceChildren() // remove stray <br> so :empty placeholder shows
    close()
    const cur = caretInText()
    if (!cur) return
    const head = cur.node.nodeValue.slice(0, cur.offset)
    if (/[ \u00A0,.!?:;)\]}"']$/.test(head)) {
      const typed = matchTypedMention(head)
      if (typed) { insertChip(cur.node, cur.offset - typed.length, cur.offset, typed, typed.delim); return }
    }
    const m = head.match(/(?:^|[\s([{"'])@(\[(?:[^\s@][^@]{0,40})?|[^\s@][^@]{0,40}|)$/)
    if (!m) return
    const bracketed = m[1].startsWith('[')
    const q = (bracketed ? m[1].slice(1) : m[1]).toLowerCase(), hasSpace = /\s/.test(q)
    const list = (bracketed || hasSpace) ? [] : members.filter(n => n.toLowerCase().startsWith(q) && n !== user).map(n => ({ kind: 'user', name: n }))
    for (const { name, owner } of mentionAgents) {
      if (name.toLowerCase().startsWith(q) || (!hasSpace && owner.toLowerCase().startsWith(q))) list.push({ kind: 'agent', name, owner })
    }
    if (!list.length) return
    items = list.slice(0, 8)
    activeSpan = { node: cur.node, start: cur.offset - (m[1].length + 1), end: cur.offset, text: '@' + m[1] }
    box = el('div', 'mbox')
    items.forEach(item => {
      const b = el('button', item.kind === 'agent' ? 'is-agent' : 'is-user')
      b.type = 'button'
      if (item.kind === 'agent') {
        const ico = el('span', 'mboxIco'); ico.innerHTML = ICO_AGENT
        b.append(ico, el('span', 'mboxName', item.name), el('span', 'mboxMeta', item.owner))
        b.title = agentLabel(item.name, item.owner)
      } else {
        b.textContent = '@' + item.name
      }
      let touchAt = null
      b.onpointerdown = e => {
        if (e.pointerType === 'touch') { touchAt = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now() }; return }
        e.preventDefault(); pick(item)
      }
      b.onpointerup = e => {
        const s = touchAt; touchAt = null
        if (!s || e.pointerType !== 'touch' || e.pointerId !== s.id) return
        if (Date.now() - s.t > 500 || Math.hypot(e.clientX - s.x, e.clientY - s.y) > 8) return
        e.preventDefault(); pick(item)
      }
      b.onpointercancel = () => { touchAt = null }
      box.appendChild(b)
    })
    inp.parentNode.appendChild(box); mark(0)
    document.addEventListener?.('selectionchange', onSelChange)
    const r = inp.getBoundingClientRect() // fixed: the comment popover scrolls and would clip an absolute list
    const vv = window.visualViewport
    const vw = vv ? Math.min(innerWidth, vv.width) : innerWidth
    const vh = vv ? Math.min(innerHeight, vv.height) : innerHeight
    const ox = vv ? vv.offsetLeft : 0, oy = vv ? vv.offsetTop : 0
    const below = r.bottom + 4 + box.offsetHeight <= oy + vh
    box.style.left = Math.max(ox + 8, Math.min(r.left, ox + vw - box.offsetWidth - 8)) + 'px'
    box.style.top = Math.max(oy + 8, below ? r.bottom + 4 : r.top - 4 - box.offsetHeight) + 'px'
  })
  inp.addEventListener('mouseup', onSelChange)
  inp.addEventListener('keyup', onSelChange)
  inp.addEventListener('blur', () => setTimeout(close, 200))
  inp.addEventListener('keydown', e => { // registered before the field's own Enter/Escape handler, so an open list wins
    if (e.key === 'Enter') {
      if (!box) { commitDeferred(false); return }
      if (!userPicked && commitDeferred(true)) { commitDeferred(false); return }
    }
    if (box) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { userPicked = true; mark(at + (e.key === 'ArrowDown' ? 1 : -1)) }
      else if (e.key === 'Enter' || e.key === 'Tab') { if (!spanValid()) { close(); return } pick(items[at]) }
      else if (e.key === 'Escape') close()
      else return
      e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation()
      return
    }
    if (e.key === 'Backspace') {
      const sel = window.getSelection?.()
      if (sel && sel.rangeCount && sel.isCollapsed) {
        const r = sel.getRangeAt(0)
        const prev = r.startContainer.nodeType === 3 && r.startOffset === 0 ? r.startContainer.previousSibling
          : r.startContainer === inp && r.startOffset > 0 ? inp.childNodes[r.startOffset - 1] : null
        if (prev?.dataset?.mention) {
          e.preventDefault()
          if (typeof document.execCommand === 'function') {
            const del = document.createRange()
            del.selectNode(prev)
            sel.removeAllRanges()
            sel.addRange(del)
            document.execCommand('delete')
          } else {
            prev.remove()
            inp.dispatchEvent(new Event('input', { bubbles: true }))
          }
        }
      }
    }
  })
}
function richText(text) { // @-names colored, agent mentions as clean chips (no user HTML)
  const p = el('p', 'tx')
  appendMentionNodes(p, text, false)
  return p
}
