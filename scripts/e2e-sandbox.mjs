#!/usr/bin/env node
// Melyqra end-to-end sandbox driver (go-live step 5).
//
// Dependency-free (Node >= 20). Secrets are read ONLY from environment
// variables — never pass them as CLI arguments (shell history, process list).
//
// Commands:
//   node scripts/e2e-sandbox.mjs builds <manifest.json>
//       Compare every deployed function's /__build astSha256 against a
//       manifest produced by scripts/bundle-functions.mjs.
//   node scripts/e2e-sandbox.mjs pay
//       Create a sandbox STK push through POST /payment-intents and, when a
//       Supabase access token is supplied, poll GET /payments/:id until it is terminal.
//   node scripts/e2e-sandbox.mjs listen [port]
//       Local webhook receiver that verifies x-melyqra-signature. Expose it
//       with a public HTTPS tunnel and set that URL as the merchant webhook.
//
// Environment:
//   MELYQRA_FUNCTIONS_URL     https://<project-ref>.supabase.co/functions/v1  (required)
//   MELYQRA_API_KEY           mly_test_…            (pay)
//   MELYQRA_DESTINATION_ID    dst_…                 (pay)
//   MELYQRA_TEST_PHONE        07XXXXXXXX / 2547…    (pay; a real Safaricom line you hold)
//   MELYQRA_AMOUNT            whole KES, default 1  (pay)
//   MELYQRA_ACCESS_TOKEN      optional; enables status polling. A Supabase
//                             access token for a member (browser devtools:
//                             localStorage sb-…-auth-token → access_token;
//                             valid for 1 hour)
//   MELYQRA_POLL_TIMEOUT_S    default 180
//   MELYQRA_WEBHOOK_SECRET    signing secret from Webhooks → Rotate (listen)

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

export const TERMINAL_STATUSES = Object.freeze(['succeeded', 'failed', 'cancelled', 'expired', 'reversed'])
export const WEBHOOK_TOLERANCE_SECONDS = 300

export class E2EError extends Error {
  constructor(code, message, detail) {
    super(message)
    this.name = 'E2EError'
    this.code = code
    this.detail = detail
  }
}

// Hints for the failure modes an operator actually hits during go-live.
const INTENT_HINTS = Object.freeze({
  payment_intents_unavailable: 'Set PAYMENT_INTENTS_ENABLED=true and DARAJA_STK_WORKER_ENABLED=true (sandbox only), then retry.',
  invalid_api_key: 'Create a TEST key in Dashboard → API keys and export it as MELYQRA_API_KEY.',
  live_payments_disabled: 'Use a mly_test_ key for sandbox runs.',
  insufficient_scope: 'The API key needs the payments:write scope.',
  merchant_unavailable: 'The merchant is not active — finish onboarding first.',
  invalid_payment_request: 'Check MELYQRA_DESTINATION_ID (must be an ACTIVE destination of this merchant), phone and amount.',
  rate_limited: 'Per-key rate limit hit; wait for Retry-After seconds.',
  rate_limit_unavailable: 'The rate limiter RPC failed — check the database.',
})

export function normalizeBaseUrl(value) {
  if (typeof value !== 'string' || !value) throw new E2EError('config', 'MELYQRA_FUNCTIONS_URL is required')
  let url
  try {
    url = new URL(value)
  } catch {
    throw new E2EError('config', 'MELYQRA_FUNCTIONS_URL is not a valid URL')
  }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw new E2EError('config', 'MELYQRA_FUNCTIONS_URL must use https')
  }
  return url.href.replace(/\/+$/, '')
}

export function maskPhone(phone) {
  const digits = String(phone ?? '').replace(/\D/g, '')
  return digits.length < 7 ? '***' : `${digits.slice(0, 4)}****${digits.slice(-3)}`
}

export function defaultAccountReference(nowMs = Date.now()) {
  // Daraja AccountReference: <= 12 chars, [A-Za-z0-9._-].
  return `E2E${String(nowMs).slice(-6)}`
}

export function buildIntentRequest({ apiKey, destinationId, phone, amount, accountReference, idempotencyKey }) {
  if (typeof apiKey !== 'string' || !/^mly_test_[A-Za-z0-9_-]{32,}$/.test(apiKey)) {
    throw new E2EError('config', 'MELYQRA_API_KEY must be a mly_test_ key (sandbox runs never use live keys)')
  }
  if (typeof destinationId !== 'string' || !/^[A-Za-z0-9._:-]{1,100}$/.test(destinationId)) {
    throw new E2EError('config', 'MELYQRA_DESTINATION_ID is required (create one in Dashboard → Destinations)')
  }
  if (typeof phone !== 'string' || !phone.trim()) throw new E2EError('config', 'MELYQRA_TEST_PHONE is required')
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 250000) throw new E2EError('config', 'MELYQRA_AMOUNT must be a whole KES amount between 1 and 250000')
  if (!/^[A-Za-z0-9._-]{1,12}$/.test(accountReference)) throw new E2EError('config', 'account reference must be 1–12 safe characters')
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) throw new E2EError('config', 'invalid idempotency key')
  return {
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey,
    },
    body: JSON.stringify({
      amount,
      phone,
      destination_id: destinationId,
      account_reference: accountReference,
      merchant_reference: `e2e-${idempotencyKey.slice(0, 8)}`,
      description: 'Melyqra sandbox E2E',
    }),
  }
}

