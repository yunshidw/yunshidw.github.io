/* 云拾 service worker — offline app shell only. API, audio and cover requests
 * are never cached here; audio can be very large and API responses are private. */
const VERSION = 'yunshi-v1.2.0'
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './config.js',
  './manifest.webmanifest',
  './guide.html',
  './js/app.js',
  './js/api.js',
  './js/player.js',
  './js/queue.js',
  './js/tags.js',
  './js/util.js',
  './js/files.js',
  './js/icons.js',
  './vendor/qrcode.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(VERSION)
      await cache.addAll(SHELL)
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key)))
      await self.clients.claim()
    })(),
  )
})

async function cacheFirst(request) {
  const cache = await caches.open(VERSION)
  const cached = await cache.match(request)
  if (cached) return cached
  const response = await fetch(request)
  if (response && response.ok) cache.put(request, response.clone())
  return response
}

async function networkFirst(request, cacheKey = request) {
  const cache = await caches.open(VERSION)
  try {
    const response = await fetch(request)
    if (response && response.ok) await cache.put(cacheKey, response.clone())
    return response
  } catch (error) {
    const cached = await cache.match(cacheKey)
    if (cached) return cached
    throw error
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  // Never intercept the API gateway, even when it is same-origin.
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return
  // Any path containing /api/ (sub-path deployments) is also left alone.
  if (/\/api\//.test(url.pathname)) return

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request)
          if (response && response.ok) {
            const cache = await caches.open(VERSION)
            await cache.put('./index.html', response.clone())
          }
          return response
        } catch {
          const cache = await caches.open(VERSION)
          return (await cache.match('./index.html')) || (await cache.match('./')) || Response.error()
        }
      })(),
    )
    return
  }

  if (/\/icons\//.test(url.pathname) || /\/vendor\//.test(url.pathname)) {
    event.respondWith(cacheFirst(request))
    return
  }

  event.respondWith(networkFirst(request))
})
