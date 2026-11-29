import { canonicalRequestHash, constantTimeEqualBytes, sha256Bytes, validatePaymentRequest } from './payment-core.mjs'

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const MAX_BODY_BYTES = 8192

export class IdempotencyConflictError extends Error {
  constructor() { super('idempotency key reused with different request'); this.name = 'IdempotencyConflictError' }
}

// Both intent entry points (API-key /payment-intents and dashboard
// /create-payment-intent) must refuse to queue payments unless intake AND the
// STK worker are on; otherwise queued jobs would fire stale STK prompts at
// customers when the worker is later enabled.
export function paymentIntentsAvailable(env) {
  const get = (k) => (typeof env?.get === 'function' ? env.get(k) : env?.[k])
  const environment = get('DARAJA_ENVIRONMENT') ?? 'sandbox'
  const sandboxDefault = environment === 'sandbox'
  const intents = get('PAYMENT_INTENTS_ENABLED')
  const worker = get('DARAJA_STK_WORKER_ENABLED')
  // Sandbox is usable out of the box; explicit false always disables it.
  // Production remains opt-in and also requires the independent live switch.
  return (intents === 'true' || (intents == null && sandboxDefault))
    && (worker === 'true' || (worker == null && sandboxDefault))
}

// create_payment_intent raises SQLSTATE 23505 with this exact message when an
// idempotency key is replayed with a different request body.
export function mapIntentRpcError(error) {
  if (error && error.code === '23505' && error.message === 'idempotency key reused with different request') {
    return new IdempotencyConflictError()
  }
  return error
}

class PayloadTooLargeError extends Error {
  constructor() { super('request body too large'); this.name = 'PayloadTooLargeError' }
}

function jsonResponse(status, body, origin) {
  const headers = new Headers(JSON_HEADERS)
  if (origin) {
    headers.set('access-control-allow-origin', origin)
    headers.set('vary', 'Origin')
  }
  return new Response(JSON.stringify(body), { status, headers })
}

function toHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function fromHex(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/i.test(hex)) return null
  return new Uint8Array(hex.match(/.{2}/g).map((byte) => Number.parseInt(byte, 16)))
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

function validateIntentBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Invalid body')
  if (typeof body.destination_id !== 'string' || !/^[A-Za-z0-9._:-]{1,100}$/.test(body.destination_id)) throw new RangeError('Invalid destination')
  if (typeof body.account_reference !== 'string' || !/^[A-Za-z0-9._-]{1,12}$/.test(body.account_reference)) throw new RangeError('Invalid account reference')
  if (body.merchant_reference != null && (typeof body.merchant_reference !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(body.merchant_reference))) throw new RangeError('Invalid merchant reference')
  const payment = validatePaymentRequest({ amount: body.amount, phone: body.phone, reference: body.account_reference, description: body.description })
  return { ...payment, destination_id: body.destination_id, merchant_reference: body.merchant_reference ?? null }
}

export const DEFAULT_RATE_LIMIT_PER_MINUTE = 120
export const RATE_LIMIT_WINDOW_SECONDS = 60

export function rateLimitForKey(apiKey) {
  const limit = apiKey?.rate_limit_per_minute
  return Number.isInteger(limit) && limit >= 1 && limit <= 10000 ? limit : DEFAULT_RATE_LIMIT_PER_MINUTE
}

// Seconds until the current window (aligned like check_api_rate_limit) ends.
export function retryAfterSeconds(nowMs, windowSeconds = RATE_LIMIT_WINDOW_SECONDS) {
  const elapsed = Math.floor(nowMs / 1000) % windowSeconds
  return Math.max(1, windowSeconds - elapsed)
}

