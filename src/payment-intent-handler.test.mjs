import test from 'node:test'
import assert from 'node:assert/strict'
import { createPaymentIntentHandler, IdempotencyConflictError, mapIntentRpcError, paymentIntentsAvailable, rateLimitForKey, retryAfterSeconds } from '../supabase/functions/_shared/payment-intent-handler.mjs'
import { generateMerchantApiKey, sha256Bytes } from '../supabase/functions/_shared/payment-core.mjs'
import { DarajaCallError, createDarajaAdapter, decryptDestinationPasskey, darajaTimestamp, encryptDestinationPasskey } from '../supabase/functions/_shared/daraja-adapter.mjs'
import { createDarajaDispatchHandler } from '../supabase/functions/_shared/daraja-dispatch-handler.mjs'

const token = `mly_test_${'A'.repeat(40)}`
const merchantId = '9f412f62-3293-4a3b-ad0c-a3dc38b45912'
const input = {
  amount: 300,
  phone: '0712 345 678',
  destination_id: 'daraja-destination-1',
  account_reference: 'INV-123',
  merchant_reference: 'order_123',
  description: 'Invoice 123',
}

async function digest(value) {
  return [...await sha256Bytes(value)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function makeHandler(overrides = {}) {
  const calls = { writes: [], marked: [] }
  const deps = {
    enabled: true,
    workerEnabled: true,
    liveEnabled: false,
    allowedOrigins: ['https://merchant.example'],
    async findApiKey(prefix) {
      assert.equal(prefix, token.slice(0, 16))
      return { id: 'key-1', merchant_id: merchantId, key_hash: await digest(token), scopes: ['payments:write'], revoked_at: null }
    },
    async findMerchant(id) { assert.equal(id, merchantId); return { status: 'active' } },
    async writeIntent(args) { calls.writes.push(args); return { payment_id: 'pay_1', status: 'created', created_at: '2026-11-26T00:00:00Z', replayed: false } },
    async markApiKeyUsed(id) { calls.marked.push(id) },
    async checkRateLimit(args) { calls.rate = (calls.rate ?? []).concat([args]); return true },
    ...overrides,
  }
  return { handler: createPaymentIntentHandler(deps), calls }
}

function makeRequest({ body = input, headers = {}, method = 'POST' } = {}) {
  return new Request('https://api.example/functions/v1/payment-intents', {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'idempotency-key': 'idem-key-0001', origin: 'https://merchant.example', ...headers },
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  })
}

test('creates a validated intent from the API key tenant and ignores caller-supplied tenant identity', async () => {
  const { handler, calls } = makeHandler()
  const response = await handler(makeRequest({ body: { ...input, merchant_id: 'attacker-selected-merchant' } }))
  assert.equal(response.status, 202)
  assert.deepEqual(await response.json(), { id: 'pay_1', status: 'created', created_at: '2026-11-26T00:00:00Z', replayed: false })
  assert.equal(calls.writes[0].merchant_id, merchantId)
  assert.equal(calls.writes[0].phone, '254712345678')
  assert.equal(calls.writes[0].account_reference, 'INV-123')
  assert.equal(calls.marked[0], 'key-1')
})

test('rejects revoked, wrong, or under-scoped API keys before writing', async () => {
  for (const apiKey of [
    { id: 'key', merchant_id: merchantId, key_hash: await digest('wrong'), scopes: ['payments:write'], revoked_at: null },
    { id: 'key', merchant_id: merchantId, key_hash: await digest(token), scopes: ['payments:read'], revoked_at: null },
    { id: 'key', merchant_id: merchantId, key_hash: await digest(token), scopes: ['payments:write'], revoked_at: '2026-01-01' },
  ]) {
    const { handler, calls } = makeHandler({ async findApiKey() { return apiKey } })
    const response = await handler(makeRequest())
    assert.ok([401, 403].includes(response.status))
    assert.equal(calls.writes.length, 0)
  }
})

test('rejects invalid origins, methods, payloads and idempotency keys', async () => {
  const { handler, calls } = makeHandler()
  assert.equal((await handler(makeRequest({ headers: { origin: 'https://evil.example' } }))).status, 403)
  assert.equal((await handler(makeRequest({ method: 'GET' }))).status, 405)
  assert.equal((await handler(makeRequest({ body: { ...input, amount: 1.5 } }))).status, 422)
  assert.equal((await handler(makeRequest({ headers: { 'idempotency-key': 'bad' } }))).status, 400)
  assert.equal((await handler(makeRequest({ body: { ...input, description: 'x'.repeat(9000) } }))).status, 413)
  assert.equal(calls.writes.length, 0)
})

test('sandbox defaults enable payment intake while explicit off switches and production remain closed', async () => {
  assert.equal(paymentIntentsAvailable({}), true)
  assert.equal(paymentIntentsAvailable({ DARAJA_ENVIRONMENT: 'sandbox' }), true)
  assert.equal(paymentIntentsAvailable({ PAYMENT_INTENTS_ENABLED: 'false' }), false)
  assert.equal(paymentIntentsAvailable({ DARAJA_STK_WORKER_ENABLED: 'false' }), false)
  assert.equal(paymentIntentsAvailable({ DARAJA_ENVIRONMENT: 'production' }), false)
  assert.equal(paymentIntentsAvailable({ DARAJA_ENVIRONMENT: 'production', PAYMENT_INTENTS_ENABLED: 'true', DARAJA_STK_WORKER_ENABLED: 'true' }), true)
  const disabled = makeHandler({ enabled: false })
  assert.equal((await disabled.handler(makeRequest())).status, 503)
  const workerDown = makeHandler({ workerEnabled: false })
  assert.equal((await workerDown.handler(makeRequest())).status, 503)
})

test('rejects live keys while the independent live-payment switch is off', async () => {
  const liveKey = await generateMerchantApiKey('live')
  const { handler, calls } = makeHandler({ liveEnabled: false })
  const response = await handler(makeRequest({ headers: { authorization: `Bearer ${liveKey.token}` } }))
  assert.equal(response.status, 403)
  assert.deepEqual(calls.writes, [])
})

test('returns a conflict when idempotency key is reused with different request data', async () => {
  const { handler } = makeHandler({ async writeIntent() { throw new IdempotencyConflictError() } })
  const response = await handler(makeRequest({ body: { ...input, amount: 301 } }))
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), { error: 'idempotency_key_conflict' })
})