async function readJson(response) {
  const text = await response.text()
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    return { error: 'non_json_response' }
  }
}

export async function createIntent({ baseUrl, request, fetchImpl = fetch }) {
  const response = await fetchImpl(`${baseUrl}/payment-intents`, { method: 'POST', headers: request.headers, body: request.body })
  const data = await readJson(response)
  if (response.status !== 202) {
    const code = typeof data.error === 'string' ? data.error : `http_${response.status}`
    const retryAfter = response.headers?.get?.('retry-after')
    const hint = INTENT_HINTS[code] ?? 'Unexpected response — check the payment-intents function logs.'
    throw new E2EError(code, `payment-intents returned ${response.status} ${code}. ${hint}${retryAfter ? ` (Retry-After: ${retryAfter}s)` : ''}`, { status: response.status })
  }
  if (typeof data.id !== 'string') throw new E2EError('bad_response', 'payment-intents returned 202 without an id')
  return data
}

export async function pollPayment({ baseUrl, paymentId, accessToken, fetchImpl = fetch, sleep, now = Date.now, intervalMs = 5000, timeoutMs = 180000, onStatus = () => {} }) {
  const deadline = now() + timeoutMs
  let lastStatus = null
  for (;;) {
    const response = await fetchImpl(`${baseUrl}/payments/${encodeURIComponent(paymentId)}`, {
      headers: { authorization: `Bearer ${accessToken}` },
    })
    const data = await readJson(response)
    if (response.status === 401) throw new E2EError('token_expired', 'Supabase access token rejected (expired?). Copy a fresh access_token from the dashboard session, or follow the payment in the dashboard.')
    if (response.status === 200 && data.payment) {
      const status = data.payment.status
      if (status !== lastStatus) {
        onStatus(status, data)
        lastStatus = status
      }
      if (TERMINAL_STATUSES.includes(status)) return data
    } else if (response.status !== 503) {
      throw new E2EError(data.error ?? `http_${response.status}`, `payments/${paymentId} returned ${response.status}`)
    }
    if (now() + intervalMs > deadline) throw new E2EError('poll_timeout', `payment still ${lastStatus ?? 'unknown'} after ${Math.round(timeoutMs / 1000)}s — check the daraja-dispatch / daraja-callback logs and worker schedules`)
    await sleep(intervalMs)
  }
}

export async function compareBuilds({ baseUrl, manifest, fetchImpl = fetch }) {
  if (!manifest || typeof manifest.functions !== 'object') throw new E2EError('config', 'manifest.json has no functions map')
  const results = []
  for (const [fn, { astSha256 }] of Object.entries(manifest.functions).sort(([a], [b]) => a.localeCompare(b))) {
    let live = null
    let error = null
    try {
      const response = await fetchImpl(`${baseUrl}/${fn}/__build?t=${Date.now()}`)
      const data = await readJson(response)
      if (response.status === 200 && typeof data.astSha256 === 'string') live = data.astSha256
      else error = `http_${response.status}`
    } catch (cause) {
      error = cause?.message ?? 'fetch_failed'
    }
    results.push({ fn, expected: astSha256, live, ok: live === astSha256, error })
  }
  return results
}

// Identical to the verifier documented in docs/api.md (a test keeps the two
// in lock-step with the worker's signer).
export function verifyMelyqraWebhook(rawBody, headers, signingSecret, nowSeconds = Math.floor(Date.now() / 1000)) {
  const header = (name) => String((typeof headers?.get === 'function' ? headers.get(name) : headers?.[name]) ?? '')
  const timestamp = header('x-melyqra-timestamp')
  const match = /^v1=([0-9a-f]{64})$/.exec(header('x-melyqra-signature'))
  if (!match || !/^\d{1,12}$/.test(timestamp)) return false
  if (Math.abs(nowSeconds - Number(timestamp)) > 300) return false
  const expected = createHmac('sha256', signingSecret).update(`${timestamp}.${rawBody}`, 'utf8').digest()
  return timingSafeEqual(expected, Buffer.from(match[1], 'hex'))
}

