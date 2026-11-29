// Checks the connection, then opens the live Melyqra Pay dashboard in this
// window. Shows a retry screen when offline instead of a blank error page.
const APP_URL = 'https://melyqra.melyqratech.site/app'
const PROBE = 'https://melyqra.melyqratech.site/robots.txt'

function show(offline) {
  document.getElementById('loading').hidden = offline
  document.getElementById('offline').hidden = !offline
}

async function connect() {
  show(false)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12000)
  try {
    await fetch(`${PROBE}?t=${Date.now()}`, { mode: 'no-cors', cache: 'no-store', signal: controller.signal })
    window.location.replace(APP_URL)
  } catch {
    show(true)
  } finally {
    clearTimeout(timer)
  }
}

document.getElementById('retry').addEventListener('click', connect)
window.addEventListener('online', connect)
connect()