test('responds to preflight only for an allowlisted origin', async () => {
  const { handler } = makeHandler()
  const response = await handler(makeRequest({ method: 'OPTIONS' }))
  assert.equal(response.status, 204)
  assert.equal(response.headers.get('access-control-allow-origin'), 'https://merchant.example')
})

function testKey() {
  const raw = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...raw)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function darajaConfig(overrides = {}) {
  const encryptionKey = testKey()
  return {
    environment: 'sandbox',
    productionEnabled: false,
    consumerKey: 'sandbox-consumer-key',
    consumerSecret: 'sandbox-consumer-secret',
    callbackUrl: 'https://api.melyqra.example/functions/v1/daraja-callback',
    destinationKeyring: { activeKeyId: 'test-key', keys: { 'test-key': encryptionKey } },
    ...overrides,
  }
}

test('encrypts destination passkeys with versioning and destination-bound AES-GCM authentication', async () => {
  const key = testKey()
  const keyring = { activeKeyId: 'key-a', keys: { 'key-a': key } }
  const envelope = await encryptDestinationPasskey('sensitive-passkey-value', 'dest-1', keyring)
  assert.match(envelope, /^v1\.key-a\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
  assert.equal(await decryptDestinationPasskey(envelope, 'dest-1', keyring), 'sensitive-passkey-value')
  await assert.rejects(() => decryptDestinationPasskey(envelope, 'dest-2', keyring), /authentication failed/)
  await assert.rejects(() => decryptDestinationPasskey(envelope, 'dest-1', { activeKeyId: 'key-b', keys: { 'key-b': testKey() } }), /Unknown destination encryption key version/)
  await assert.rejects(() => decryptDestinationPasskey(envelope, 'dest-1', { activeKeyId: 'key-a', keys: { 'key-a': testKey() } }), /authentication failed/)
  await assert.rejects(() => decryptDestinationPasskey('legacy-or-plaintext', 'dest-1', key), /Unsupported/)

  const rotated = { activeKeyId: 'key-b', keys: { 'key-a': key, 'key-b': testKey() } }
  assert.equal(await decryptDestinationPasskey(envelope, 'dest-1', rotated), 'sensitive-passkey-value')
  const newEnvelope = await encryptDestinationPasskey('new-passkey-value', 'dest-1', rotated)
  assert.equal(newEnvelope.split('.')[1], 'key-b')
})

test('builds a sandbox STK request with the verified Daraja field contract', async () => {
  const config = darajaConfig()
  const destination = { id: 'dest-1', type: 'paybill', shortcode: '123456', passkey_encrypted: await encryptDestinationPasskey('sandbox-passkey-value', 'dest-1', config.destinationKeyring) }
  const calls = []
  const adapter = createDarajaAdapter(config, {
    now: () => new Date('2026-11-26T00:00:00.000Z'),
    async fetchImpl(url, init) {
      calls.push({ url, init })
      if (url.includes('/oauth/')) return Response.json({ access_token: 'opaque-access-token-value', expires_in: '3600' })
      return Response.json({ ResponseCode: '0', MerchantRequestID: 'merchant-request-1', CheckoutRequestID: 'checkout-request-1' })
    },
  })
  const result = await adapter.initiateStkPush({ destination, payment: { amount: 1200, phone: '0712345678', account_reference: 'INV-123', description: 'Monthly invoice' } })
  assert.deepEqual(result, { merchantRequestId: 'merchant-request-1', checkoutRequestId: 'checkout-request-1', responseCode: '0' })
  assert.equal(calls[0].url, 'https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials')
  assert.equal(calls[1].url, 'https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest')
  const stk = JSON.parse(calls[1].init.body)
  assert.equal(stk.BusinessShortCode, '123456')
  assert.equal(stk.TransactionType, 'CustomerPayBillOnline')
  assert.equal(stk.PhoneNumber, '254712345678')
  assert.equal(stk.Timestamp, '20261126030000')
  assert.equal(stk.TransactionDesc, 'Monthly invoi')
  assert.match(stk.Password, /^[A-Za-z0-9+/]+=*$/)
  assert.equal(JSON.stringify(result).includes(config.consumerSecret), false)
})

test('does not blindly retry an ambiguous STK submission timeout', async () => {
  const config = darajaConfig()
  const destination = { id: 'dest-1', type: 'buygoods', shortcode: '654321', passkey_encrypted: await encryptDestinationPasskey('sandbox-passkey-value', 'dest-1', config.destinationKeyring) }
  let stkCalls = 0
  const adapter = createDarajaAdapter(config, {
    async fetchImpl(url) {
      if (url.includes('/oauth/')) return Response.json({ access_token: 'opaque-access-token-value', expires_in: '3600' })
      stkCalls += 1
      throw new Error('network timeout after request send')
    },
  })
  await assert.rejects(() => adapter.initiateStkPush({ destination, payment: { amount: 200, phone: '0712345678', account_reference: 'A-1' } }), (error) => error instanceof DarajaCallError && error.code === 'DARAJA_STK_SUBMISSION_UNKNOWN' && error.ambiguous)
  assert.equal(stkCalls, 1)
})

test('rejects production and unsafe callback URLs unless production is explicitly enabled', () => {
  assert.throws(() => createDarajaAdapter(darajaConfig({ environment: 'production' })), /production is disabled/)
  assert.throws(() => createDarajaAdapter(darajaConfig({ callbackUrl: 'http://localhost/callback' })), /HTTPS/)
  assert.throws(() => createDarajaAdapter(darajaConfig({ callbackUrl: 'https://user:secret@host.example/callback' })), /HTTPS/)
  assert.equal(darajaTimestamp(new Date('2026-11-26T00:00:00.000Z')), '20261126030000')
})

function makeDispatchHandler(overrides = {}) {
  const calls = { submitted: 0, finished: [] }
  const job = { job_id: 'job-1', payment_id: 'pay-1', merchant_id: merchantId, attempts: 1 }
  const payment = { id: 'pay-1', merchant_id: merchantId, amount: 300, phone: '254712345678', account_reference: 'INV-1', status: 'created' }
  const destination = { id: 'dest-1', merchant_id: merchantId, type: 'paybill', shortcode: '123456', passkey_encrypted: 'v1.iv.cipher', status: 'active' }
  const handler = createDarajaDispatchHandler({
    enabled: true,
    workerSecret: 'worker-secret-value-with-more-than-32-characters',
    async reapStaleJobs() {},
    async claimJob() { return job },
    async loadPaymentDestination() { return { payment, destination } },
    async submit() { calls.submitted += 1; return { merchantRequestId: 'merchant-request-1', checkoutRequestId: 'checkout-request-1' } },
    async finishJob(args) { calls.finished.push(args); return { job_status: args.outcome } },
    ...overrides,
  })
  return { handler, calls }
}

function makeDispatchRequest(secret = 'worker-secret-value-with-more-than-32-characters', overrides = {}) {
  return new Request('https://api.example/functions/v1/daraja-dispatch', {
    method: 'POST',
    headers: { 'x-melyqra-worker-secret': secret, ...overrides },
  })
}

test('dispatches one claimed payment and commits Safaricom correlation IDs before acknowledging', async () => {
  const { handler, calls } = makeDispatchHandler()
  const response = await handler(makeDispatchRequest())
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { processed: true, result: 'submitted' })
  assert.equal(calls.submitted, 1)
  assert.deepEqual(calls.finished[0], {
    job_id: 'job-1', outcome: 'submitted', merchant_request_id: 'merchant-request-1', checkout_request_id: 'checkout-request-1',
  })
})