export function createWebhookReceiver({ secret, log = console.log, nowSeconds }) {
  if (typeof secret !== 'string' || secret.length < 32) throw new E2EError('config', 'MELYQRA_WEBHOOK_SECRET (>= 32 chars) is required')
  const seen = new Set()
  return createServer((request, response) => {
    if (request.method !== 'POST') {
      response.writeHead(405).end()
      return
    }
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > 65536) request.destroy()
      else chunks.push(chunk)
    })
    request.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8')
      const ok = verifyMelyqraWebhook(rawBody, request.headers, secret, nowSeconds?.())
      if (!ok) {
        log(`✗ rejected delivery ${request.headers['x-melyqra-delivery'] ?? '?'}: bad signature or stale timestamp`)
        response.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"invalid_signature"}')
        return
      }
      const deliveryId = String(request.headers['x-melyqra-delivery'] ?? '')
      const duplicate = seen.has(deliveryId)
      seen.add(deliveryId)
      let payload = {}
      try { payload = JSON.parse(rawBody) } catch { /* signed but not JSON: still acknowledge */ }
      log(`✓ ${duplicate ? 'duplicate ' : ''}${request.headers['x-melyqra-event'] ?? 'event'} payment=${payload.payment_id ?? '?'} status=${payload.status ?? '?'} receipt=${payload.mpesa_receipt ?? '-'} delivery=${deliveryId}`)
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"received":true}')
    })
  })
}

async function main(argv, env) {
  const [command, arg] = argv
  if (!['builds', 'pay', 'listen'].includes(command)) {
    throw new E2EError('usage', 'usage: e2e-sandbox.mjs builds <manifest.json> | pay | listen [port]')
  }
  if (command === 'listen') {
    const port = Number(arg ?? 8787)
    const server = createWebhookReceiver({ secret: env.MELYQRA_WEBHOOK_SECRET })
    server.listen(port, '0.0.0.0', () => console.log(`Listening for Melyqra webhooks on :${port} — expose it over HTTPS and set it as the merchant webhook URL.`))
    return
  }

  const baseUrl = normalizeBaseUrl(env.MELYQRA_FUNCTIONS_URL)

  if (command === 'builds') {
    if (!arg) throw new E2EError('config', 'usage: builds <manifest.json>')
    const manifest = JSON.parse(await readFile(arg, 'utf8'))
    const results = await compareBuilds({ baseUrl, manifest })
    for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.fn.padEnd(24)} expected ${r.expected.slice(0, 8)} live ${r.live ? r.live.slice(0, 8) : r.error}`)
    const stale = results.filter((r) => !r.ok)
    console.log(stale.length ? `${stale.length} function(s) differ from manifest ${manifest.commit}` : `All ${results.length} functions match ${manifest.commit}`)
    process.exitCode = stale.length ? 1 : 0
    return
  }

  if (command === 'pay') {
    const health = await fetch(`${baseUrl}/health`)
    if (health.status !== 200) throw new E2EError('health', `health returned ${health.status}`)
    const idempotencyKey = randomUUID()
    const request = buildIntentRequest({
      apiKey: env.MELYQRA_API_KEY,
      destinationId: env.MELYQRA_DESTINATION_ID,
      phone: env.MELYQRA_TEST_PHONE,
      amount: Number(env.MELYQRA_AMOUNT ?? 1),
      accountReference: env.MELYQRA_ACCOUNT_REFERENCE ?? defaultAccountReference(),
      idempotencyKey,
    })
    console.log(`→ STK push KES ${env.MELYQRA_AMOUNT ?? 1} to ${maskPhone(env.MELYQRA_TEST_PHONE)} (idempotency ${idempotencyKey})`)
    const intent = await createIntent({ baseUrl, request })
    console.log(`✓ payment ${intent.id} ${intent.status}${intent.replayed ? ' (replayed)' : ''} — approve the prompt on the handset`)
    if (!env.MELYQRA_ACCESS_TOKEN) {
      console.log('No MELYQRA_ACCESS_TOKEN: follow the payment in Dashboard → Payments, or watch your webhook receiver.')
      return
    }
    const result = await pollPayment({
      baseUrl,
      paymentId: intent.id,
      accessToken: env.MELYQRA_ACCESS_TOKEN,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      timeoutMs: Number(env.MELYQRA_POLL_TIMEOUT_S ?? 180) * 1000,
      onStatus: (status) => console.log(`  status → ${status}`),
    })
    for (const event of result.events ?? []) console.log(`  ${event.created_at} ${event.event_type} ${event.from_status ?? '∅'}→${event.to_status} (${event.actor})`)
    console.log(result.payment.status === 'succeeded' ? '✓ sandbox payment verified end to end' : `✗ payment finished as ${result.payment.status}`)
    process.exitCode = result.payment.status === 'succeeded' ? 0 : 1
    return
  }

  throw new E2EError('usage', 'usage: e2e-sandbox.mjs builds <manifest.json> | pay | listen [port]')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env).catch((error) => {
    console.error(`✗ ${error.message}`)
    process.exitCode = 2
  })
}
