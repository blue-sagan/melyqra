// Hosted / embeddable checkout.
//
// Two HTTP surfaces share this module:
//
//   checkout-sessions  (merchant side, server-to-server)
//     POST /checkout-sessions          create a session (API key `payments:write`)
//     GET  /checkout-sessions/<id>     read it back (API key `payments:read`/`payments:write`)
//
//   checkout           (shopper side, called only by the Melyqra-hosted page)
//     GET  /checkout/<id>              public view of the session
//     POST /checkout/<id>/pay          { phone } -> sends the M-Pesa STK prompt
//
// The amount, destination and references are fixed by the merchant's server
// when the session is created. The public surface can only add a phone
// number, and every payment it starts goes through create_payment_intent
// (same validation, idempotency, worker queue and signed webhooks as
// POST /payment-intents).

import { constantTimeEqualBytes, normalizeKenyanPhone, sha256Bytes } from './payment-core.mjs'

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const MAX_BODY_BYTES = 8192
export const SESSION_ID_RE = /^cs_(test|live)_[A-Za-z0-9_-]{32,64}$/
const IDEMPOTENCY_RE = /^[A-Za-z0-9._:-]{8,128}$/
const API_KEY_RE = /^Bearer (mly_(?:test|live)_[A-Za-z0-9_-]{32,})$/
const HOST_LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?'
const HTTPS_ORIGIN_RE = new RegExp(`^https://${HOST_LABEL}(?:\\.${HOST_LABEL})+(?::\\d{1,5})?$`)
const LOCAL_ORIGIN_RE = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/
export const DEFAULT_CHECKOUT_BASE_URL = 'https://melyqra.melyqratech.site'
export const DEFAULT_EXPIRES_IN_MINUTES = 30
export const PUBLIC_VIEW_LIMIT_PER_MINUTE = 120
export const PUBLIC_PAY_LIMIT_PER_MINUTE = 6

class PayloadTooLargeError extends Error {
  constructor() { super('request body too large'); this.name = 'PayloadTooLargeError' }
}

export class CheckoutIdempotencyConflictError extends Error {
  constructor() { super('idempotency key reused with different request'); this.name = 'CheckoutIdempotencyConflictError' }
}

function toHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function fromHex(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/i.test(hex)) return null
  return new Uint8Array(hex.match(/.{2}/g).map((byte) => Number.parseInt(byte, 16)))
}

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function generateCheckoutSessionId(environment) {
  if (environment !== 'test' && environment !== 'live') throw new RangeError('Environment must be test or live')
  return `cs_${environment}_${base64Url(crypto.getRandomValues(new Uint8Array(32)))}`
}

export function checkoutUrl(baseUrl, sessionId) {
  return `${String(baseUrl || DEFAULT_CHECKOUT_BASE_URL).replace(/\/+$/, '')}/checkout/${sessionId}`
}

/**
 * The store page origin that may embed the checkout, e.g. "https://shop.example.com".
 * https only; http://localhost and http://127.0.0.1 are accepted for test sessions.
 */
export function normalizeEmbedOrigin(value, environment = 'test') {
  if (value == null) return null
  if (typeof value !== 'string' || value.length > 255) throw new RangeError('Invalid embed origin')
  let url
  try { url = new URL(value.trim()) } catch { throw new RangeError('Invalid embed origin') }
  const origin = url.origin.toLowerCase()
  if (url.username || url.password) throw new RangeError('Invalid embed origin')
  // Only a bare origin (optionally with a trailing slash) is accepted, never a path.
  if (value.trim().replace(/\/$/, '').toLowerCase() !== origin) throw new RangeError('Embed origin must be scheme://host[:port] only')
  if (HTTPS_ORIGIN_RE.test(origin)) return origin
  if (environment === 'test' && LOCAL_ORIGIN_RE.test(origin)) return origin
  throw new RangeError('Embed origin must be https')
}

/** Where a full-page (redirect) checkout sends the shopper afterwards. */
export function normalizeReturnUrl(value, environment = 'test') {
  if (value == null) return null
  if (typeof value !== 'string' || value.length > 2048) throw new RangeError('Invalid return URL')
  let url
  try { url = new URL(value.trim()) } catch { throw new RangeError('Invalid return URL') }
  if (url.username || url.password || url.hash) throw new RangeError('Invalid return URL')
  const isLocal = url.protocol === 'http:' && LOCAL_ORIGIN_RE.test(url.origin)
  if (url.protocol !== 'https:' && !(environment === 'test' && isLocal)) throw new RangeError('Return URL must be https')
  return url.toString()
}