test('requires the independent worker secret and rejects browser-origin calls', async () => {
  const { handler, calls } = makeDispatchHandler()
  assert.equal((await handler(makeDispatchRequest('incorrect-worker-secret-with-more-than-32-characters'))).status, 401)
  assert.equal((await handler(makeDispatchRequest(undefined, { origin: 'https://attacker.example' }))).status, 405)
  assert.equal(calls.submitted, 0)
})

test('does not claim queued payments while dispatch is disabled', async () => {
  let claims = 0
  const { handler } = makeDispatchHandler({ enabled: false, async claimJob() { claims += 1; return null } })
  const response = await handler(makeDispatchRequest())
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'daraja_worker_disabled' })
  assert.equal(claims, 0)
})

test('moves ambiguous sends to manual reconciliation without retrying', async () => {
  const { handler, calls } = makeDispatchHandler({ async submit() { throw new DarajaCallError('DARAJA_STK_SUBMISSION_UNKNOWN', { ambiguous: true }) } })
  const response = await handler(makeDispatchRequest())
  assert.equal(response.status, 200)
  assert.deepEqual(calls.finished[0], { job_id: 'job-1', outcome: 'ambiguous', error_code: 'DARAJA_STK_SUBMISSION_UNKNOWN', retry_delay_seconds: 30 })
})

