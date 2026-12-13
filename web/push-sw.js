self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('Typst Editor', {
    body: self.navigator.language.startsWith('de') ? 'Neuer Eintrag im Posteingang' : 'New inbox item',
    icon: '/icon-192.png', tag: 'typst-inbox'
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil((async () => {
    const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const editor = tabs.find(tab => new URL(tab.url).pathname === '/')
    if (!editor) return self.clients.openWindow('/#inbox')
    await editor.focus()
    editor.postMessage('open-inbox')
  })())
})