export function validateCheckoutSessionBody(body, environment = 'test') {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Invalid body')
  if (typeof body.destination_id !== 'string' || !/^[A-Za-z0-9._:-]{1,100}$/.test(body.destination_id)) throw new RangeError('Invalid destination')
  if (!Number.isSafeInteger(body.amount) || body.amount < 1 || body.amount > 250_000) throw new RangeError('Amount must be a whole KES value between 1 and 250000')
  if (body.currency != null && body.currency !== 'KES') throw new RangeError('Only KES is supported')
  if (typeof body.account_reference !== 'string' || !/^[A-Za-z0-9._-]{1,12}$/.test(body.account_reference)) throw new RangeError('Invalid account reference')
  if (body.merchant_reference != null && (typeof body.merchant_reference !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(body.merchant_reference))) throw new RangeError('Invalid merchant reference')
  let description = null
  if (body.description != null) {
    if (typeof body.description !== 'string' || body.description.trim().length < 1 || body.description.trim().length > 120) throw new RangeError('Description must be 1–120 characters')
    description = body.description.trim()
  }
  let expiresIn = DEFAULT_EXPIRES_IN_MINUTES
  if (body.expires_in_minutes != null) {
    if (!Number.isSafeInteger(body.expires_in_minutes) || body.expires_in_minutes < 5 || body.expires_in_minutes > 1440) throw new RangeError('expires_in_minutes must be 5–1440')
    expiresIn = body.expires_in_minutes
  }
  return Object.freeze({
    destination_id: body.destination_id,
    amount: body.amount,
    currency: 'KES',
    account_reference: body.account_reference,
    merchant_reference: body.merchant_reference ?? null,
    description,
    embed_origin: normalizeEmbedOrigin(body.embed_origin, environment),
    return_url: normalizeReturnUrl(body.return_url, environment),
    expires_in_minutes: expiresIn,
  })
}

export async function checkoutRequestHash(session) {
  return toHex(await sha256Bytes(JSON.stringify({
    destination_id: session.destination_id,
    amount: session.amount,
    currency: session.currency,
    account_reference: session.account_reference,
    merchant_reference: session.merchant_reference,
    description: session.description,
    embed_origin: session.embed_origin,
    return_url: session.return_url,
    expires_in_minutes: session.expires_in_minutes,
  })))
}

export function mapCheckoutRpcError(error) {
  if (error && error.code === '23505' && error.message === 'idempotency key reused with different request') return new CheckoutIdempotencyConflictError()
  return error
}

/** Session id from `/checkout-sessions/<id>` or `/checkout/<id>[/pay]`, any platform prefix. */
export function sessionRoute(request, functionName) {
  const segments = new URL(request.url).pathname.split('/').filter(Boolean)
  const index = segments.lastIndexOf(functionName)
  return index === -1 ? [] : segments.slice(index + 1)
}

async function readBoundedJson(request) {
  const contentLengthHeader = request.headers.get('content-length')
  if (contentLengthHeader && !/^\d+$/.test(contentLengthHeader)) throw new SyntaxError('Invalid content length')
  if (contentLengthHeader && Number(contentLengthHeader) > MAX_BODY_BYTES) throw new PayloadTooLargeError()
  const reader = request.body?.getReader()
  if (!reader) throw new TypeError('Request body is required')
  const chunks = []
  let bytes = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > MAX_BODY_BYTES) {
      await reader.cancel()
      throw new PayloadTooLargeError()
    }
    chunks.push(value)
  }
  const bodyBytes = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) { bodyBytes.set(chunk, offset); offset += chunk.byteLength }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bodyBytes))
}

function jsonResponse(status, body, origin) {
  const headers = new Headers(JSON_HEADERS)
  if (origin) {
    headers.set('access-control-allow-origin', origin)
    headers.set('vary', 'Origin')
  }
  return new Response(JSON.stringify(body), { status, headers })
}

function preflight(origin, methods) {
  if (!origin) return new Response(null, { status: 204 })
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': methods,
      'access-control-allow-headers': 'authorization, content-type, idempotency-key',
      'access-control-max-age': '600',
      vary: 'Origin',
    },
  })
}

