import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { signWebhookPayload } from '../supabase/functions/_shared/webhook-delivery.mjs'
import {
  E2EError,
  buildIntentRequest,
  compareBuilds,
  createIntent,
  createWebhookReceiver,
  defaultAccountReference,
  maskPhone,
  normalizeBaseUrl,
  pollPayment,
  verifyMelyqraWebhook,
} from '../scripts/e2e-sandbox.mjs'

const SECRET = 'whsec_' + 'a'.repeat(40)
const API_KEY = 'mly_test_' + 'A'.repeat(40)
const BASE = 'https://example.supabase.co/functions/v1'

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

async function signedHeaders(payload, timestampSeconds) {
  const signed = await signWebhookPayload({ payload, secret: SECRET, timestampSeconds })
  return {
    body: signed.body,
    headers: { 'x-melyqra-timestamp': signed.timestamp, 'x-melyqra-signature': `v1=${signed.signature}` },
  }
}

async function loadDocsVerifier() {
  const docs = await readFile(new URL('../docs/api.md', import.meta.url), 'utf8')
  const block = [...docs.matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1]).find((code) => code.includes('export function verifyMelyqraWebhook'))
  assert.ok(block, 'docs/api.md must contain the verifyMelyqraWebhook example')
  const dir = await mkdtemp(join(tmpdir(), 'melyqra-docs-'))
  const file = join(dir, 'verify.mjs')
  await writeFile(file, block)
  try {
    return { block, mod: await import(pathToFileURL(file).href) }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('documented webhook verifier accepts what the worker signs (docs ↔ signer contract)', async () => {
  const { mod } = await loadDocsVerifier()
  const now = 1_800_000_000
  const payload = { payment_id: 'p1', status: 'succeeded', amount: 1, currency: 'KES', mpesa_receipt: 'TKR1', result_code: 0 }
  const { body, headers } = await signedHeaders(payload, now)
  assert.equal(mod.verifyMelyqraWebhook(body, headers, SECRET, now), true)
  assert.equal(mod.verifyMelyqraWebhook(body, new Headers(headers), SECRET, now + 299), true)
  assert.equal(mod.verifyMelyqraWebhook(body.replace('"amount":1', '"amount":2'), headers, SECRET, now), false)
  assert.equal(mod.verifyMelyqraWebhook(body, headers, SECRET, now + 301), false)
  assert.equal(mod.verifyMelyqraWebhook(body, headers, 'wrong' + SECRET, now), false)
})

test('script verifier is byte-identical to the documented one', async () => {
  const { block } = await loadDocsVerifier()
  const script = await readFile(new URL('../scripts/e2e-sandbox.mjs', import.meta.url), 'utf8')
  const extract = (source) => /export function verifyMelyqraWebhook[\s\S]*?\n}\n/.exec(source)?.[0]
  assert.ok(extract(block))
  assert.equal(extract(script), extract(block))
})

test('verifyMelyqraWebhook rejects malformed signature headers', async () => {
  const now = 1_800_000_000
  const { body, headers } = await signedHeaders({ a: 1 }, now)
  const hex = headers['x-melyqra-signature'].slice(3)
  for (const signature of [hex, `sha256=${hex}`, `v1=${hex.toUpperCase()}`, `v1=${hex.slice(2)}`, '', undefined]) {
    assert.equal(verifyMelyqraWebhook(body, { ...headers, 'x-melyqra-signature': signature }, SECRET, now), false, String(signature))
  }
  for (const timestamp of ['', 'abc', '1.5', '-1', undefined]) {
    assert.equal(verifyMelyqraWebhook(body, { ...headers, 'x-melyqra-timestamp': timestamp }, SECRET, now), false, String(timestamp))
  }
})

