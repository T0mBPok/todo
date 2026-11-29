const CACHE = 'impulse-shell-v1'
const SHELL = '/'

async function refreshShell(request, cache) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(),8000)
  try {
    const response = await fetch(request,{signal:controller.signal})
    if (response.ok) {
      // Keep HTML and its matching immutable assets together for offline starts.
      const html = await response.clone().text()
      const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"?#]+)"/g)].map(match => match[1])
      try {
        await cache.addAll([...new Set(assets)])
        await cache.put(SHELL,response.clone())
      } catch { /* Keep the previous complete offline version. */ }
    }
    return response
  } finally { clearTimeout(timeout) }
}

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
      const saved = await cache.match(SHELL)
      if (saved) {
        // Register the work while the fetch event is alive; rendering never awaits it.
        return saved
      }
      try { return await refreshShell(event.request,cache) }
      catch { return Response.error() }
    })())
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE)
      if (await cache.match(SHELL)) {
        try { await refreshShell(event.request,cache) } catch { /* Stay with the saved shell. */ }
      }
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
