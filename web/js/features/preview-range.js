// Literal ownership anchors a selection. A known plain binding can be
// included as a whole, but its individual letters have no source offsets.
const PV_PLAIN = {
  '\u2018': "'", '\u2019': "'", '\u201a': "'", '\u2039': "'", '\u203a': "'",
  '\u201c': '"', '\u201d': '"', '\u201e': '"', '\u00ab': '"', '\u00bb': '"',
  '\u2010': '-', '\u2011': '-', '\u2013': '--', '\u2014': '---',
}
function pvRangeChars(text) {
  const { s, map } = syncNormMap(text), out = []
  let i = 0
  for (const c of s) {
    if (!/\s/u.test(c)) for (const ch of PV_PLAIN[c] || c) out.push({ ch, at: map[i] })
    i += c.length
  }
  return out
}

function pvRangeItem(M, pi, ii) {
  const it = M.pages[pi][ii], chars = pvRangeChars(it.s)
  // PDF list labels are separate runs. Only match them against a real
  // markup prefix between literal words, never as a standalone number.
  if (/^(?:\u2022|\d+\.)$/.test(it.s) && (!ii || !smRow(M.pages[pi][ii - 1], it))) {
    const tokens = M.byItem.get(pi + ':' + ii) || []
    if (!tokens.some(ti => M.own[ti])) return [{ ch: it.s === '\u2022' ? '-' : '+', at: 0, label: true }]
  }
  // Normalization expands ligatures, and one word can span several PDF items.
  let j = 0
  for (const ti of M.byItem.get(pi + ':' + ii) || []) {
    const t = M.toks[ti]
    for (let k = 0; k < t.li.length;) {
      const ch = String.fromCodePoint(t.w.codePointAt(k))
      if (t.li[k] === ii) {
        while (j < chars.length && !/[\p{L}\p{N}]/u.test(chars[j].ch)) j++
        if (chars[j]?.ch !== ch) return null
        Object.assign(chars[j++], { ti, k })
      }
      k += ch.length
    }
  }
  return chars
}

// A generated copy and a literal can own the same source word. Neither
// occurrence is a safe comment anchor, unlike two distinct literal repeats.
function pvAmbiguous(M, ti) {
  if (!M.duplicates) {
    M.duplicates = new Set()
    for (const words of M.byPos) {
      // Different words of one expansion share the offset of its #name.
      const seen = new Map()
      for (const [, i] of words) {
        const wi = M.own[i].wi
        if (seen.has(wi)) { M.duplicates.add(seen.get(wi)); M.duplicates.add(i) }
        else seen.set(wi, i)
      }
    }
  }
  // An out-of-flow match is a navigation hint, not proof of literal ownership.
  const owner = M.own[ti]
  return owner.p !== 1 || owner.dynamic || owner.ambiguous || M.duplicates.has(ti)
}

function pvRangeMatch(M, paper, a, b, first, last) {
  const anchor = paper[first], owner = M.own[anchor.ti], final = M.own[paper[last].ti]
  if (!owner || !final || final.si !== owner.si) return null
  const src = M.srcs[owner.si], word = src.words[owner.wi], pos = word.map[anchor.k]
  // Punctuation can be separated from a word by entire lines of markup.
  // The neighbouring words bound the search, not the printed character count.
  const prev = src.words[owner.wi - 1], nextWord = src.words[final.wi + 1]
  const lo = first <= a ? pos : prev?.note === word.note ? prev.raw : 0
  const hi = b <= last + 1 ? src.words[final.wi].map[paper[last].k] : nextWord?.note === word.note ? nextWord.raw : src.text.length

  // Compare the visible source at the owned letters, including punctuation
  // that smMap deliberately omits. Only normalize lines around this range.
  const visible = []
  let base = 0
  for (const line of srcViewOf(src.text).lines) {
    const next = base + line.raw.length + 1
    if (base > hi) break
    if (next >= lo) {
      const seg = word.note ? line.note : line
      if (seg?.expansion) {
        const at = base + line.raw.indexOf('#'), end = base + line.raw.trimEnd().length
        for (const c of pvRangeChars(seg.expansion)) visible.push({ ch: c.ch, at, end })
      } else if (seg) for (const c of pvRangeChars(seg.s)) {
        const at = seg.map[c.at]
        if (c.ch === '~' && line.raw[at] === '~' && line.raw[at - 1] !== '\\') continue
        // A synthesized symbol (e.g. #sym.alpha) points at a command, not a literal.
        const label = (c.ch === '-' || c.ch === '+') && /^\s*$/.test(line.raw.slice(0, at)) && /\s/.test(line.raw[at + 1])
        visible.push({ ch: seg.s[c.at] === line.raw[at] ? c.ch : null, at: base + at, label })
      }
    }
    base = next
  }
  let p = visible.findIndex(c => c.at === pos)
  if (p < 0) return null
  if (word.generated && anchor.k) return null
  for (let k = anchor.k; k > 0 && word.map[k - 1] === pos; k--) p++
  const shift = p - first
  let literal = false
  for (let i = Math.min(a, first); i < Math.max(b, last + 1); i++) {
    const c = paper[i], v = visible[i + shift]
    if (!v || c.ch !== v.ch || (c.label && !v.label)) return null
    if (c.ti == null) {
      if (/[\p{L}\p{N}]/u.test(c.ch)) return null // no sync token, e.g. display math
      continue
    }
    const o = M.own[c.ti]
    if (!o || M.toks[c.ti].link || pvAmbiguous(M, c.ti) || o.si !== owner.si || src.words[o.wi].map[c.k] !== v.at) return null
    if (!v.end && i >= a && i < b) literal = true
  }
  const start = visible[a + shift], end = visible[b - 1 + shift]
  if (start.end && visible[a + shift - 1]?.at === start.at) return null
  if (end.end && visible[b + shift]?.at === end.at) return null
  if (!literal && (start.end || end.end)) return null
  const from = start.at, to = end.end ?? srcAfter(src.text, end.at)
  return { src, from, to }
}

