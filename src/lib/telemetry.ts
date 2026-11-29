// First-party analytics and error tracking. No cookies, no third-party
// scripts, no personal data: the server (supabase/functions/telemetry) also
// scrubs every report, so this file is a convenience, not the trust boundary.
//
// * Page views and a handful of product events (sign-up, workspace created…).
//   Skipped when the browser sends Do Not Track or Global Privacy Control.
// * Uncaught errors and unhandled promise rejections, plus React render errors
//   reported by the ErrorBoundary. Errors are deduplicated per page load.

import { supabaseUrl } from './supabase'

declare const __APP_RELEASE__: string

type EventName = 'page_view' | 'sign_up' | 'sign_in' | 'workspace_created' | 'app_download' | 'account_deleted'

const endpoint = supabaseUrl ? `${supabaseUrl}/functions/v1/telemetry` : ''
const enabled = import.meta.env.PROD && Boolean(endpoint) && typeof window !== 'undefined'
const release = typeof __APP_RELEASE__ === 'string' ? __APP_RELEASE__ : 'dev'

function optedOut(): boolean {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string }
  return nav.globalPrivacyControl === true || nav.doNotTrack === '1' || nav.msDoNotTrack === '1'
}

export function deviceClass(userAgent = navigator.userAgent, width = window.innerWidth): string {
  if (userAgent.includes('MelyqraPayApp')) {
    if (/Android/i.test(userAgent)) return 'app-android'
    if (/iPhone|iPad|iPod/i.test(userAgent)) return 'app-ios'
    return 'app-windows'
  }
  if (/iPad|Tablet/i.test(userAgent) || (/Android/i.test(userAgent) && !/Mobile/i.test(userAgent))) return 'tablet'
  if (/Mobi|iPhone|Android/i.test(userAgent) || width < 600) return 'mobile'
  return 'desktop'
}

function browserName(userAgent = navigator.userAgent): string {
  if (userAgent.includes('MelyqraPayApp')) return 'melyqra-app'
  if (/Edg\//.test(userAgent)) return 'edge'
  if (/OPR\//.test(userAgent)) return 'opera'
  if (/SamsungBrowser/.test(userAgent)) return 'samsung'
  if (/Firefox\//.test(userAgent)) return 'firefox'
  if (/Chrome\//.test(userAgent)) return 'chrome'
  if (/Safari\//.test(userAgent)) return 'safari'
  return 'other'
}

// Per-tab session id (sessionStorage, not a cookie); lets us count visits
// without identifying anyone. A fresh one is minted for every tab.
function sessionId(): string {
  try {
    const existing = sessionStorage.getItem('mly_sid')
    if (existing && /^[A-Za-z0-9_-]{8,40}$/.test(existing)) return existing
    const bytes = crypto.getRandomValues(new Uint8Array(12))
    const id = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    sessionStorage.setItem('mly_sid', id)
    return id
  } catch {
    return 'nostorage'
  }
}

function send(payload: Record<string, unknown>): void {
  if (!enabled) return
  try {
    // text/plain keeps this a "simple" request: no CORS preflight.
    void fetch(endpoint, { method: 'POST', body: JSON.stringify(payload), keepalive: true, credentials: 'omit', headers: { 'content-type': 'text/plain' } }).catch(() => {})
  } catch {
    // Telemetry must never break the app.
  }
}

export function track(event: EventName): void {
  if (!enabled || optedOut()) return
  const params = new URLSearchParams(window.location.search)
  send({
    type: 'event',
    event,
    path: window.location.pathname,
    referrer: event === 'page_view' ? document.referrer : '',
    utm_source: params.get('utm_source') ?? params.get('ref') ?? '',
    device: deviceClass(),
    session_id: sessionId(),
  })
}

let lastPath = ''
/** Record a page view when the SPA route changes (call from the router). */
export function trackPageView(path: string): void {
  if (path === lastPath) return
  lastPath = path
  track('page_view')
}

const reported = new Set<string>()
let budget = 10

export function reportError(kind: 'error' | 'unhandledrejection' | 'react', error: unknown, fallbackMessage = ''): void {
  if (!enabled || budget <= 0) return
  const err = error instanceof Error ? error : null
  const message = (err ? `${err.name}: ${err.message}` : String(error ?? fallbackMessage)).slice(0, 500)
  if (!message || reported.has(message)) return
  // Errors raised by browser extensions or cross-origin scripts carry no
  // useful information ("Script error.") and are not ours to fix.
  if (/^Script error\.?$/i.test(message) || /chrome-extension:|moz-extension:|safari-extension:/.test(err?.stack ?? '')) return
  reported.add(message)
  budget -= 1
  send({
    type: 'error',
    kind,
    message,
    stack: (err?.stack ?? '').slice(0, 4000),
    path: window.location.pathname,
    release,
    device: deviceClass(),
    browser: browserName(),
  })
}

export function installErrorTracking(): void {
  if (!enabled) return
  window.addEventListener('error', (event) => reportError('error', event.error ?? event.message, event.message))
  window.addEventListener('unhandledrejection', (event) => reportError('unhandledrejection', event.reason))
}