test('normalizeBaseUrl requires https and strips trailing slashes', () => {
  assert.equal(normalizeBaseUrl(`${BASE}//`), BASE)
  assert.equal(normalizeBaseUrl('http://localhost:54321/functions/v1'), 'http://localhost:54321/functions/v1')
  assert.throws(() => normalizeBaseUrl('http://example.com/functions/v1'), E2EError)
  assert.throws(() => normalizeBaseUrl(''), /required/)
  assert.throws(() => normalizeBaseUrl('not a url'), /valid URL/)
})

test('maskPhone and defaultAccountReference never leak or overflow', () => {
  assert.equal(maskPhone('0712345678'), '0712****678')
  assert.equal(maskPhone('254712345678'), '2547****678')
  assert.equal(maskPhone('12'), '***')
  const ref = defaultAccountReference(1_795_764_241_561)
  assert.match(ref, /^[A-Za-z0-9._-]{1,12}$/)
})

test('buildIntentRequest refuses live keys and validates inputs before any network call', () => {
  const base = { apiKey: API_KEY, destinationId: 'dst_abc', phone: '0712345678', amount: 1, accountReference: 'E2E123456', idempotencyKey: 'abcdef12-3456' }
  const request = buildIntentRequest(base)
  assert.equal(request.headers.authorization, `Bearer ${API_KEY}`)
  assert.equal(request.headers['idempotency-key'], base.idempotencyKey)
  const body = JSON.parse(request.body)
  assert.deepEqual(Object.keys(body).sort(), ['account_reference', 'amount', 'description', 'destination_id', 'merchant_reference', 'phone'])
  assert.equal(body.merchant_reference, 'e2e-abcdef12')
  assert.throws(() => buildIntentRequest({ ...base, apiKey: 'mly_live_' + 'A'.repeat(40) }), /mly_test_/)
  assert.throws(() => buildIntentRequest({ ...base, destinationId: '' }), /DESTINATION/)
  assert.throws(() => buildIntentRequest({ ...base, amount: 0 }), /AMOUNT/)
  assert.throws(() => buildIntentRequest({ ...base, amount: 1.5 }), /AMOUNT/)
  assert.throws(() => buildIntentRequest({ ...base, accountReference: 'way-too-long-reference' }), /account reference/)
})

test('createIntent posts to /payment-intents and maps failures to actionable hints', async () => {
  const request = buildIntentRequest({ apiKey: API_KEY, destinationId: 'dst_abc', phone: '0712345678', amount: 1, accountReference: 'E2E1', idempotencyKey: 'abcdef12-3456' })
  const calls = []
  const ok = await createIntent({
    baseUrl: BASE,
    request,
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return jsonResponse(202, { id: 'pay-1', status: 'created', replayed: false })
    },
  })
  assert.equal(ok.id, 'pay-1')
  assert.equal(calls[0].url, `${BASE}/payment-intents`)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers.origin, undefined, 'server-to-server calls must not send Origin')

  await assert.rejects(
    createIntent({ baseUrl: BASE, request, fetchImpl: async () => jsonResponse(503, { error: 'payment_intents_unavailable' }) }),
    (error) => error.code === 'payment_intents_unavailable' && /PAYMENT_INTENTS_ENABLED/.test(error.message),
  )
  await assert.rejects(
    createIntent({ baseUrl: BASE, request, fetchImpl: async () => jsonResponse(429, { error: 'rate_limited' }, { 'retry-after': '17' }) }),
    (error) => error.code === 'rate_limited' && /Retry-After: 17s/.test(error.message),
  )
  await assert.rejects(
    createIntent({ baseUrl: BASE, request, fetchImpl: async () => new Response('<html>', { status: 502 }) }),
    (error) => error.code === 'non_json_response',
  )
  await assert.rejects(
    createIntent({ baseUrl: BASE, request, fetchImpl: async () => jsonResponse(202, { status: 'created' }) }),
    (error) => error.code === 'bad_response',
  )
})

