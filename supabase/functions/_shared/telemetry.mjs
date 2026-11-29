// First-party product analytics and browser error tracking.
//
// Privacy rules enforced here (the browser is not trusted to follow them):
//   * no cookies, no IP addresses stored, no user ids, no emails;
//   * paths lose their query string and fragment (auth tokens live there) and
//     long opaque path segments are replaced with ':id';
//   * free text (error messages, stacks) is scrubbed of anything that looks
//     like an email, phone number, JWT, API key or long token;
//   * a per-visitor (hashed IP, never stored) rate limit blocks abuse.

const EVENT_NAME = /^[a-z][a-z0-9_]{1,39}$/
const SESSION_ID = /^[A-Za-z0-9_-]{8,40}$/
const DEVICES = new Set(['mobile', 'tablet', 'desktop', 'app-android', 'app-ios', 'app-windows'])
const ERROR_KINDS = new Set(['error', 'unhandledrejection', 'react'])
// Events the site actually sends; anything else is dropped.
export const ALLOWED_EVENTS = new Set(['page_view', 'sign_up', 'sign_in', 'workspace_created', 'app_download', 'account_deleted'])

const SCRUBBERS = [
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[jwt]'],
  [/\b(?:mly|sb|sk|pk|rk)_[A-Za-z0-9_-]{8,}/g, '[key]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
  [/(?:\+?254|\b0)[17]\d{8}\b/g, '[phone]'],
  [/\b[A-Fa-f0-9]{32,}\b/g, '[hex]'],
  [/\b[A-Za-z0-9_-]{40,}\b/g, '[token]'],
]

/** Remove personal data and secrets from free text. */
export function scrubText(value, max) {
  if (typeof value !== 'string') return ''
  let text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
  for (const [pattern, replacement] of SCRUBBERS) text = text.replace(pattern, replacement)
  return text.slice(0, max)
}

/** Path only, no query or fragment; ids and tokens collapsed to ':id'. */
export function cleanPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/')) return null
  const path = value.split(/[?#]/)[0]
  const segments = path.split('/').map((segment) => {
    if (segment === '') return segment
    if (segment.length > 24 || /\d{4,}/.test(segment) || /^[0-9a-f-]{16,}$/i.test(segment)) return ':id'
    return /^[A-Za-z0-9._~-]+$/.test(segment) ? segment : ':id'
  })
  const cleaned = segments.join('/') || '/'
  return cleaned.slice(0, 200)
}

function cleanHost(value) {
  if (typeof value !== 'string' || value === '') return null
  try {
    const host = new URL(value).hostname.toLowerCase()
    return /^[a-z0-9.-]{1,120}$/.test(host) ? host : null
  } catch {
    return null
  }
}

function cleanShort(value, max) {
  if (typeof value !== 'string') return null
  const text = value.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, max)
  return text || null
}

/** @returns {object|null} a row for analytics_events, or null when invalid */
export function sanitizeEvent(input, ownHost) {
  if (!input || typeof input !== 'object') return null
  const event = typeof input.event === 'string' ? input.event : ''
  if (!EVENT_NAME.test(event) || !ALLOWED_EVENTS.has(event)) return null
  const path = cleanPath(input.path)
  if (!path) return null
  if (typeof input.session_id !== 'string' || !SESSION_ID.test(input.session_id)) return null
  const device = DEVICES.has(input.device) ? input.device : 'desktop'
  let referrerHost = cleanHost(input.referrer)
  if (referrerHost && ownHost && referrerHost === ownHost) referrerHost = null
  return { event, path, referrer_host: referrerHost, utm_source: cleanShort(input.utm_source, 60), device, session_id: input.session_id }
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** @returns {Promise<object|null>} a row for client_errors, or null when invalid */
export async function sanitizeError(input) {
  if (!input || typeof input !== 'object') return null
  const kind = ERROR_KINDS.has(input.kind) ? input.kind : 'error'
  const message = scrubText(input.message, 500).trim()
  if (!message) return null
  const stack = scrubText(input.stack, 4000).trim() || null
  const path = cleanPath(input.path) ?? '/'
  const release = cleanShort(input.release, 40)
  const device = DEVICES.has(input.device) ? input.device : 'desktop'
  const browser = cleanShort(input.browser, 60)
  // Group by message shape + first stack frame (numbers normalised).
  const firstFrame = (stack ?? '').split('\n').find((line) => /at |@/.test(line)) ?? ''
  const shape = `${kind}|${message.replace(/\d+/g, '0')}|${firstFrame.replace(/:\d+(:\d+)?/g, '').trim()}`
  const fingerprint = (await sha256Hex(shape)).slice(0, 32)
  return { fingerprint, kind, message, stack, path, release, device, browser }
}

const NIL_UUID = '00000000-0000-0000-0000-000000000000'
const MAX_BODY = 8192

/**
 * @param {{
 *   allowedOrigins: () => string[],
 *   insertEvent: (row: object) => Promise<void>,
 *   insertError: (row: object) => Promise<void>,
 *   rateLimit: (bucketKey: string, limit: number, windowSeconds: number) => Promise<boolean>,
 *   salt: () => string,
 * }} deps
 */
export function createTelemetryHandler({ allowedOrigins, insertEvent, insertError, rateLimit, salt }) {
  return async function handle(request) {
    const origins = allowedOrigins()
    const origin = request.headers.get('origin')
    const allowOrigin = origin && origins.includes(origin) ? origin : null
    const headers = { 'cache-control': 'no-store', vary: 'Origin' }
    if (allowOrigin) headers['access-control-allow-origin'] = allowOrigin

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...headers, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } })
    }
    if (request.method !== 'POST') return new Response(null, { status: 405, headers })
    // Only our own site may report (stops third parties polluting the data).
    if (!allowOrigin) return new Response(null, { status: 403, headers })

    const length = Number(request.headers.get('content-length') ?? '0')
    if (length > MAX_BODY) return new Response(null, { status: 413, headers })
    let body
    try {
      const text = await request.text()
      if (text.length > MAX_BODY) return new Response(null, { status: 413, headers })
      body = JSON.parse(text)
    } catch {
      return new Response(null, { status: 400, headers })
    }

    const ip = (request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for') ?? '').split(',')[0].trim()
    const visitor = (await sha256Hex(`${salt()}|${ip}`)).slice(0, 24)
    const type = body?.type === 'error' ? 'error' : 'event'
    const allowed = await rateLimit(`telemetry_${type}:${visitor}`, type === 'error' ? 30 : 120, 600).catch(() => false)
    if (!allowed) return new Response(null, { status: 429, headers })

    try {
      if (type === 'error') {
        const row = await sanitizeError(body)
        if (!row) return new Response(null, { status: 422, headers })
        await insertError(row)
      } else {
        const ownHost = origin ? new URL(origin).hostname : null
        const row = sanitizeEvent(body, ownHost)
        if (!row) return new Response(null, { status: 422, headers })
        await insertEvent(row)
      }
    } catch {
      return new Response(null, { status: 503, headers })
    }
    return new Response(null, { status: 204, headers })
  }
}

export { NIL_UUID }
