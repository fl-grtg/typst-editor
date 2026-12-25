// --- Unsent drafts: typing the server never got outlives its Yjs room in localStorage ---
const DRAFT_KEEP_MS = 30 * 86400000
const mainDraftKey = id => 'typst-pending-' + id
const TEXT_MAX = 1000000, BIB_MAX = 2000000 // bytes of UTF-8, MAX_TXT and MAX_BIB_TXT in backend/constants.py: the server closes a room that would grow past them
const roomMax = path => /\.bib$/i.test(path || '') ? BIB_MAX : TEXT_MAX
function roomFits(yt, path) {
  const s = yt.toString()
  return s.length * 3 <= roomMax(path) || new TextEncoder().encode(s).length <= roomMax(path)
}
function roomUnsent(pp, yt, path) { // a dropped network leaves the socket "connected" until it times out
  return navigator.onLine === false || !pp?.wsconnected || !pp.synced || pp.ws?.bufferedAmount > 0 || !roomFits(yt, path)
}
function readDraft(key) { // null: none, expired, or typed by somebody else in this browser
  try {
    const d = JSON.parse(localStorage.getItem(key))
    if (typeof d?.c !== 'string' || (d.user && d.user !== user)) return null
    if (Date.now() - d.t < DRAFT_KEEP_MS) return d
    localStorage.removeItem(key)
  } catch (e) {}
  return null
}
function dropDraft(key, text) { // saved: forget the draft, unless it holds something else
  if (readDraft(key)?.c === text) try { localStorage.removeItem(key) } catch (e) {}
}
addEventListener('online', () => { // that old socket may be dead: sync again instead of waiting for its timeout
  for (const pp of [mainEdited && prov, fileLive?.edited && fileLive.prov]) if (pp?.wsconnected) { pp.disconnect(); pp.connect() }
})
function draftBytes(d) { return Uint8Array.from(atob(d.update), c => c.charCodeAt(0)) }
function mergeable(yd, d) { // a file recreated at the same path has another history: merging would show both texts
  if (!d?.update) return false
  try {
    const draft = new Y.Doc()
    Y.applyUpdate(draft, draftBytes(d))
    const [room, own] = [yd, draft].map(x => Y.decodeStateVector(Y.encodeStateVector(x)))
    return !room.size || [...own.keys()].some(k => room.has(k))
  } catch (e) { return false }
}
function withDraft(yd, d) { // the room with the draft merged in, on a copy
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(yd))
  Y.applyUpdate(copy, draftBytes(d))
  return copy
}
function stashRoom(key, yd, yt) { // false: could not be stored. An older draft still waiting there is merged, not replaced
  const old = readDraft(key), doc = mergeable(yd, old) ? withDraft(yd, old) : yd
  const d = { t: Date.now(), user, c: doc === yd ? yt.toString() : doc.getText('typst').toString() }
  try { localStorage.setItem(key, JSON.stringify({ ...d, update: bytesToBase64(Y.encodeStateAsUpdate(doc)) })); return true }
  catch (e) { return lsSet(key, JSON.stringify(d)) } // full: the text alone is much smaller
}
function stashMain() {
  if (!docId || !ytext || openedTrashed || !mainEdited || !roomUnsent(prov, ytext)) return true
  return stashRoom(mainDraftKey(docId), ydoc, ytext)
}
function stashRooms() { return stashMain() && stashFileLive(fileLive) } // before leaving: false = stay, the text exists only here
function draftFor(key, yd, yt) { // the draft if it holds anything this synced room lacks
  const d = readDraft(key)
  if (!d) return null
  if (!mergeable(yd, d)) delete d.update // the text alone replaces, as an editor edit
  if ((d.update ? withDraft(yd, d).getText('typst').toString() : d.c) !== yt.toString()) return d
  try { localStorage.removeItem(key) } catch (e) {}
  return null
}
