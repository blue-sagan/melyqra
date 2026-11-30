import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { inspectDarajaConfig, runDarajaCheck } from '../supabase/functions/_shared/daraja-check.mjs'
import { encryptDestinationPasskey } from '../supabase/functions/_shared/daraja-adapter.mjs'
import { describePaymentProgress, explainDarajaCode, explainResultCode } from '../supabase/functions/_shared/daraja-explain.mjs'

const KEY = Buffer.alloc(32, 7).toString('base64url')
const OTHER_KEY = Buffer.alloc(32, 9).toString('base64url')
const keyring = { activeKeyId: 'k1', keys: { k1: KEY } }
const goodEnv = {
  DARAJA_ENVIRONMENT: 'sandbox',
  DARAJA_CONSUMER_KEY: 'consumer-key-value',
  DARAJA_CONSUMER_SECRET: 'consumer-secret-value',
  DARAJA_CALLBACK_URL: 'https://abc.supabase.co/functions/v1/daraja-callback?token=s3cret',
}

function fakeFetch(status, body = '') {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response(body, { status, headers: body.startsWith('{') ? { 'content-type': 'application/json' } : {} })
  }
  impl.calls = calls
  return impl
}

async function destination(id = 'dst_test01', passkey = 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919', ring = keyring) {
  return { id, type: 'paybill', shortcode: '174379', status: 'active', passkey_encrypted: await encryptDestinationPasskey(passkey, id, ring) }
}

test('config inspection reports every missing piece and the worker default', () => {
  assert.deepEqual(inspectDarajaConfig(goodEnv, keyring), { environment: 'sandbox', problems: [], workerEnabled: true })
  const bad = inspectDarajaConfig({ DARAJA_ENVIRONMENT: 'production', DARAJA_CALLBACK_URL: 'http://x.example/cb' }, {})
  assert.deepEqual(bad.problems, ['DARAJA_CONFIG_PRODUCTION_DISABLED', 'DARAJA_CONFIG_MISSING_CONSUMER_KEY', 'DARAJA_CONFIG_MISSING_CONSUMER_SECRET', 'DARAJA_CONFIG_BAD_CALLBACK', 'DARAJA_CONFIG_KEYRING'])
  assert.equal(bad.workerEnabled, false, 'production never defaults the worker on')
  assert.equal(inspectDarajaConfig({ ...goodEnv, DARAJA_STK_WORKER_ENABLED: 'false' }, keyring).workerEnabled, false)
  assert.deepEqual(inspectDarajaConfig({ ...goodEnv, DARAJA_CALLBACK_URL: 'https://abc.supabase.co/functions/v1/other' }, keyring).problems, ['DARAJA_CONFIG_BAD_CALLBACK'])
})

test('a healthy setup passes every check and calls only the sandbox OAuth endpoint', async () => {
  const fetchImpl = fakeFetch(200, JSON.stringify({ access_token: 'token-value-long-enough', expires_in: '3599' }))
  const report = await runDarajaCheck({ env: goodEnv, keyring, destinations: [await destination()], fetchImpl })
  assert.equal(report.ok, true)
  assert.equal(report.environment, 'sandbox')
  assert.deepEqual(report.checks.map((item) => [item.id, item.ok]), [['config', true], ['worker', true], ['oauth', true], ['destination', true]])
  assert.equal(fetchImpl.calls.length, 1, 'never sends an STK push')
  assert.equal(fetchImpl.calls[0].url, 'https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials')
  assert.match(fetchImpl.calls[0].init.headers.authorization, /^Basic /)
})

test('rejected credentials surface the classified OAuth code and nothing secret', async () => {
  const fetchImpl = fakeFetch(400, '')
  const report = await runDarajaCheck({ env: goodEnv, keyring, destinations: [await destination()], fetchImpl })
  assert.equal(report.ok, false)
  const oauth = report.checks.find((item) => item.id === 'oauth')
  assert.equal(oauth.code, 'DARAJA_AUTH_HTTP_400_BODY_EMPTY')
  const text = JSON.stringify(report)
  for (const secret of ['consumer-key-value', 'consumer-secret-value', 's3cret', 'bfb279f9', 'v1.k1.']) assert.doesNotMatch(text, new RegExp(secret))
  assert.match(explainDarajaCode(oauth.code).title, /rejected the consumer key or secret/)
})

test('missing credentials skip the network call; bad callback/keyring do not mask the credential result', async () => {
  const none = fakeFetch(200, '{}')
  const missing = await runDarajaCheck({ env: { DARAJA_ENVIRONMENT: 'sandbox' }, keyring, destinations: [], fetchImpl: none })
  assert.equal(none.calls.length, 0)
  assert.equal(missing.checks.find((item) => item.id === 'oauth').code, 'DARAJA_CONFIG_MISSING_CREDENTIALS')
  assert.equal(missing.checks.find((item) => item.id === 'destinations').code, 'DARAJA_NO_ACTIVE_DESTINATION')

  const ok = fakeFetch(200, JSON.stringify({ access_token: 'token-value-long-enough', expires_in: 3599 }))
  const partial = await runDarajaCheck({ env: { ...goodEnv, DARAJA_CALLBACK_URL: '' }, keyring: {}, destinations: [], fetchImpl: ok })
  assert.equal(partial.checks.find((item) => item.id === 'oauth').ok, true)
  assert.deepEqual(partial.checks.find((item) => item.id === 'config').codes, ['DARAJA_CONFIG_MISSING_CALLBACK', 'DARAJA_CONFIG_KEYRING'])
})