test('pollPayment reports transitions, stops at a terminal status, and tolerates transient 503s', async () => {
  const sequence = [
    jsonResponse(200, { payment: { status: 'created' }, events: [] }),
    jsonResponse(503, { error: 'payment_unavailable' }),
    jsonResponse(200, { payment: { status: 'pending' }, events: [] }),
    jsonResponse(200, { payment: { status: 'pending' }, events: [] }),
    jsonResponse(200, { payment: { status: 'succeeded' }, events: [{ event_type: 'payment.succeeded' }] }),
  ]
  const seen = []
  const urls = []
  let clock = 0
  const result = await pollPayment({
    baseUrl: BASE,
    paymentId: 'pay 1',
    accessToken: 'jwt',
    fetchImpl: async (url, init) => {
      urls.push(url)
      assert.equal(init.headers.authorization, 'Bearer jwt')
      return sequence.shift()
    },
    sleep: async (ms) => { clock += ms },
    now: () => clock,
    intervalMs: 1000,
    timeoutMs: 60000,
    onStatus: (status) => seen.push(status),
  })
  assert.equal(result.payment.status, 'succeeded')
  assert.deepEqual(seen, ['created', 'pending', 'succeeded'])
  assert.equal(urls[0], `${BASE}/payments/pay%201`)
})

test('pollPayment fails clearly on token expiry and on timeout', async () => {
  await assert.rejects(
    pollPayment({ baseUrl: BASE, paymentId: 'p', accessToken: 't', fetchImpl: async () => jsonResponse(401, { error: 'invalid_token' }), sleep: async () => {} }),
    (error) => error.code === 'token_expired',
  )
  let clock = 0
  await assert.rejects(
    pollPayment({
      baseUrl: BASE, paymentId: 'p', accessToken: 't',
      fetchImpl: async () => jsonResponse(200, { payment: { status: 'pending' } }),
      sleep: async (ms) => { clock += ms }, now: () => clock, intervalMs: 5000, timeoutMs: 12000,
    }),
    (error) => error.code === 'poll_timeout' && /pending/.test(error.message),
  )
})

test('compareBuilds flags stale and unreachable functions', async () => {
  const manifest = { commit: 'abc1234', functions: { health: { astSha256: 'h1' }, payments: { astSha256: 'p1' }, refunds: { astSha256: 'r1' } } }
  const live = { health: 'h1', payments: 'OLD' }
  const results = await compareBuilds({
    baseUrl: BASE,
    manifest,
    fetchImpl: async (url) => {
      const fn = new URL(url).pathname.split('/').at(-2)
      if (fn === 'refunds') throw new Error('network down')
      return jsonResponse(200, { fn, astSha256: live[fn] })
    },
  })
  assert.deepEqual(results.map((r) => [r.fn, r.ok]), [['health', true], ['payments', false], ['refunds', false]])
  assert.equal(results[2].error, 'network down')
  await assert.rejects(compareBuilds({ baseUrl: BASE, manifest: {} }), /functions map/)
})

test('webhook receiver verifies signatures, acknowledges, and flags duplicates', async () => {
  const logs = []
  const now = 1_800_000_000
  const server = createWebhookReceiver({ secret: SECRET, log: (line) => logs.push(line), nowSeconds: () => now })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}/`
  try {
    const { body, headers } = await signedHeaders({ payment_id: 'p9', status: 'succeeded', mpesa_receipt: 'TKR9' }, now)
    const send = (extra = {}) => fetch(url, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-melyqra-delivery': 'd1', 'x-melyqra-event': 'payment.succeeded', ...headers, ...extra } })
    assert.equal((await send()).status, 200)
    assert.equal((await send()).status, 200)
    assert.equal((await send({ 'x-melyqra-signature': 'v1=' + '0'.repeat(64) })).status, 401)
    assert.equal((await fetch(url)).status, 405)
    assert.match(logs[0], /^✓ payment\.succeeded payment=p9 status=succeeded receipt=TKR9 delivery=d1$/)
    assert.match(logs[1], /^✓ duplicate /)
    assert.match(logs[2], /^✗ rejected/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
  assert.throws(() => createWebhookReceiver({ secret: 'short' }), /MELYQRA_WEBHOOK_SECRET/)
})
