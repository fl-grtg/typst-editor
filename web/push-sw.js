self.addEventListener('fetch', event => {
  const req = event.request, url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== self.location.origin) return
  const editor = req.mode === 'navigate' && url.pathname === '/'
  if (!editor && url.pathname !== '/vendor-cm.js' && !url.pathname.startsWith('/vendor/')) return
  // Always prefer a fresh deployment. Never serve cached API responses.
  event.respondWith(fetch(req).catch(async error => {
    const cached = await caches.match(editor ? '/' : req, { cacheName: 'typst-editor-shell' })
    if (!cached) throw error
    return cached
  }))
})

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
