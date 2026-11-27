import assert from 'node:assert/strict'
import test from 'node:test'
import { routeSegments } from '../supabase/functions/_shared/context.mjs'

// Paths exactly as src/api.ts builds them, as seen by the deployed function
// (`/<function>/...`) and through the public gateway (`/functions/v1/<function>/...`).
const cases = [
  ['payments', 'payments', []],
  ['payments/0b9c1f7e-1111-4222-8333-944445555666', 'payments', ['0b9c1f7e-1111-4222-8333-944445555666']],
  ['merchant-members', 'merchant-members', []],
  ['merchant-members/invite', 'merchant-members', ['invite']],
  ['merchant-members/7d1e2f30-aaaa-4bbb-8ccc-0123456789ab/role', 'merchant-members', ['7d1e2f30-aaaa-4bbb-8ccc-0123456789ab', 'role']],
  ['merchant-members/7d1e2f30-aaaa-4bbb-8ccc-0123456789ab', 'merchant-members', ['7d1e2f30-aaaa-4bbb-8ccc-0123456789ab']],
  ['merchant-members/a%20b', 'merchant-members', ['a b']],
  ['api-keys', 'api-keys', []],
  ['api-keys/create', 'api-keys', ['create']],
  ['api-keys/logs', 'api-keys', ['logs']],
  ['refunds/request', 'refunds', ['request']],
  ['refunds/r1/approve', 'refunds', ['r1', 'approve']],
  ['settlements/reconcile', 'settlements', ['reconcile']],
  ['merchant-admin/destinations', 'merchant-admin', ['destinations']],
  ['webhooks/rotate-secret/', 'webhooks', ['rotate-secret']],
]

for (const [path, fn, expected] of cases) {
  test(`route ${path}`, () => {
    assert.deepEqual(routeSegments(`https://x.supabase.co/${path}?a=1`, fn), expected)
    assert.deepEqual(routeSegments(`https://x.supabase.co/functions/v1/${path}`, fn), expected)
  })
}

test('accepts a Request object', () => {
  assert.deepEqual(routeSegments(new Request('https://x.supabase.co/refunds/r9/execute', { method: 'POST' }), 'refunds'), ['r9', 'execute'])
})
