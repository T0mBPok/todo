const CACHE = 'impulse-shell-v1'
const SHELL = '/'

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    const response = await fetch(SHELL, {cache:'reload'})
    if (!response.ok) throw Error('Cannot save application shell')
    const html = await response.clone().text()
    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"?#]+)"/g)].map(match => match[1])
    await cache.put(SHELL, response)
    await cache.addAll([...new Set(assets)])
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  // Account data and all API mutations stay in the application, never HTTP cache.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return
  if (event.request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE)
      try {
        const response = await fetch(event.request)
        if (response.ok) {
          // Cache the matching JS/CSS before switching the offline HTML version.
          const html = await response.clone().text()
          const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"?#]+)"/g)].map(match => match[1])
          try {
            await cache.addAll([...new Set(assets)])
            await cache.put(SHELL, response.clone())
          } catch { /* Keep the previous complete offline version. */ }
        }
        return response
      } catch { return (await cache.match(SHELL)) || Response.error() }
    })())
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE)
      const cached = await cache.match(event.request)
      if (cached) return cached
      const response = await fetch(event.request)
      if (response.ok) await cache.put(event.request,response.clone())
      return response
    })())
  }
})
