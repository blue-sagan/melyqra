/* Melyqra Pay service worker.
 *
 * Deliberately small. It exists to make the portal installable, serve
 * fingerprinted static files instantly, and show an offline page when the
 * network is gone. It NEVER caches:
 *   - page navigations (HTML always comes from the network, so a deploy is live
 *     on the next load and no signed-in screen is ever replayed from cache),
 *   - anything cross-origin (Supabase Auth, Edge Functions, Realtime),
 *   - any non-GET request.
 * Payment data, balances and sessions therefore never touch Cache Storage.
 *
 * __MELYQRA_SW_VERSION__ is replaced at build time (vite.config.ts) with a hash
 * of the emitted bundle, so every deploy gets a fresh cache and old ones are
 * deleted on activate.
 */
const VERSION = '__MELYQRA_SW_VERSION__'
const CACHE_PREFIX = 'melyqra-static-'
const STATIC_CACHE = CACHE_PREFIX + VERSION
const OFFLINE_URL = '/offline.html'
const PRECACHE_URLS = [OFFLINE_URL, '/brand/melyqra-pay-logo-light.png', '/icons/favicon-32.png']
const MAX_STATIC_ENTRIES = 80
const STATIC_FILES = new Set(['/favicon.ico', '/apple-touch-icon.png', '/manifest.webmanifest', OFFLINE_URL])
const STATIC_DIRS = ['/assets/', '/brand/', '/icons/']

/**
 * Decide how a request is handled: 'navigate' (network, offline fallback),
 * 'static' (cache-first) or 'bypass' (browser default, never cached).
 */
function classify(request, origin) {
  if (request.method !== 'GET') return 'bypass'
  let url
  try { url = new URL(request.url) } catch { return 'bypass' }
  if (url.origin !== origin) return 'bypass'
  if (request.mode === 'navigate') return 'navigate'
  if (url.search) return 'bypass'
  if (STATIC_FILES.has(url.pathname)) return 'static'
  if (STATIC_DIRS.some((dir) => url.pathname.startsWith(dir))) return 'static'
  return 'bypass'
}

async function trimCache(cache, max) {
  const keys = await cache.keys()
  for (let i = 0; i < keys.length - max; i += 1) await cache.delete(keys[i])
}

async function cacheFirst(request) {
  const cache = await caches.open(STATIC_CACHE)
  const hit = await cache.match(request)
  if (hit) return hit
  const response = await fetch(request)
  if (response.ok && response.type === 'basic') {
    await cache.put(request, response.clone())
    trimCache(cache, MAX_STATIC_ENTRIES).catch(() => {})
  }
  return response
}

async function networkWithOfflineFallback(event) {
  try {
    const preloaded = await event.preloadResponse
    if (preloaded) return preloaded
    return await fetch(event.request)
  } catch {
    const offline = await caches.match(OFFLINE_URL)
    return offline ?? Response.error()
  }
}

if (typeof ServiceWorkerGlobalScope !== 'undefined' && self instanceof ServiceWorkerGlobalScope) {
  self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(STATIC_CACHE).then((cache) => cache.addAll(PRECACHE_URLS)).then(() => self.skipWaiting()))
  })

  self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
      const names = await caches.keys()
      await Promise.all(names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== STATIC_CACHE).map((name) => caches.delete(name)))
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable()
      await self.clients.claim()
    })())
  })

  self.addEventListener('fetch', (event) => {
    const kind = classify(event.request, self.location.origin)
    if (kind === 'navigate') event.respondWith(networkWithOfflineFallback(event))
    else if (kind === 'static') event.respondWith(cacheFirst(event.request))
  })
}
