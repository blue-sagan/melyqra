import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Regression guard: the provider workers resolve a payment's destination via
// `payment.destination_id`. If the row handed to loadDestination doesn't carry
// that column, the lookup silently becomes `id = undefined` and every
// callback / requery fails (it did, before 532d0c3 and this fix).
const read = (fn) => readFileSync(new URL(`../supabase/functions/${fn}/index.ts`, import.meta.url), 'utf8')

test('daraja-callback: findPaymentByCheckout selects destination_id for loadDestination', () => {
  const src = read('daraja-callback')
  const find = /async findPaymentByCheckout[\s\S]*?\.select\('([^']+)'\)/.exec(src)
  assert.ok(find, 'findPaymentByCheckout select not found')
  const cols = find[1].split(',').map((c) => c.trim())
  for (const col of ['id', 'merchant_id', 'destination_id', 'amount', 'status']) assert.ok(cols.includes(col), `missing ${col}`)
  assert.match(src, /async loadDestination[\s\S]*?\.eq\('id', payment\.destination_id\)[\s\S]*?\.eq\('merchant_id', payment\.merchant_id\)/)
})

test('daraja-requery: destination resolved through the payment row (claim RPC has no destination_id)', () => {
  const src = read('daraja-requery')
  assert.match(src, /loadDestinationForPayment\(db, payment\)/)
  assert.doesNotMatch(src, /payment\.destination_id/)
})

test('daraja-dispatch: loadPaymentDestination selects destination_id before resolving the destination', () => {
  const src = read('daraja-dispatch')
  const sel = /from\('payments'\)\s*\.select\('([^']+)'\)/.exec(src)
  assert.ok(sel && sel[1].split(',').map((c) => c.trim()).includes('destination_id'))
})

test('merchant-admin: passkey validation matches the encrypt helper (>= 8 chars, no control chars)', async () => {
  const src = read('merchant-admin')
  assert.match(src, /body\.passkey\.length < 8 \|\| body\.passkey\.length > 64/)
  const { encryptDestinationPasskey } = await import('../supabase/functions/_shared/daraja-adapter.mjs')
  const keyring = { activeKeyId: 'k', keys: { k: Buffer.alloc(32, 7).toString('base64url') } }
  await assert.rejects(() => encryptDestinationPasskey('1234567', 'dst_x', keyring))
  assert.match(await encryptDestinationPasskey('12345678', 'dst_x', keyring), /^v1\.k\./)
})
