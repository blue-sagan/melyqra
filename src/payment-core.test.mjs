import test from 'node:test'
import assert from 'node:assert/strict'
import { assertPaymentTransition, canonicalRequestHash, constantTimeEqualBytes, generateMerchantApiKey, normalizeKenyanPhone, sha256Bytes, validatePaymentRequest } from '../supabase/functions/_shared/payment-core.mjs'

test('normalizes Kenyan mobile numbers without accepting invalid country codes', () => {
  assert.equal(normalizeKenyanPhone('0712 345 678'), '254712345678')
  assert.equal(normalizeKenyanPhone('+254 112 345 678'), '254112345678')
  assert.throws(() => normalizeKenyanPhone('0212345678'), RangeError)
  assert.throws(() => normalizeKenyanPhone('2547123'), RangeError)
})

test('validates integer KES amount and safe references', () => {
  assert.deepEqual(validatePaymentRequest({ amount: 125, phone: '0712345678', reference: 'INV-12' }), { amount: 125, currency: 'KES', phone: '254712345678', reference: 'INV-12', description: null })
  for (const amount of [0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1, 250001]) assert.throws(() => validatePaymentRequest({ amount, phone: '0712345678' }))
  assert.throws(() => validatePaymentRequest({ amount: 15, phone: '0712345678', reference: 'x;drop table' }))
})

test('allows only monotonic provider payment transitions', () => {
  assert.equal(assertPaymentTransition('pending', 'succeeded'), true)
  assert.equal(assertPaymentTransition('succeeded', 'reversed'), true)
  for (const [current, next] of [['succeeded', 'failed'], ['failed', 'succeeded'], ['created', 'reversed']]) assert.throws(() => assertPaymentTransition(current, next), RangeError)
})

test('hashes secrets before fixed-length byte comparison and canonicalizes idempotency input', async () => {
  assert.equal(constantTimeEqualBytes(await sha256Bytes('mly_test_secret'), await sha256Bytes('mly_test_secret')), true)
  assert.equal(constantTimeEqualBytes(await sha256Bytes('mly_test_secret'), await sha256Bytes('mly_test_secreu')), false)
  assert.equal(constantTimeEqualBytes(new Uint8Array([1]), new Uint8Array([1, 0])), false)
  const a = validatePaymentRequest({ amount: 100, phone: '0712345678' })
  const b = validatePaymentRequest({ amount: 100, phone: '254712345678', reference: null, description: null })
  assert.equal(canonicalRequestHash(a), canonicalRequestHash(b))
})

test('generates high-entropy prefixed API keys and persists only lookup prefix plus digest', async () => {
  const key = await generateMerchantApiKey('test')
  assert.match(key.token, /^mly_test_[A-Za-z0-9_-]{43}$/)
  assert.equal(key.prefix, key.token.slice(0, 16))
  assert.equal(key.keyHash, [...await sha256Bytes(key.token)].map((byte) => byte.toString(16).padStart(2, '0')).join(''))
  assert.equal(key.keyHash.includes(key.token), false)
  await assert.rejects(() => generateMerchantApiKey('production'), RangeError)
})