function rateLimitForKey(apiKey) {
  const limit = apiKey?.rate_limit_per_minute
  return Number.isInteger(limit) && limit >= 1 && limit <= 10000 ? limit : 120
}

/** Shape returned to merchants for create and retrieve. */
export function merchantSessionResponse(row, baseUrl) {
  return {
    id: row.id,
    object: 'checkout_session',
    url: checkoutUrl(baseUrl, row.id),
    status: row.status,
    environment: row.environment,
    amount: row.amount,
    currency: row.currency,
    destination_id: row.destination_id,
    account_reference: row.account_reference,
    merchant_reference: row.merchant_reference ?? null,
    description: row.description ?? null,
    embed_origin: row.embed_origin ?? null,
    return_url: row.return_url ?? null,
    expires_at: row.expires_at,
    created_at: row.created_at,
    ...(row.completed_at !== undefined ? { completed_at: row.completed_at } : {}),
    ...(row.attempt_count !== undefined ? { attempt_count: row.attempt_count, max_attempts: row.max_attempts } : {}),
    ...(row.payment !== undefined ? { payment: row.payment } : {}),
    ...(row.replayed !== undefined ? { replayed: row.replayed } : {}),
  }
}

// ---------------------------------------------------------------------------
// Merchant side
// ---------------------------------------------------------------------------
/**
 * @param {{
 *   enabled: boolean, liveEnabled: boolean, allowedOrigins: string[], checkoutBaseUrl?: string,
 *   findApiKey: (prefix: string) => Promise<any>, findMerchant: (id: string) => Promise<any>,
 *   checkRateLimit: (args: any) => Promise<boolean>, createSession: (args: any) => Promise<any>,
 *   getSession: (merchantId: string, id: string) => Promise<any>, markApiKeyUsed?: (id: string) => Promise<void>,
 *   logApiRequest?: (entry: any) => Promise<void>, now?: () => number,
 * }} deps
 */
