import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  createCheckoutSessionsHandler, createPublicCheckoutHandler, generateCheckoutSessionId, normalizeEmbedOrigin,
  normalizeReturnUrl, validateCheckoutSessionBody, checkoutUrl, publicSessionView, SESSION_ID_RE, CheckoutIdempotencyConflictError,
} from '../supabase/functions/_shared/checkout.mjs'
import { sha256Bytes } from '../supabase/functions/_shared/payment-core.mjs'

const token = `mly_test_${'B'.repeat(40)}`
const merchantId = '9f412f62-3293-4a3b-ad0c-a3dc38b45912'
const sessionId = `cs_test_${'x'.repeat(43)}`
const body = { destination_id: 'dst_1', amount: 120, account_reference: 'ORDER1001', merchant_reference: 'order-1001', description: 'Order #1001', embed_origin: 'https://shop.example.com' }

async function digest(value) {
  return [...await sha256Bytes(value)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function merchantHandler(overrides = {}) {
  const calls = { creates: [], rate: [] }
  const handler = createCheckoutSessionsHandler({
    enabled: true,
    liveEnabled: false,
    allowedOrigins: ['https://melyqra.melyqratech.site'],
    checkoutBaseUrl: 'https://pay.example',
    async findApiKey() { return { id: 'key-1', merchant_id: merchantId, key_hash: await digest(token), scopes: ['payments:write'], revoked_at: null } },
    async findMerchant() { return { status: 'active' } },
    async checkRateLimit(args) { calls.rate.push(args); return true },
    async createSession(args) {
      calls.creates.push(args)
      return { id: args.session_id, status: 'open', environment: args.environment, amount: args.amount, currency: 'KES', account_reference: args.account_reference, merchant_reference: args.merchant_reference, description: args.description, embed_origin: args.embed_origin, return_url: args.return_url, expires_at: '2026-11-29T10:30:00Z', created_at: '2026-11-29T10:00:00Z', replayed: false }
    },
    async getSession(mid, id) { return mid === merchantId && id === sessionId ? { id, status: 'paid', environment: 'test', amount: 120, currency: 'KES', destination_id: 'dst_1', account_reference: 'ORDER1001', merchant_reference: 'order-1001', description: null, embed_origin: null, return_url: null, attempt_count: 1, max_attempts: 3, expires_at: 'x', completed_at: 'y', created_at: 'z', payment: { id: 'pay_1', status: 'succeeded', mpesa_receipt: 'QK1', result_code: 0 } } : null },
    ...overrides,
  })
  return { handler, calls }
}

function post(payload, headers = {}) {
  return new Request('https://api.example/functions/v1/checkout-sessions', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  })
}

test('session ids are 256-bit capabilities in the documented shape', () => {
  const id = generateCheckoutSessionId('test')
  assert.match(id, SESSION_ID_RE)
  assert.notEqual(id, generateCheckoutSessionId('test'))
  assert.throws(() => generateCheckoutSessionId('prod'), RangeError)
  assert.equal(checkoutUrl('https://pay.example/', id), `https://pay.example/checkout/${id}`)
})

test('embed origin must be a bare https origin (localhost only for test)', () => {
  assert.equal(normalizeEmbedOrigin('https://Shop.Example.com/'), 'https://shop.example.com')
  assert.equal(normalizeEmbedOrigin('http://localhost:3000', 'test'), 'http://localhost:3000')
  assert.equal(normalizeEmbedOrigin(null), null)
  for (const bad of ['http://shop.example.com', 'https://shop.example.com/checkout', 'javascript:alert(1)', 'https://user:pw@shop.example.com', '*', 'https://localhost']) {
    assert.throws(() => normalizeEmbedOrigin(bad, 'test'), RangeError, bad)
  }
  assert.throws(() => normalizeEmbedOrigin('http://localhost:3000', 'live'), RangeError)
})

test('return url must be https without fragments or credentials', () => {
  assert.equal(normalizeReturnUrl('https://shop.example.com/thanks?o=1'), 'https://shop.example.com/thanks?o=1')
  assert.throws(() => normalizeReturnUrl('http://shop.example.com/thanks'), RangeError)
  assert.throws(() => normalizeReturnUrl('https://shop.example.com/#x'), RangeError)
  assert.throws(() => normalizeReturnUrl('javascript:alert(1)'), RangeError)
})

test('body validation fixes amount and references server-side', () => {
  const session = validateCheckoutSessionBody(body)
  assert.equal(session.amount, 120)
  assert.equal(session.expires_in_minutes, 30)
  assert.throws(() => validateCheckoutSessionBody({ ...body, amount: 120.5 }), RangeError)
  assert.throws(() => validateCheckoutSessionBody({ ...body, account_reference: 'WAY-TOO-LONG-REF' }), RangeError)
  assert.throws(() => validateCheckoutSessionBody({ ...body, currency: 'USD' }), RangeError)
  assert.throws(() => validateCheckoutSessionBody({ ...body, expires_in_minutes: 2 }), RangeError)
})

test('creates a session for the API key tenant and returns the hosted url', async () => {
  const { handler, calls } = merchantHandler()
  const response = await handler(post({ ...body, merchant_id: 'attacker' }, { 'idempotency-key': 'order-1001-try1' }))
  assert.equal(response.status, 201)
  const json = await response.json()
  assert.equal(json.object, 'checkout_session')
  assert.match(json.id, /^cs_test_/)
  assert.equal(json.url, `https://pay.example/checkout/${json.id}`)
  assert.equal(json.amount, 120)
  assert.equal(calls.creates[0].merchant_id, merchantId)
  assert.equal(calls.creates[0].idempotency_key, 'order-1001-try1')
  assert.equal(calls.creates[0].embed_origin, 'https://shop.example.com')
  assert.match(calls.creates[0].request_hash, /^[0-9a-f]{64}$/)
  assert.equal(calls.rate[0].bucket, 'checkout_sessions:key-1')
})

test('rejects bad keys, missing scope, browser origins and disabled intake', async () => {
  assert.equal((await merchantHandler().handler(post(body, { authorization: 'Bearer nope' }))).status, 401)
  const wrongKey = merchantHandler({ async findApiKey() { return { id: 'k', merchant_id: merchantId, key_hash: 'a'.repeat(64), scopes: ['payments:write'] } } })
  assert.equal((await wrongKey.handler(post(body))).status, 401)
  const readOnly = merchantHandler({ async findApiKey() { return { id: 'k', merchant_id: merchantId, key_hash: await digest(token), scopes: ['payments:read'] } } })
  assert.equal((await readOnly.handler(post(body))).status, 403)
  assert.equal((await merchantHandler().handler(post(body, { origin: 'https://shop.example.com' }))).status, 403)
  assert.equal((await merchantHandler({ enabled: false }).handler(post(body))).status, 503)
  assert.equal((await merchantHandler().handler(post({ ...body, embed_origin: 'http://shop.example.com' }))).status, 422)
  assert.equal((await merchantHandler({ async checkRateLimit() { return false } }).handler(post(body))).status, 429)
  const live = `mly_live_${'C'.repeat(40)}`
  assert.equal((await merchantHandler().handler(post(body, { authorization: `Bearer ${live}` }))).status, 403)
})

test('idempotency conflicts map to 409 and bad destinations to 422', async () => {
  const conflict = merchantHandler({ async createSession() { throw new CheckoutIdempotencyConflictError() } })
  assert.equal((await conflict.handler(post(body, { 'idempotency-key': 'order-1001-try1' }))).status, 409)
  const badDest = merchantHandler({ async createSession() { throw Object.assign(new Error('destination unavailable'), { code: '22023' }) } })
  assert.equal((await badDest.handler(post(body))).status, 422)
})

test('merchant can read back only its own session', async () => {
  const { handler } = merchantHandler()
  const get = (id) => handler(new Request(`https://api.example/functions/v1/checkout-sessions/${id}`, { headers: { authorization: `Bearer ${token}` } }))
  const ok = await get(sessionId)
  assert.equal(ok.status, 200)
  const json = await ok.json()
  assert.equal(json.status, 'paid')
  assert.equal(json.payment.mpesa_receipt, 'QK1')
  assert.equal((await get(`cs_test_${'y'.repeat(43)}`)).status, 404)
  assert.equal((await get('not-an-id')).status, 404)
})

// ---------------------------------------------------------------------------
const view = { id: sessionId, merchant_id: merchantId, status: 'open', environment: 'test', merchant_name: 'Shop', amount: 120, currency: 'KES', account_reference: 'ORDER1001', description: null, embed_origin: 'https://shop.example.com', return_url: null, expires_at: 'x', attempts_remaining: 3, payment: null }

function publicHandler(overrides = {}) {
  const calls = { starts: [], rate: [] }
  const handler = createPublicCheckoutHandler({
    enabled: true,
    liveEnabled: false,
    allowedOrigins: ['https://melyqra.melyqratech.site'],
    async getPublicSession(id) { return id === sessionId ? view : null },
    async startPayment(id, phone) { calls.starts.push({ id, phone }); return { outcome: 'started', payment_id: 'pay_1' } },
    async checkRateLimit(args) { calls.rate.push(args); return true },
    ...overrides,
  })
  return { handler, calls }
}

const site = 'https://melyqra.melyqratech.site'
const getView = (handler, id = sessionId, origin = site) => handler(new Request(`https://api.example/functions/v1/checkout/${id}`, { headers: origin ? { origin } : {} }))
const pay = (handler, payload, origin = site) => handler(new Request(`https://api.example/functions/v1/checkout/${sessionId}/pay`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(payload) }))