test('a passkey encrypted under a different key is reported unreadable; inactive shortcodes are skipped', async () => {
  const fetchImpl = fakeFetch(200, JSON.stringify({ access_token: 'token-value-long-enough', expires_in: 3599 }))
  const foreign = await destination('dst_foreign', 'passkey-value-123', { activeKeyId: 'k9', keys: { k9: OTHER_KEY } })
  const inactive = { ...(await destination('dst_off')), status: 'disabled' }
  const report = await runDarajaCheck({ env: goodEnv, keyring, destinations: [foreign, inactive], fetchImpl })
  const rows = report.checks.filter((item) => item.id === 'destination')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].code, 'DARAJA_DESTINATION_PASSKEY_UNREADABLE')
  assert.equal(rows[0].shortcode, '174379')
})

test('every code the gateway can produce has a human explanation', () => {
  for (const code of ['DARAJA_AUTH_HTTP_400', 'DARAJA_AUTH_HTTP_400_BODY_EMPTY', 'DARAJA_AUTH_HTTP_ERROR', 'DARAJA_AUTH_INVALID_CLIENT', 'DARAJA_AUTH_ACCESS_DENIED', 'DARAJA_AUTH_TRANSPORT_ERROR', 'DARAJA_AUTH_HTTP_503_BODY_TEXT', 'DARAJA_AUTH_PROVIDER_X', 'DARAJA_STK_REJECTED', 'DARAJA_STK_SUBMISSION_UNKNOWN', 'DARAJA_WORKER_DISABLED', 'DARAJA_CONFIG_MISSING_CALLBACK', 'DARAJA_DESTINATION_PASSKEY_UNREADABLE']) {
    const { title, hint } = explainDarajaCode(code)
    assert.ok(title.length > 5 && hint.length > 10, code)
    assert.notEqual(title, 'Payment provider error', code)
  }
  assert.match(explainDarajaCode('DARAJA_AUTH_HTTP_503_BODY_TEXT').title, /busy or down/)
  assert.match(explainResultCode(1032), /cancelled/)
  assert.match(explainResultCode('2001'), /wrong M-Pesa PIN/)
  assert.match(explainResultCode(null), /did not go through/)
})

test('progress model follows a payment from creation to each outcome', () => {
  const states = (model) => model.steps.map((step) => step.state).join(',')

  const queued = describePaymentProgress({ status: 'created', checkout_request_id_present: false, job: { status: 'queued', attempts: 0, last_error_code: null } })
  assert.equal(queued.phase, 'working')
  assert.equal(states(queued), 'done,current,todo,todo')

  const retrying = describePaymentProgress({ status: 'created', job: { status: 'queued', attempts: 1, last_error_code: 'DARAJA_AUTH_TRANSPORT_ERROR' } })
  assert.equal(retrying.headline, 'Retrying…')

  const waiting = describePaymentProgress({ status: 'pending', checkout_request_id_present: true, job: { status: 'completed', attempts: 1, last_error_code: null } })
  assert.equal(states(waiting), 'done,done,current,todo')
  assert.equal(waiting.headline, 'Waiting for the customer')

  const paid = describePaymentProgress({ status: 'succeeded', checkout_request_id_present: true, mpesa_receipt: 'TKA1B2C3D4' })
  assert.equal(paid.phase, 'paid')
  assert.equal(states(paid), 'done,done,done,done')
  assert.match(paid.detail, /TKA1B2C3D4/)

  const cancelled = describePaymentProgress({ status: 'cancelled', checkout_request_id_present: true, result_code: 1032 })
  assert.equal(cancelled.phase, 'failed')
  assert.equal(states(cancelled), 'done,done,failed,todo')
  assert.match(cancelled.detail, /cancelled the M-Pesa prompt/)

  // The real failure seen in production: Safaricom rejected the OAuth login.
  const neverSent = describePaymentProgress({ status: 'failed', checkout_request_id_present: false, result_code: null, job: { status: 'failed', attempts: 1, last_error_code: 'DARAJA_AUTH_HTTP_400_BODY_EMPTY' } })
  assert.equal(states(neverSent), 'done,failed,todo,todo')
  assert.match(neverSent.headline, /rejected the consumer key or secret/)
  assert.equal(neverSent.code, 'DARAJA_AUTH_HTTP_400_BODY_EMPTY')

  const unknown = describePaymentProgress({ status: 'created', job: { status: 'unknown', attempts: 1, last_error_code: 'DARAJA_STK_SUBMISSION_UNKNOWN' } })
  assert.match(unknown.detail, /checks with Safaricom automatically/)
})

test('server routes: connection test is owner/admin-only and rate limited; status snapshot hides the checkout request id', () => {
  const admin = readFileSync(new URL('../supabase/functions/merchant-admin/index.ts', import.meta.url), 'utf8')
  const block = admin.slice(admin.indexOf("parts[0] === 'daraja-check'"), admin.indexOf('// ---- Audit trail'))
  assert.match(block, /context\.can\('destinations:manage'\)/)
  assert.match(block, /check_api_rate_limit/)
  assert.match(block, /runDarajaCheck\(/)

  const payments = readFileSync(new URL('../supabase/functions/payments/index.ts', import.meta.url), 'utf8')
  const status = payments.slice(payments.indexOf("parts[1] === 'status'"), payments.indexOf("if (request.method === 'GET' && parts.length === 1)"))
  assert.match(status, /\.eq\('merchant_id', context\.merchantId\)/)
  assert.match(status, /checkout_request_id_present: Boolean\(checkoutRequestId\)/)
  assert.doesNotMatch(status, /callback_data|idempotency_key|request_body_hash/)
})
