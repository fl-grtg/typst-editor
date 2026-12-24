function pushSettings() {
  const section = el('div', 'sec'), row = el('div', 'row settingRow')
  const label = el('label', null, t('push.title')), toggle = el('input', 'settingSwitch')
  toggle.type = 'checkbox'; toggle.setAttribute('role', 'switch'); toggle.disabled = true
  label.htmlFor = toggle.id = 'pushSet'
  row.append(label, toggle); section.append(row)
  if (!window.isSecureContext || !navigator.serviceWorker || !window.PushManager || !window.Notification) {
    toggle.setAttribute('aria-describedby', 'pushHelpCard')
    return section
  }
  const hint = el('div', 'val', t('push.hint'))
  hint.id = 'pushHint'; hint.setAttribute('aria-live', 'polite'); toggle.setAttribute('aria-describedby', hint.id)
  section.append(hint)
  const url = '/api/notifications/push'
  async function refresh() {
    const status = await api('GET', url)
    const reg = await navigator.serviceWorker.getRegistration('/')
    const sub = await reg?.pushManager.getSubscription()
    toggle.checked = !!sub && sub.endpoint === status.endpoint
    const blocked = Notification.permission === 'denied'
    toggle.disabled = blocked && !toggle.checked
    hint.textContent = blocked ? t('push.blocked') : t('push.hint')
    toggle.onchange = async () => {
      toggle.disabled = true
      try {
        if (toggle.checked) {
          if (await Notification.requestPermission() !== 'granted') throw new Error()
          await navigator.serviceWorker.register('/push-sw.js')
          const worker = await navigator.serviceWorker.ready
          const key = Uint8Array.from(atob(status.key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
          const subscription = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
          await api('PUT', url, { endpoint: subscription.endpoint })
        } else {
          await api('DELETE', url)
          await sub.unsubscribe()
        }
      } catch (e) { toast(Notification.permission === 'denied' ? t('push.blocked') : t('push.failed')) }
      refresh().catch(failed)
    }
  }
  function failed() { hint.textContent = t('push.failed'); toggle.disabled = true }
  refresh().catch(failed)
  return section
}

navigator.serviceWorker?.addEventListener('message', e => {
  if (e.data === 'open-inbox' && user && $('inboxPop').style.display === 'none') $('inboxBtn').click()
})