test('public view hides the merchant id and reports availability', async () => {
  const { handler } = publicHandler()
  const response = await getView(handler)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('access-control-allow-origin'), site)
  const json = await response.json()
  assert.equal(json.merchant_id, undefined)
  assert.equal(json.payments_available, true)
  assert.equal(publicSessionView(view).merchant_id, undefined)
  assert.equal((await getView(handler, `cs_test_${'z'.repeat(43)}`)).status, 404)
})

test('only the Melyqra site may drive the public endpoint from a browser', async () => {
  const { handler } = publicHandler()
  assert.equal((await getView(handler, sessionId, 'https://evil.example')).status, 403)
  assert.equal((await pay(handler, { phone: '0708374149' }, 'https://evil.example')).status, 403)
})

test('pay normalises the phone and starts exactly one payment', async () => {
  const { handler, calls } = publicHandler()
  const response = await pay(handler, { phone: '0708 374 149', amount: 1 })
  assert.equal(response.status, 202)
  assert.deepEqual(calls.starts, [{ id: sessionId, phone: '254708374149' }])
  assert.equal(calls.rate.at(-1).bucket, `checkout_pay:${sessionId}`)
  assert.equal((await pay(handler, { phone: '12345' })).status, 422)
})

test('pay maps session outcomes and switches', async () => {
  const outcome = (name) => publicHandler({ async startPayment() { return { outcome: name } } }).handler
  assert.equal((await pay(outcome('in_progress'), { phone: '0708374149' })).status, 202)
  assert.equal((await pay(outcome('already_paid'), { phone: '0708374149' })).status, 200)
  assert.equal((await pay(outcome('expired'), { phone: '0708374149' })).status, 410)
  assert.equal((await pay(outcome('attempts_exhausted'), { phone: '0708374149' })).status, 410)
  assert.equal((await pay(publicHandler({ enabled: false }).handler, { phone: '0708374149' })).status, 503)
  assert.equal((await pay(publicHandler({ async checkRateLimit() { return false } }).handler, { phone: '0708374149' })).status, 429)
  const liveView = publicHandler({ async getPublicSession() { return { ...view, environment: 'live' } } }).handler
  assert.equal((await pay(liveView, { phone: '0708374149' })).status, 503)
})

