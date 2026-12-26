// --- QR code of a short text (byte mode, error correction M, versions 1-10): for the link of the phone remote ---
const QR_WORDS = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346] // code words per version, data and correction
const QR_EC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26] // correction words per block
const QR_BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5]
const QR_ALIGN = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]]
const QR_MASKS = [(x, y) => (x + y) % 2, (x, y) => y % 2, x => x % 3, (x, y) => (x + y) % 3, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2,
  (x, y) => x * y % 2 + x * y % 3, (x, y) => (x * y % 2 + x * y % 3) % 2, (x, y) => ((x + y) % 2 + x * y % 3) % 2] // 0 = flip

function qrMul(a, b) { // in GF(256)
  let z = 0
  for (let i = 7; i >= 0; i--) z = (z << 1) ^ ((z >>> 7) * 0x11d) ^ (((b >>> i) & 1) * a)
  return z
}
function qrCorrection(data, n) { // Reed-Solomon remainder
  const gen = Array(n).fill(0)
  gen[n - 1] = 1
  for (let i = 0, root = 1; i < n; i++, root = qrMul(root, 2)) for (let j = 0; j < n; j++) gen[j] = qrMul(gen[j], root) ^ (gen[j + 1] || 0)
  const out = Array(n).fill(0)
  for (const b of data) {
    const f = b ^ out.shift()
    out.push(0)
    gen.forEach((g, i) => { out[i] ^= qrMul(g, f) })
  }
  return out
}
function qrWords(bytes, v) { // data and correction words, blocks interleaved
  const blocks = QR_BLOCKS[v], ec = QR_EC[v], room = QR_WORDS[v] - blocks * ec, bits = []
  const put = (value, n) => { for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1) }
  put(4, 4); put(bytes.length, v < 10 ? 8 : 16)
  for (const b of bytes) put(b, 8)
  put(0, Math.min(4, room * 8 - bits.length))
  while (bits.length % 8) bits.push(0)
  const data = []
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2))
  for (let pad = 0xec; data.length < room; pad ^= 0xec ^ 0x11) data.push(pad)
  const short = Math.floor(room / blocks), long = room % blocks, parts = []
  for (let b = 0, at = 0; b < blocks; b++) {
    const part = data.slice(at, at += short + (b >= blocks - long ? 1 : 0))
    parts.push({ part, fix: qrCorrection(part, ec) })
  }
  const out = []
  for (let i = 0; i <= short; i++) for (const { part } of parts) if (i < part.length) out.push(part[i])
  for (let i = 0; i < ec; i++) for (const { fix } of parts) out.push(fix[i])
  return out
}
function qrPenalty(m) { // long runs, 2x2 squares and an uneven share of dark are harder to scan
  const n = m.length
  let sum = 0, dark = 0
  for (let y = 0; y < n; y++) {
    let row = 0, col = 0
    for (let x = 0; x < n; x++) {
      dark += m[y][x]
      row = x && m[y][x] === m[y][x - 1] ? row + 1 : 1
      col = x && m[x][y] === m[x - 1][y] ? col + 1 : 1
      for (const run of [row, col]) sum += run === 5 ? 3 : run > 5 ? 1 : 0
      if (x && y && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x] && m[y][x] === m[y - 1][x - 1]) sum += 3
    }
  }
  return sum + Math.floor(Math.abs(dark / (n * n) - .5) * 20) * 10
}
function qrCode(text) { // rows of 0/1 (1 = dark), or null when the text is too long
  const bytes = new TextEncoder().encode(text)
  let v = 1
  while (v <= 10 && bytes.length + (v < 10 ? 2 : 3) > QR_WORDS[v] - QR_BLOCKS[v] * QR_EC[v]) v++
  if (v > 10) return null
  const n = 17 + 4 * v, m = Array.from({ length: n }, () => Array(n).fill(0)), fixed = Array.from({ length: n }, () => Array(n).fill(false))
  const set = (x, y, on) => { if (x >= 0 && y >= 0 && x < n && y < n) { m[y][x] = on ? 1 : 0; fixed[y][x] = true } }
  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0) }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
    for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) { const d = Math.max(Math.abs(x), Math.abs(y)); set(cx + x, cy + y, d !== 2 && d !== 4) }
  }
  const mid = QR_ALIGN[v], end = mid.at(-1)
  for (const cy of mid) for (const cx of mid) {
    if ((cx === 6 && (cy === 6 || cy === end)) || (cy === 6 && cx === end)) continue // a finder pattern is there
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(cx + x, cy + y, Math.max(Math.abs(x), Math.abs(y)) !== 1)
  }
  const format = mask => { // level M is 00
    let rem = mask
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
    const bits = ((mask << 10) | rem) ^ 0x5412, bit = i => (bits >>> i) & 1
    for (let i = 0; i < 6; i++) { set(8, i, bit(i)); set(14 - i - 9, 8, bit(i + 9)) }
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8))
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i))
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i))
    set(8, n - 8, 1)
  }
  format(0)
  if (v >= 7) {
    let rem = v
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
    const bits = (v << 12) | rem
    for (let i = 0; i < 18; i++) { const a = n - 11 + i % 3, b = Math.floor(i / 3), on = (bits >>> i) & 1; set(a, b, on); set(b, a, on) }
  }
  const words = qrWords(bytes, v)
  let i = 0
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let k = 0; k < n; k++) for (const x of [right, right - 1]) {
      const y = ((right + 1) & 2) === 0 ? n - 1 - k : k
      if (!fixed[y][x] && i < words.length * 8) { m[y][x] = (words[i >>> 3] >>> (7 - (i & 7))) & 1; i++ }
    }
  }
  const flip = mask => { for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fixed[y][x] && QR_MASKS[mask](x, y) === 0) m[y][x] ^= 1 }
  let best = 0, least = Infinity
  for (let mask = 0; mask < 8; mask++) {
    flip(mask); format(mask)
    const sum = qrPenalty(m)
    if (sum < least) { least = sum; best = mask }
    flip(mask)
  }
  flip(best); format(best)
  return m
}
function qrSvg(rows) { // with the quiet zone of 4 modules
  const n = rows.length + 8, path = rows.flatMap((row, y) => row.map((on, x) => on ? `M${x + 4} ${y + 4}h1v1h-1z` : '')).join('')
  return `<svg viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges" aria-hidden="true"><path fill="#fff" d="M0 0h${n}v${n}H0z"/><path fill="#000" d="${path}"/></svg>`
}