export function createPaymentIntentHandler(deps) {
  return async function handlePaymentIntent(request) {
    const origin = request.headers.get('origin')
    const allowedOrigins = deps.allowedOrigins ?? []
    const startedAt = Date.now()
    // Filled in as the request is authenticated; logged once at the end.
    const logEntry = { merchant_id: null, api_key_id: null, endpoint: '/payment-intents', method: 'POST', status_code: 0 }
    if (request.method !== 'OPTIONS') logEntry.status_code = 500
    try {
      const response = await handleAuthenticated(request, { origin, allowedOrigins, logEntry })
      logEntry.status_code = response.status
      return response
    } finally {
      if (typeof deps.logApiRequest === 'function') {
        try {
          await deps.logApiRequest({
            ...logEntry,
            latency_ms: Math.min(2_147_483_647, Date.now() - startedAt),
          })
        } catch {
          // Logging must never break the payment path.
        }
      }
    }
  }

  async function handleAuthenticated(request, { origin, allowedOrigins, logEntry }) {
    if (origin && !allowedOrigins.includes(origin)) return jsonResponse(403, { error: 'origin_not_allowed' })
    if (request.method === 'OPTIONS') {
      if (!origin) return new Response(null, { status: 204 })
      const headers = new Headers({
        'access-control-allow-origin': origin,
        'access-control-allow-methods': 'POST, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type, idempotency-key',
        'access-control-max-age': '600',
        vary: 'Origin',
      })
      return new Response(null, { status: 204, headers })
    }
    if (request.method !== 'POST') return jsonResponse(405, { error: 'method_not_allowed' }, origin)
    if (!deps.enabled || !deps.workerEnabled) return jsonResponse(503, { error: 'payment_intents_unavailable' }, origin)
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) return jsonResponse(415, { error: 'content_type_must_be_json' }, origin)

    const idempotencyKey = request.headers.get('idempotency-key')
    if (!idempotencyKey || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) return jsonResponse(400, { error: 'valid_idempotency_key_required' }, origin)
    const match = /^Bearer (mly_(?:test|live)_[A-Za-z0-9_-]{32,})$/.exec(request.headers.get('authorization') ?? '')
    if (!match) return jsonResponse(401, { error: 'invalid_api_key' }, origin)
    const token = match[1]
    if (token.startsWith('mly_live_') && !deps.liveEnabled) return jsonResponse(403, { error: 'live_payments_disabled' }, origin)

    try {
      const apiKey = await deps.findApiKey(token.slice(0, 16))
      const tokenHash = await sha256Bytes(token)
      const storedHash = fromHex(apiKey?.key_hash)
      if (!apiKey || apiKey.revoked_at || !storedHash || !constantTimeEqualBytes(storedHash, tokenHash)) return jsonResponse(401, { error: 'invalid_api_key' }, origin)
      if (!Array.isArray(apiKey.scopes) || !apiKey.scopes.includes('payments:write')) return jsonResponse(403, { error: 'insufficient_scope' }, origin)
      const merchant = await deps.findMerchant(apiKey.merchant_id)
      if (!merchant || merchant.status !== 'active') return jsonResponse(403, { error: 'merchant_unavailable' }, origin)
      logEntry.merchant_id = apiKey.merchant_id
      logEntry.api_key_id = apiKey.id

      // Per-key fixed-window limit (api_keys.rate_limit_per_minute). Fails
      // closed: no limiter or a limiter error means no write.
      if (typeof deps.checkRateLimit !== 'function') return jsonResponse(503, { error: 'rate_limit_unavailable' }, origin)
      let allowed
      try {
        allowed = await deps.checkRateLimit({
          merchant_id: apiKey.merchant_id,
          bucket: `payment_intents:${apiKey.id}`,
          limit: rateLimitForKey(apiKey),
          window_seconds: RATE_LIMIT_WINDOW_SECONDS,
        })
      } catch {
        return jsonResponse(503, { error: 'rate_limit_unavailable' }, origin)
      }
      if (allowed !== true) {
        const limited = jsonResponse(429, { error: 'rate_limited' }, origin)
        limited.headers.set('retry-after', String(retryAfterSeconds(deps.now?.() ?? Date.now())))
        return limited
      }

      const input = await readBoundedJson(request)
      const payment = validateIntentBody(input)
      const stableBody = {
        amount: payment.amount,
        currency: payment.currency,
        phone: payment.phone,
        account_reference: payment.reference,
        merchant_reference: payment.merchant_reference,
        description: payment.description,
        destination_id: payment.destination_id,
      }
      const requestHash = toHex(await sha256Bytes(`${canonicalRequestHash(payment)}|${JSON.stringify(stableBody)}`))
      const result = await deps.writeIntent({
        merchant_id: apiKey.merchant_id,
        destination_id: payment.destination_id,
        idempotency_key: idempotencyKey,
        request_hash: requestHash,
        amount: payment.amount,
        phone: payment.phone,
        account_reference: payment.reference,
        merchant_reference: payment.merchant_reference,
        description: payment.description,
      })
      await deps.markApiKeyUsed(apiKey.id)
      return jsonResponse(202, { id: result.payment_id, status: result.status, created_at: result.created_at, replayed: result.replayed }, origin)
    } catch (error) {
      if (error instanceof IdempotencyConflictError) return jsonResponse(409, { error: 'idempotency_key_conflict' }, origin)
      if (error instanceof PayloadTooLargeError) return jsonResponse(413, { error: 'request_too_large' }, origin)
      if (error instanceof SyntaxError) return jsonResponse(400, { error: 'invalid_json' }, origin)
      if (error instanceof RangeError || error instanceof TypeError) return jsonResponse(422, { error: 'invalid_payment_request' }, origin)
      return jsonResponse(503, { error: 'payment_intent_unavailable' }, origin)
    }
  }
}