// ---------------------------------------------------------------------------
test('only /checkout/* is framable; everything else stays frame-ancestors none', () => {
  const headers = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8')
  const all = headers.indexOf('\n/*\n')
  const checkout = headers.indexOf('\n/checkout/*\n')
  assert.ok(all !== -1 && checkout > all, '/checkout/* must come after /* so detaches apply')
  const block = headers.slice(checkout, headers.indexOf('\n\n', checkout + 1))
  assert.match(block, /! X-Frame-Options/)
  assert.match(block, /! Content-Security-Policy/)
  assert.match(block, /frame-ancestors 'self' https:/)
  const globalBlock = headers.slice(all, headers.indexOf('\n\n', all + 1))
  assert.match(globalBlock, /frame-ancestors 'none'/)
  assert.match(globalBlock, /X-Frame-Options: DENY/)
})

test('embed script only trusts the checkout origin, iframe and session', () => {
  const source = readFileSync(new URL('../public/embed.js', import.meta.url), 'utf8')
  assert.match(source, /event\.origin !== CHECKOUT_ORIGIN/)
  assert.match(source, /event\.source !== iframe\.contentWindow/)
  assert.match(source, /data\.session_id !== sessionId/)
  assert.doesNotMatch(source, /mly_(test|live)_/)
})
