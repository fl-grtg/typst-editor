// Only public assets go in the service worker cache. The one opt-in document
// copy uses the same IndexedDB store as local proposal drafts.
const OFFLINE_KEY = 'offline-copy'
if (window.isSecureContext && navigator.serviceWorker && window.caches) window.saveOfflineCopy = async () => {
  const room = ydoc
  const ready = () => room && room === ydoc && prov?.synced && !activeFile && !window.changeSession && !window.suggestionDraft && pvPaperMatches()
  if (!ready()) return toast(t('preview.stillLoading'))
  if (!await ask(t('offline.confirm'), { noInput: true, ok: t('offline.save') })) return
  try {
    toast(t('docs.saving'))
    await navigator.serviceWorker.register('/push-sw.js')
    await navigator.serviceWorker.ready
    const shell = await caches.open('typst-editor-shell')
    await shell.addAll(['/', '/vendor-cm.js?v=13', ...JSON.parse('@@offline-assets@@')])
    if (!ready()) return toast(t('preview.stillLoading'))
    await packageDraft('put', OFFLINE_KEY, {
      user, id: docId, title: docTitle, role: docRole, project_id: docProject, folder: docFolder,
      update: Y.encodeStateAsUpdate(room), files: lastFiles, cache: fileCache, readonly: docResReadonly,
      fonts: serverFonts, fontBytes: serverFontBytes, comments: threads,
    })
    toast(t('offline.ready'))
  } catch (e) { toast(t('projects.draftStorageFailed')) }
}

async function offerOfflineCopy() {
  const copy = await packageDraft('get', OFFLINE_KEY).catch(() => null)
  const login = $('login')
  if (!copy || !login || user) return
  const open = el('button', 'primary', t('offline.open'))
  open.type = 'button'
  login.append(open)
  open.onclick = async () => {
    if (user) return
    login.remove()
    user = copy.user
    $('app').classList.add('on')
    cm.measure(); paintMe()
    await openDoc(copy.id, { copy })
    if (navigator.onLine && window.offlineCopy) await resumeEditing()
  }
}

async function resumeOfflineCopy() {
  const room = prov
  if (!room) { location.reload(); return false }
  try {
    const me = await api('GET', '/api/me')
    if (me.user !== user) throw new Error()
    const d = await api('GET', `/api/docs/${docId}`)
    if (d.trashed || d.role !== docRole || d.project_id !== docProject) throw new Error()
    if (room !== prov || !window.offlineCopy) return false
    window.offlineCopy = false
    room.connect()
    updOff()
    watchSidebar()
    sidebar().catch(() => {})
    loadServerFonts()
    loadMembers()
    loadComments().catch(() => {})
    return true
  } catch (e) {
    if (room === prov) toast(t('docs.offlineRetry'), resumeEditing)
    return false
  }
}
