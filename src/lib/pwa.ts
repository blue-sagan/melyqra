// Registers public/sw.js in production builds only. The dev server never gets a
// service worker, so Vite HMR is unaffected.
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  const secure = window.location.protocol === 'https:' || window.location.hostname === 'localhost'
  if (!secure) return
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Non-fatal: the portal works without the service worker.
    })
  })
}
