// --- The phone as remote of a presentation ---
// The link holds no secret: it opens the app, and only the account that presents sees and steers its talk
// (backend/routers/talks.py). News travels over the event stream every signed-in page already has.
const REMOTE_MARK = 'typst_remote' // keeps the wish through a sign-in at another site
const REMOTE_BEAT = 30_000, REMOTE_POLL = 5000 // the presenter's sign of life; the phone's look in case an event got lost
let remoteId = '', remoteOn = false, remoteBusy = false, remoteAgain = false, remoteT = 0, remoteBeatT = 0
let remotePicOf = null, remotePic = '' // [pdf, page] of the picture
let remoteCardBox = null
let phone = null // { box, parts, state, got, tick, poll } on the phone
if (new URLSearchParams(location.search).has('remote')) try { sessionStorage.setItem(REMOTE_MARK, '1') } catch (e) {}

let wakeLock = null
async function stayAwake(on) { // a talk without touching the device must not end in a dark screen
  try {
    if (on && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock?.request('screen')
    else if (!on) { await wakeLock?.release(); wakeLock = null }
  } catch (e) {} // low battery or no permission
}

// Presenter's side
const remoteLink = () => location.origin + '/?remote'
function remoteCard() {
  const card = el('div', 'talkCard'), link = el('div', 'rmLink'), copy = el('button', '', t('common.copy')), state = el('p', 'rmState')
  card.id = 'presentLink'
  card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', t('presentation.remote'))
  card.tabIndex = -1
  const rows = qrCode(remoteLink())
  card.append(el('h2', '', t('presentation.remote')))
  if (rows) { const code = el('div', 'rmCode'); code.innerHTML = qrSvg(rows); card.append(code) }
  copy.type = 'button'
  copy.onclick = async () => { try { await navigator.clipboard.writeText(remoteLink()); toast(t('common.copied')) } catch (e) { toast(remoteLink()) } }
  link.append(el('code', '', remoteLink().replace(/^https?:\/\//, '')), copy)
  state.setAttribute('role', 'status')
  card.append(el('p', '', t('presentation.remoteHow', { user })), link, state)
  remoteCardBox = card
  if (!remoteId) {
    remoteId = [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('')
    remoteBeatT = setInterval(remotePush, REMOTE_BEAT)
    remoteSend(true)
    if (!sideES) watchSidebar() // its commands come over this stream
  }
  remotePaint()
  return card
}
function remotePaint() {
  const state = remoteCardBox?.querySelector('.rmState')
  if (!state) return
  state.textContent = t(remoteOn ? 'presentation.remoteOn' : 'presentation.remoteWait')
  state.classList.toggle('on', remoteOn)
}
const remoteDrop = id => fetch('/api/talk/' + id, { method: 'DELETE', keepalive: true }).catch(() => {})
function remoteStop() { // the talk ended, or another tab of this account presents now
  if (!remoteId) return
  clearInterval(remoteBeatT); clearTimeout(remoteT)
  remoteDrop(remoteId)
  remoteId = ''; remoteOn = false; remotePicOf = null
}
addEventListener('pagehide', remoteStop)
function remotePush() { // several changes in a row are one message
  if (!remoteId) return
  clearTimeout(remoteT)
  remoteT = setTimeout(remoteSend, 80)
}
async function remotePicture(k) {
  if (k >= window.Present.pages()) return ''
  if (remotePicOf?.[0] === oldPdf && remotePicOf[1] === k) return remotePic
  const pdf = oldPdf, from = await window.Present.canvas(k)
  if (!from) return ''
  const c = document.createElement('canvas')
  c.width = 640; c.height = Math.round(640 * from.height / from.width)
  const ctx = c.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(from, 0, 0, c.width, c.height)
  remotePic = c.toDataURL('image/jpeg', .8)
  if (remotePic.length > 390_000) remotePic = c.toDataURL('image/jpeg', .4)
  if (remotePic.length > 390_000) remotePic = '' // noise over the whole slide: the phone does without
  remotePicOf = [pdf, k]
  return remotePic
}
async function remoteSend(start) {
  if (!remoteId) return
  if (remoteBusy) { remoteAgain = true; return }
  remoteBusy = true
  const P = window.Present, id = remoteId, drawing = remotePicture(P.page())
  try {
    const picture = await Promise.race([drawing, sleep(200)]) // a slide still being drawn must not hold up its number and notes
    if (picture === undefined) drawing.then(remotePush, () => {})
    if (id !== remoteId || !P.isOn()) return
    const at = P.where()
    await api('PUT', '/api/talk', { id, doc_id: docId, start: start === true, title: docTitle.slice(0, 100), slide: at.slide, slides: at.slides, step: at.step, steps: at.steps,
      notes: P.notes().slice(0, 20_000), next: picture || '', next_step: at.step < at.steps, screen: P.blank(), clock_ms: Math.round(P.clock()), running: P.running() })
    if (id !== remoteId) remoteDrop(id) // ended while this was on its way: it must not come back on the phone
  } catch (e) {
    if (id === remoteId && e.status === 409) { remoteStop(); toast(t('presentation.remoteTaken')) }
    else if (start === true) { remoteStop(); P.closeLayer(); toast(e.message) }
    else if (id === remoteId) { clearTimeout(remoteT); remoteT = setTimeout(remoteSend, 2000) }
  } finally {
    remoteBusy = false
    if (remoteAgain) { remoteAgain = false; remotePush() }
  }
}
function remoteCommand(data) { // from the event stream: <talk>.<command>
  const [id, command] = String(data).split('.'), P = window.Present
  if (!remoteId || id !== remoteId || !P.isOn()) return
  if (command === 'next' || command === 'prev') P.go(P.page() - 1 + (command === 'next' ? 1 : -1))
  else if (command === 'black') P.blank('black')
  else if (command === 'hello' && !remoteOn) {
    remoteOn = true
    remotePaint()
    if (P.layer() === remoteCardBox) { P.closeLayer(); toast(t('presentation.remoteOn')) }
  }
}

// The phone's side
function remoteBoot() { // true: this page is the remote, it opens no document
  let asked = new URLSearchParams(location.search).has('remote')
  try { asked ||= sessionStorage.getItem(REMOTE_MARK) === '1'; sessionStorage.removeItem(REMOTE_MARK) } catch (e) {}
  if (!asked) return false
  if (!location.search.includes('remote')) history.replaceState(null, '', '/?remote') // a reload stays the remote
  if (!phone) phoneOpen()
  return true
}
function phoneOpen() {
  const box = el('main'), top = el('div', 'rpTop'), foot = el('div', 'rpFoot')
  box.id = 'remote'
  const place = el('b', 'rpPlace'), day = el('time'), run = el('span', 'rpRun'), leave = talkButton('exit', () => { location.href = '/' })
  leave.title = t('common.close'); leave.setAttribute('aria-label', leave.title)
  top.append(place, day, run, leave)
  const head = el('h2'), pic = el('img', 'rpPic'), notes = el('div', 'rpNotes'), wait = el('p', 'rpWait')
  pic.alt = ''
  notes.tabIndex = 0; notes.setAttribute('role', 'region'); notes.setAttribute('aria-label', t('presentation.notes'))
  wait.setAttribute('role', 'status')
  const button = (id, cls, text, command) => {
    const b = el('button', cls, text)
    b.id = id; b.type = 'button'
    b.onclick = () => phoneSend(command)
    return b
  }
  const black = button('remoteBlack', 'rpBlack', t('presentation.black'), 'black')
  foot.append(black, button('remoteBack', 'rpBack', t('presentation.back'), 'prev'), button('remoteNext', 'rpNext', t('presentation.forward'), 'next'))
  box.append(top, wait, head, pic, notes, foot)
  document.body.append(box)
  document.title = t('presentation.remote')
  phone = { box, parts: { place, day, run, head, pic, notes, wait, black }, state: null, got: 0 }
  phone.tick = setInterval(phoneClock, 500)
  phone.poll = setInterval(phoneLoad, REMOTE_POLL)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { phoneLoad(); stayAwake(true) } })
  stayAwake(true)
  phoneLoad()
}
let phoneSeq = 0
async function phoneLoad() {
  if (!phone || document.visibilityState === 'hidden') return
  const n = ++phoneSeq, before = phone.state?.id
  let state = null
  try { state = await api('GET', '/api/talk') } catch (e) {
    if (n !== phoneSeq) return
    if (e.status === 401) { location.reload(); return } // signed out meanwhile
    if (e.status !== 404 && e.status !== 410) { phone.box.dataset.lost = '1'; phonePaint(); return } // no connection: keep what is there
  }
  if (n !== phoneSeq) return // a newer answer is on its way
  delete phone.box.dataset.lost
  phone.state = state; phone.got = Date.now() - (state?.age_ms || 0)
  phonePaint()
  if (state && state.id !== before) phoneSend('hello')
}
async function phoneSend(command) {
  if (!phone.state) return
  try { await api('POST', '/api/talk/command', { id: phone.state.id, command }) } catch (e) { phoneLoad(); if (command !== 'hello') toast(e.message) }
}
function phoneClock() {
  const s = phone.state, { day, run } = phone.parts
  day.textContent = clockDay(new Date())
  run.textContent = s ? clockText(s.clock_ms + (s.running ? Date.now() - phone.got : 0)) : ''
}
function phonePaint() {
  const s = phone.state, { place, head, pic, notes, wait, black } = phone.parts
  phone.box.classList.toggle('idle', !s)
  wait.textContent = phone.box.dataset.lost ? t('presentation.remoteLost') : s ? '' : t('presentation.remoteNone', { user })
  phoneClock()
  if (!s) { place.textContent = ''; return }
  place.textContent = s.slide + ' / ' + s.slides + (s.steps > 1 ? ' · ' + t('presentation.step', { n: s.step, all: s.steps }) : '')
  const end = s.slide === s.slides && s.step === s.steps
  head.textContent = t(end ? 'presentation.end' : s.next_step ? 'presentation.nextStep' : 'presentation.nextSlide')
  pic.hidden = !s.next
  if (s.next && pic.getAttribute('src') !== s.next) pic.src = s.next
  if (notes.textContent !== s.notes) { notes.textContent = s.notes; notes.scrollTop = 0 }
  black.setAttribute('aria-pressed', String(s.screen === 'black'))
}