function pvRangeSpan(M, start, end) {
  const paper = []
  let a = 0, b = 0
  for (let pi = start.pi; pi <= end.pi; pi++) {
    const items = M.pages[pi]
    if (!items || (!items.length && !pvTextDone[pi])) return null
    const lo = pi === start.pi ? start.ii : 0, hi = pi === end.pi ? end.ii : items.length - 1
    for (let ii = lo; ii <= hi; ii++) {
      const chars = pvRangeItem(M, pi, ii)
      if (!chars) return null
      for (const c of chars) {
        if (c.ch === '-') {
          const t = M.toks[paper.at(-1)?.ti]
          if (t && t.pi === pi && t.li.at(-1) > ii) continue // automatic line-end hyphen
        }
        paper.push(c)
        if (pi === start.pi && ii === start.ii && c.at < start.offset) a++
        if (pi !== end.pi || ii !== end.ii || c.at < end.offset) b = paper.length
      }
    }
  }
  if (a >= b) return null
  if (paper[a].label) a++
  if (a >= b || paper[b - 1].label) return null
  let first = a, last = b - 1
  while (first < b && paper[first].ti == null) first++
  while (last >= a && paper[last].ti == null) last--
  if (first < b) return pvRangeMatch(M, paper, a, b, first, last)

  // Punctuation alone can still be pinned to an adjacent word on its row.
  const items = M.pages[start.pi]
  if (start.pi !== end.pi || paper.slice(a, b).some(c => /[\p{L}\p{N}]/u.test(c.ch))) return null
  if (start.ii && smRow(items[start.ii - 1], items[start.ii])) {
    const left = pvRangeItem(M, start.pi, start.ii - 1) || []
    paper.unshift(...left); a += left.length; b += left.length
  }
  if (items[end.ii + 1] && smRow(items[end.ii], items[end.ii + 1])) paper.push(...(pvRangeItem(M, end.pi, end.ii + 1) || []))
  for (let i = a - 1; i >= 0; i--) if (paper[i].ti != null) {
    const hit = pvRangeMatch(M, paper, a, b, i, i)
    if (hit) return hit
    break
  }
  for (let i = b; i < paper.length; i++) if (paper[i].ti != null) return pvRangeMatch(M, paper, a, b, i, i)
  return null
}

function pvSourceRange(start, end) { // PDF order, UTF-16 offsets, end exclusive on both sides
  if (pvTextDone.includes(false)) return null
  const textAt = p => {
    if (!p || !Number.isInteger(p.pi) || !Number.isInteger(p.ii) || !Number.isInteger(p.offset)) return null
    const text = pvTexts[p.pi]?.[p.ii]?.s
    return text != null && p.offset >= 0 && p.offset <= text.length ? text : null
  }
  const left = textAt(start), right = textAt(end)
  if (left == null || right == null || (start.pi - end.pi || start.ii - end.ii || start.offset - end.offset) >= 0) return null
  const hit = pvRangeSpan(smMap(), start, end)
  if (!hit) return null
  let { src, from, to } = hit
  // PDF line breaks and item gaps are not characters. Keep an explicitly
  // selected space at either edge when the source has that space too.
  if (/\s/.test(left[start.offset]) && /\s/.test(src.text[from - 1])) from--
  if (/\s/.test(right[end.offset - 1]) && /\s/.test(src.text[to])) to++
  return { key: src.key, from, to }
}