test('retries only explicitly safe provider errors with capped exponential delay', async () => {
  const { handler, calls } = makeDispatchHandler({
    async claimJob() { return { job_id: 'job-1', payment_id: 'pay-1', merchant_id: merchantId, attempts: 6 } },
    async submit() { throw new DarajaCallError('DARAJA_AUTH_HTTP_ERROR', { retryable: true }) },
  })
  await handler(makeDispatchRequest())
  assert.deepEqual(calls.finished[0], { job_id: 'job-1', outcome: 'retry', error_code: 'DARAJA_AUTH_HTTP_ERROR', retry_delay_seconds: 900 })
})

test('does not retry after Safaricom accepted a request but the database commit failed', async () => {
  const { handler, calls } = makeDispatchHandler({ async finishJob() { throw new Error('database unavailable') } })
  const response = await handler(makeDispatchRequest())
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'submission_reconciliation_required' })
  assert.equal(calls.submitted, 1)
})

test('create_payment_intent 23505 replay error maps to a 409 idempotency conflict', async () => {
  const rpcError = { code: '23505', message: 'idempotency key reused with different request' }
  assert.ok(mapIntentRpcError(rpcError) instanceof IdempotencyConflictError)
  const other = { code: '23505', message: 'duplicate key value violates unique constraint' }
  assert.equal(mapIntentRpcError(other), other)
  const { handler } = makeHandler({ async writeIntent() { throw mapIntentRpcError(rpcError) } })
  const res = await handler(makeRequest({ body: { ...input, amount: 301 } }))
  assert.equal(res.status, 409)
  assert.equal((await res.json()).error, 'idempotency_key_conflict')
})

