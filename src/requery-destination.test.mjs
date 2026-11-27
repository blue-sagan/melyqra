import test from 'node:test'
import assert from 'node:assert/strict'
import { loadDestinationForPayment } from '../supabase/functions/_shared/payment-requery-handler.mjs'

// Minimal PostgREST-style fake: from(table).select(cols).eq(k,v)...maybeSingle()
function fakeDb(tables) {
  const calls = []
  return {
    calls,
    from(table) {
      const filters = {}
      const q = {
        select() { return q },
        eq(k, v) { filters[k] = v; return q },
        async maybeSingle() {
          calls.push({ table, filters: { ...filters } })
          const row = (tables[table] ?? []).find((r) => Object.entries(filters).every(([k, v]) => r[k] === v))
          return { data: row ?? null, error: null }
        },
      }
      return q
    },
  }
}

const tables = {
  payments: [
    { id: 'pay_1', merchant_id: 'm1', destination_id: 'd1' },
    { id: 'pay_x', merchant_id: 'm1', destination_id: 'd2' },
  ],
  destinations: [
    { id: 'd1', merchant_id: 'm1', type: 'paybill', shortcode: '174379', passkey_encrypted: 'v1.k.a.b', status: 'active' },
    { id: 'd2', merchant_id: 'm2', type: 'paybill', shortcode: '600000', passkey_encrypted: 'v1.k.c.d', status: 'active' },
  ],
}

test('resolves the destination via the payment row (claim rows carry no destination_id)', async () => {
  const db = fakeDb(tables)
  const claimRow = { id: 'pay_1', merchant_id: 'm1', checkout_request_id: 'ws_CO_1', amount: 10 }
  const destination = await loadDestinationForPayment(db, claimRow)
  assert.equal(destination?.id, 'd1')
  assert.deepEqual(db.calls.map((c) => c.table), ['payments', 'destinations'])
  assert.deepEqual(db.calls[1].filters, { id: 'd1', merchant_id: 'm1' })
})

test('never returns another merchant\'s destination', async () => {
  const db = fakeDb(tables)
  assert.equal(await loadDestinationForPayment(db, { id: 'pay_x', merchant_id: 'm1' }), null)
})

test('missing payment or identifiers yield null', async () => {
  const db = fakeDb(tables)
  assert.equal(await loadDestinationForPayment(db, { id: 'nope', merchant_id: 'm1' }), null)
  assert.equal(await loadDestinationForPayment(db, { merchant_id: 'm1' }), null)
  assert.equal(db.calls.length, 1)
})

test('database errors propagate (handler counts them as failed, not verified)', async () => {
  const db = { from: () => ({ select() { return this }, eq() { return this }, maybeSingle: async () => ({ data: null, error: new Error('boom') }) }) }
  await assert.rejects(() => loadDestinationForPayment(db, { id: 'pay_1', merchant_id: 'm1' }), /boom/)
})
