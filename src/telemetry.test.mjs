import assert from 'node:assert/strict'
import test from 'node:test'
import { cleanPath, createTelemetryHandler, sanitizeError, sanitizeEvent, scrubText } from '../supabase/functions/_shared/telemetry.mjs'

const ORIGIN = 'https://melyqra.melyqratech.site'

test('scrubText removes emails, phone numbers, JWTs, API keys and long tokens', () => {
  const text = scrubText('fail for jane.doe@example.co.ke 0712345678 +254798765432 eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0NTY3.abcdefghijklmno mly_live_abcdef123456 sb_secret_abcdefghijk ' + 'Zq'.repeat(24) + ' ' + 'ab12'.repeat(10), 1000)
  assert.doesNotMatch(text, /jane|0712345678|254798765432|eyJ|mly_live|sb_secret|ZqZqZq|ab12ab12/)
  assert.match(text, /\[email\].*\[phone\].*\[phone\].*\[jwt\].*\[key\].*\[key\].*\[token\].*\[hex\]/)
})

test('cleanPath drops query strings and fragments and collapses ids', () => {
  assert.equal(cleanPath('/reset-password?code=secret#access_token=abc'), '/reset-password')
  assert.equal(cleanPath('/checkout/cs_9f8e7d6c5b4a39281706f5e4d3c2b1a0'), '/checkout/:id')
  assert.equal(cleanPath('/app/payments/0b9c1f7e-1111-4222-8333-944445555666'), '/app/payments/:id')
  assert.equal(cleanPath('/privacy'), '/privacy')
  assert.equal(cleanPath('https://evil.example/'), null)
})

test('sanitizeEvent accepts only known events and strips own-site referrers', () => {
  const row = sanitizeEvent({ event: 'page_view', path: '/support?x=1', referrer: 'https://www.google.com/search?q=mpesa', utm_source: 'Twitter!', device: 'mobile', session_id: 'abcDEF123_-x' }, 'melyqra.melyqratech.site')
  assert.deepEqual(row, { event: 'page_view', path: '/support', referrer_host: 'www.google.com', utm_source: 'twitter', device: 'mobile', session_id: 'abcDEF123_-x' })
  assert.equal(sanitizeEvent({ event: 'page_view', path: '/', referrer: ORIGIN + '/x', session_id: 'abcdefgh' }, 'melyqra.melyqratech.site').referrer_host, null)
  assert.equal(sanitizeEvent({ event: 'drop_table', path: '/', session_id: 'abcdefgh' }), null)
  assert.equal(sanitizeEvent({ event: 'page_view', path: '/', session_id: 'bad id!' }), null)
})

test('sanitizeError scrubs and fingerprints consistently across line numbers', async () => {
  const a = await sanitizeError({ kind: 'error', message: 'TypeError: x is undefined for me@x.com', stack: 'TypeError\n    at render (https://melyqra.melyqratech.site/assets/index-abc.js:10:20)', path: '/app?token=1', release: 'abc123', device: 'desktop', browser: 'chrome' })
  const b = await sanitizeError({ kind: 'error', message: 'TypeError: x is undefined for me@x.com', stack: 'TypeError\n    at render (https://melyqra.melyqratech.site/assets/index-abc.js:99:1)', path: '/app', device: 'desktop' })
  assert.equal(a.fingerprint, b.fingerprint)
  assert.match(a.fingerprint, /^[0-9a-f]{32}$/)
  assert.doesNotMatch(a.message, /me@x\.com/)
  assert.equal(a.path, '/app')
  assert.equal(await sanitizeError({ message: '' }), null)
})

function harness({ allowed = true } = {}) {
  const events = []
  const errors = []
  const buckets = []
  const handle = createTelemetryHandler({
    allowedOrigins: () => [ORIGIN],
    insertEvent: async (row) => { events.push(row) },
    insertError: async (row) => { errors.push(row) },
    rateLimit: async (bucket) => { buckets.push(bucket); return allowed },
    salt: () => 'test-salt',
  })
  const post = (body, origin = ORIGIN, ip = '197.248.1.2') => handle(new Request('https://x.supabase.co/functions/v1/telemetry', { method: 'POST', headers: { origin, 'content-type': 'text/plain', 'cf-connecting-ip': ip }, body: typeof body === 'string' ? body : JSON.stringify(body) }))
  return { events, errors, buckets, post, handle }
}

test('handler stores a valid page view and never stores the IP address', async () => {
  const h = harness()
  const response = await h.post({ type: 'event', event: 'page_view', path: '/', device: 'desktop', session_id: 'abcdefgh12' })
  assert.equal(response.status, 204)
  assert.equal(response.headers.get('access-control-allow-origin'), ORIGIN)
  assert.equal(h.events.length, 1)
  assert.doesNotMatch(JSON.stringify(h.events) + h.buckets.join(), /197\.248/)
  assert.match(h.buckets[0], /^telemetry_event:[0-9a-f]{24}$/)
})

test('handler stores scrubbed error reports', async () => {
  const h = harness()
  const response = await h.post({ type: 'error', kind: 'unhandledrejection', message: 'Failed for 0712345678', path: '/app' })
  assert.equal(response.status, 204)
  assert.equal(h.errors[0].message, 'Failed for [phone]')
})

test('handler rejects other origins, bad JSON, oversize bodies, wrong methods and rate-limited visitors', async () => {
  const h = harness()
  assert.equal((await h.post({ type: 'event' }, 'https://evil.example')).status, 403)
  assert.equal((await h.post('{not json')).status, 400)
  assert.equal((await h.post('x'.repeat(9000))).status, 413)
  assert.equal((await h.post({ type: 'event', event: 'nope', path: '/', session_id: 'abcdefgh' })).status, 422)
  assert.equal((await h.handle(new Request('https://x.supabase.co/telemetry', { method: 'GET', headers: { origin: ORIGIN } }))).status, 405)
  const limited = harness({ allowed: false })
  assert.equal((await limited.post({ type: 'event', event: 'page_view', path: '/', session_id: 'abcdefgh' })).status, 429)
  assert.equal(h.events.length + h.errors.length, 0)
})

test('handler answers CORS preflight for allowed origins', async () => {
  const h = harness()
  const response = await h.handle(new Request('https://x.supabase.co/telemetry', { method: 'OPTIONS', headers: { origin: ORIGIN } }))
  assert.equal(response.status, 204)
  assert.equal(response.headers.get('access-control-allow-origin'), ORIGIN)
})