test('payment intents default on only for sandbox and respect explicit off switches', async () => {
  const { paymentIntentsAvailable } = await import('../supabase/functions/_shared/payment-intent-handler.mjs')
  assert.equal(paymentIntentsAvailable({}), true)
  assert.equal(paymentIntentsAvailable({ DARAJA_ENVIRONMENT: 'sandbox' }), true)
  assert.equal(paymentIntentsAvailable({ PAYMENT_INTENTS_ENABLED: 'false' }), false)
  assert.equal(paymentIntentsAvailable({ DARAJA_STK_WORKER_ENABLED: 'false' }), false)
  assert.equal(paymentIntentsAvailable({ PAYMENT_INTENTS_ENABLED: '1', DARAJA_STK_WORKER_ENABLED: 'true' }), false)
  assert.equal(paymentIntentsAvailable({ DARAJA_ENVIRONMENT: 'production' }), false)
  assert.equal(paymentIntentsAvailable({ DARAJA_ENVIRONMENT: 'production', PAYMENT_INTENTS_ENABLED: 'true', DARAJA_STK_WORKER_ENABLED: 'true' }), true)
  const env = new Map([['DARAJA_ENVIRONMENT', 'sandbox']])
  assert.equal(paymentIntentsAvailable({ get: (k) => env.get(k) }), true)
})

test('rate limits per API key using the key\'s configured limit, before reading the body', async () => {
  const seen = []
  const { handler, calls } = makeHandler({
    async findApiKey() { return { id: 'key-9', merchant_id: merchantId, key_hash: await digest(token), scopes: ['payments:write'], revoked_at: null, rate_limit_per_minute: 5 } },
    async checkRateLimit(args) { seen.push(args); return false },
    now: () => Date.UTC(2026, 10, 27, 10, 0, 45),
  })
  const response = await handler(makeRequest({ body: '{not json' }))
  assert.equal(response.status, 429)
  assert.deepEqual(await response.json(), { error: 'rate_limited' })
  assert.equal(response.headers.get('retry-after'), '15')
  assert.deepEqual(seen, [{ merchant_id: merchantId, bucket: 'payment_intents:key-9', limit: 5, window_seconds: 60 }])
  assert.equal(calls.writes.length, 0)
})

test('rate limiter missing or failing fails closed with 503 and no write', async () => {
  for (const checkRateLimit of [undefined, async () => { throw new Error('db down') }]) {
    const { handler, calls } = makeHandler({ checkRateLimit })
    const response = await handler(makeRequest())
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { error: 'rate_limit_unavailable' })
    assert.equal(calls.writes.length, 0)
  }
})

test('allowed requests pass the default limit when the key has none', async () => {
  const { handler, calls } = makeHandler()
  const response = await handler(makeRequest())
  assert.equal(response.status, 202)
  assert.equal(calls.rate[0].limit, 120)
  assert.equal(rateLimitForKey({ rate_limit_per_minute: 0 }), 120)
  assert.equal(rateLimitForKey({ rate_limit_per_minute: 30 }), 30)
  assert.equal(retryAfterSeconds(Date.UTC(2026, 0, 1, 0, 0, 0)), 60)
  assert.equal(retryAfterSeconds(Date.UTC(2026, 0, 1, 0, 0, 59, 900)), 1)
})