export function createCheckoutSessionsHandler(deps) {
  const allowedOrigins = deps.allowedOrigins ?? []
  const baseUrl = deps.checkoutBaseUrl || DEFAULT_CHECKOUT_BASE_URL

  async function authenticate(request, scopes) {
    const header = request.headers.get('authorization') ?? ''
    const match = API_KEY_RE.exec(header)
    if (match) {
      const token = match[1]
      const environment = token.startsWith('mly_live_') ? 'live' : 'test'
      if (environment === 'live' && !deps.liveEnabled) return { error: [403, 'live_payments_disabled'] }
      const apiKey = await deps.findApiKey(token.slice(0, 16))
      const storedHash = fromHex(apiKey?.key_hash)
      const tokenHash = await sha256Bytes(token)
      if (!apiKey || apiKey.revoked_at || !storedHash || !constantTimeEqualBytes(storedHash, tokenHash)) return { error: [401, 'invalid_api_key'] }
      if (!Array.isArray(apiKey.scopes) || !scopes.some((scope) => apiKey.scopes.includes(scope))) return { error: [403, 'insufficient_scope'] }
      const merchant = await deps.findMerchant(apiKey.merchant_id)
      if (!merchant || merchant.status !== 'active') return { error: [403, 'merchant_unavailable'] }
      return { merchantId: apiKey.merchant_id, apiKey, environment, createdBy: 'merchant_api', rateLimit: rateLimitForKey(apiKey), bucket: `checkout_sessions:${apiKey.id}` }
    }
    return { error: [401, 'invalid_api_key'] }
  }

  async function handle(request, origin, logEntry) {
    if (origin && !allowedOrigins.includes(origin)) return jsonResponse(403, { error: 'origin_not_allowed' })
    if (request.method === 'OPTIONS') return preflight(origin, 'GET, POST, OPTIONS')
    const route = sessionRoute(request, 'checkout-sessions')

    if (request.method === 'GET') {
      if (route.length !== 1 || !SESSION_ID_RE.test(route[0])) return jsonResponse(404, { error: 'not_found' }, origin)
      const auth = await authenticate(request, ['payments:read', 'payments:write'])
      if (auth.error) return jsonResponse(auth.error[0], { error: auth.error[1] }, origin)
      logEntry.merchant_id = auth.merchantId
      logEntry.api_key_id = auth.apiKey?.id ?? null
      const row = await deps.getSession(auth.merchantId, route[0])
      if (!row) return jsonResponse(404, { error: 'checkout_session_not_found' }, origin)
      return jsonResponse(200, merchantSessionResponse(row, baseUrl), origin)
    }

    if (request.method !== 'POST' || route.length !== 0) return jsonResponse(405, { error: 'method_not_allowed' }, origin)
    if (!deps.enabled) return jsonResponse(503, { error: 'checkout_unavailable' }, origin)
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) return jsonResponse(415, { error: 'content_type_must_be_json' }, origin)
    const idempotencyHeader = request.headers.get('idempotency-key')
    if (idempotencyHeader != null && !IDEMPOTENCY_RE.test(idempotencyHeader)) return jsonResponse(400, { error: 'invalid_idempotency_key' }, origin)

    const auth = await authenticate(request, ['payments:write'])
    if (auth.error) return jsonResponse(auth.error[0], { error: auth.error[1] }, origin)
    logEntry.merchant_id = auth.merchantId
    logEntry.api_key_id = auth.apiKey?.id ?? null

    let allowed
    try {
      allowed = await deps.checkRateLimit({ merchant_id: auth.merchantId, bucket: auth.bucket, limit: auth.rateLimit, window_seconds: 60 })
    } catch {
      return jsonResponse(503, { error: 'rate_limit_unavailable' }, origin)
    }
    if (allowed !== true) return jsonResponse(429, { error: 'rate_limited' }, origin)

    let session
    try {
      session = validateCheckoutSessionBody(await readBoundedJson(request), auth.environment)
    } catch (error) {
      if (error instanceof PayloadTooLargeError) return jsonResponse(413, { error: 'request_too_large' }, origin)
      if (error instanceof SyntaxError) return jsonResponse(400, { error: 'invalid_json' }, origin)
      if (error instanceof RangeError || error instanceof TypeError) return jsonResponse(422, { error: 'invalid_checkout_session', message: error.message }, origin)
      throw error
    }

    try {
      const row = await deps.createSession({
        session_id: generateCheckoutSessionId(auth.environment),
        merchant_id: auth.merchantId,
        api_key_id: auth.apiKey?.id ?? null,
        created_by: auth.createdBy,
        environment: auth.environment,
        idempotency_key: idempotencyHeader ?? `auto:${crypto.randomUUID()}`,
        request_hash: await checkoutRequestHash(session),
        ...session,
      })
      if (auth.apiKey && typeof deps.markApiKeyUsed === 'function') await deps.markApiKeyUsed(auth.apiKey.id)
      return jsonResponse(row.replayed ? 200 : 201, merchantSessionResponse({ ...row, destination_id: session.destination_id }, baseUrl), origin)
    } catch (error) {
      if (error instanceof CheckoutIdempotencyConflictError) return jsonResponse(409, { error: 'idempotency_key_conflict' }, origin)
      if (error?.code === '22023') return jsonResponse(422, { error: 'destination_unavailable' }, origin)
      if (error?.code === '42501') return jsonResponse(403, { error: 'merchant_unavailable' }, origin)
      return jsonResponse(503, { error: 'checkout_unavailable' }, origin)
    }
  }

  return async function handleCheckoutSessions(request) {
    const origin = request.headers.get('origin')
    const startedAt = Date.now()
    const logEntry = { merchant_id: null, api_key_id: null, endpoint: '/checkout-sessions', method: request.method, status_code: 500 }
    try {
      const response = await handle(request, origin, logEntry)
      logEntry.status_code = response.status
      return response
    } catch {
      return jsonResponse(503, { error: 'checkout_unavailable' }, origin && allowedOrigins.includes(origin) ? origin : null)
    } finally {
      if (logEntry.merchant_id && logEntry.api_key_id && typeof deps.logApiRequest === 'function') {
        try { await deps.logApiRequest({ ...logEntry, latency_ms: Math.min(2_147_483_647, Date.now() - startedAt) }) } catch { /* never break the request */ }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Shopper side (hosted checkout page)
// ---------------------------------------------------------------------------
/** Strip server-only fields before the view reaches a browser. */
export function publicSessionView(view) {
  const { merchant_id: _merchantId, ...rest } = view
  return rest
}

/**
 * @param {{
 *   enabled: boolean, liveEnabled: boolean, allowedOrigins: string[],
 *   getPublicSession: (id: string) => Promise<any>, startPayment: (id: string, phone: string) => Promise<any>,
 *   checkRateLimit: (args: any) => Promise<boolean>,
 * }} deps
 */
export function createPublicCheckoutHandler(deps) {
  const allowedOrigins = deps.allowedOrigins ?? []

  async function limited(view, bucket, limit) {
    try {
      return (await deps.checkRateLimit({ merchant_id: view.merchant_id, bucket, limit, window_seconds: 60 })) !== true
    } catch {
      return true
    }
  }

  return async function handlePublicCheckout(request) {
    const origin = request.headers.get('origin')
    // The checkout page is served from the Melyqra site; nobody else's
    // browser JavaScript may drive this endpoint.
    if (origin && !allowedOrigins.includes(origin)) return jsonResponse(403, { error: 'origin_not_allowed' })
    if (request.method === 'OPTIONS') return preflight(origin, 'GET, POST, OPTIONS')
    const route = sessionRoute(request, 'checkout')
    const sessionId = route[0]
    if (!sessionId || !SESSION_ID_RE.test(sessionId)) return jsonResponse(404, { error: 'checkout_session_not_found' }, origin)

    try {
      if (request.method === 'GET' && route.length === 1) {
        const view = await deps.getPublicSession(sessionId)
        if (!view) return jsonResponse(404, { error: 'checkout_session_not_found' }, origin)
        if (await limited(view, `checkout_view:${sessionId}`, PUBLIC_VIEW_LIMIT_PER_MINUTE)) return jsonResponse(429, { error: 'rate_limited' }, origin)
        return jsonResponse(200, { ...publicSessionView(view), payments_available: deps.enabled === true && (view.environment !== 'live' || deps.liveEnabled === true) }, origin)
      }

      if (request.method === 'POST' && route.length === 2 && route[1] === 'pay') {
        if (!deps.enabled) return jsonResponse(503, { error: 'payments_unavailable' }, origin)
        if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) return jsonResponse(415, { error: 'content_type_must_be_json' }, origin)
        const view = await deps.getPublicSession(sessionId)
        if (!view) return jsonResponse(404, { error: 'checkout_session_not_found' }, origin)
        if (view.environment === 'live' && !deps.liveEnabled) return jsonResponse(503, { error: 'payments_unavailable' }, origin)
        if (await limited(view, `checkout_pay:${sessionId}`, PUBLIC_PAY_LIMIT_PER_MINUTE)) return jsonResponse(429, { error: 'rate_limited' }, origin)

        let phone
        try {
          const body = await readBoundedJson(request)
          phone = normalizeKenyanPhone(body?.phone)
        } catch (error) {
          if (error instanceof PayloadTooLargeError) return jsonResponse(413, { error: 'request_too_large' }, origin)
          if (error instanceof SyntaxError) return jsonResponse(400, { error: 'invalid_json' }, origin)
          return jsonResponse(422, { error: 'invalid_phone' }, origin)
        }

        let result
        try {
          result = await deps.startPayment(sessionId, phone)
        } catch (error) {
          if (error?.code === '22023' || error?.code === '42501') return jsonResponse(409, { error: 'checkout_unavailable' }, origin)
          return jsonResponse(503, { error: 'payments_unavailable' }, origin)
        }
        switch (result?.outcome) {
          case 'started': return jsonResponse(202, { status: 'processing' }, origin)
          case 'in_progress': return jsonResponse(202, { status: 'processing', already_in_progress: true }, origin)
          case 'already_paid': return jsonResponse(200, { status: 'paid' }, origin)
          case 'expired': return jsonResponse(410, { error: 'checkout_expired' }, origin)
          case 'attempts_exhausted': return jsonResponse(410, { error: 'attempts_exhausted' }, origin)
          case 'closed': return jsonResponse(410, { error: 'checkout_closed' }, origin)
          case 'not_found': return jsonResponse(404, { error: 'checkout_session_not_found' }, origin)
          default: return jsonResponse(503, { error: 'payments_unavailable' }, origin)
        }
      }
      return jsonResponse(405, { error: 'method_not_allowed' }, origin)
    } catch {
      return jsonResponse(503, { error: 'checkout_unavailable' }, origin)
    }
  }
}