test('trims copied Daraja credentials before Basic authentication and reports safe HTTP status', async () => {
  const config = darajaConfig({ consumerKey: '  sandbox-consumer-key\n', consumerSecret: '\nsandbox-consumer-secret  ' })
  const destination = { id: 'dest-1', type: 'paybill', shortcode: '123456', passkey_encrypted: await encryptDestinationPasskey('sandbox-passkey-value', 'dest-1', config.destinationKeyring) }
  let authorization
  const adapter = createDarajaAdapter(config, {
    async fetchImpl(_url, init) {
      authorization = init.headers.authorization
      return new Response(JSON.stringify({ error: 'invalid_client' }), { status: 401, headers: { 'content-type': 'application/json' } })
    },
  })
  await assert.rejects(
    () => adapter.initiateStkPush({ destination, payment: { amount: 120, phone: '0712345678', account_reference: 'INV-1' } }),
    (error) => error instanceof DarajaCallError && error.code === 'DARAJA_AUTH_INVALID_CLIENT' && error.retryable === false,
  )
  assert.equal(authorization, `Basic ${btoa('sandbox-consumer-key:sandbox-consumer-secret')}`)
})

test('classifies Daraja OAuth invalid-client errors without retaining provider response text', async () => {
  const config = darajaConfig()
  const destination = { id: 'dest-1', type: 'paybill', shortcode: '123456', passkey_encrypted: await encryptDestinationPasskey('sandbox-passkey-value', 'dest-1', config.destinationKeyring) }
  const adapter = createDarajaAdapter(config, {
    async fetchImpl() {
      return Response.json({ error: 'invalid_client', error_description: 'Client authentication failed for supplied credentials' }, { status: 400 })
    },
  })
  await assert.rejects(
    () => adapter.initiateStkPush({ destination, payment: { amount: 1, phone: '0712345678', account_reference: 'TEST' } }),
    (error) => error instanceof DarajaCallError && error.code === 'DARAJA_AUTH_INVALID_CLIENT' && !error.message.includes('supplied credentials'),
  )
})

test('preserves only a sanitized provider error code from nonstandard OAuth responses', async () => {
  const config = darajaConfig()
  const destination = { id: 'dest-1', type: 'paybill', shortcode: '123456', passkey_encrypted: await encryptDestinationPasskey('sandbox-passkey-value', 'dest-1', config.destinationKeyring) }
  const adapter = createDarajaAdapter(config, {
    async fetchImpl() { return new Response(JSON.stringify({ code: '400.002.02', detail: 'sensitive provider text' }), { status: 400 }) },
  })
  await assert.rejects(
    () => adapter.initiateStkPush({ destination, payment: { amount: 1, phone: '0712345678', account_reference: 'TEST' } }),
    (error) => error instanceof DarajaCallError && error.code === 'DARAJA_AUTH_PROVIDER_400_002_02' && !error.message.includes('sensitive'),
  )
})

test('classifies unknown JSON OAuth response shapes using field names only', async () => {
  const config = darajaConfig()
  const destination = { id: 'dest-1', type: 'paybill', shortcode: '123456', passkey_encrypted: await encryptDestinationPasskey('sandbox-passkey-value', 'dest-1', config.destinationKeyring) }
  const adapter = createDarajaAdapter(config, {
    async fetchImpl() { return Response.json({ requestId: 'secret-request-id', status: 'Bad Request' }, { status: 400 }) },
  })
  await assert.rejects(
    () => adapter.initiateStkPush({ destination, payment: { amount: 1, phone: '0712345678', account_reference: 'TEST' } }),
    (error) => error instanceof DarajaCallError && error.code === 'DARAJA_AUTH_HTTP_400_BODY_JSON_FIELDS_REQUESTID_STATUS' && !error.message.includes('secret-request-id'),
  )
})
