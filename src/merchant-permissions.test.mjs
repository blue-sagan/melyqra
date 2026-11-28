import test from 'node:test'
import assert from 'node:assert/strict'
import { MERCHANT_ROLES, canManageApiKeyEnvironment } from '../supabase/functions/_shared/merchant-permissions.mjs'

test('only owner/admin may create or revoke live API keys', () => {
  const live = MERCHANT_ROLES.filter((role) => canManageApiKeyEnvironment(role, 'live'))
  assert.deepEqual(live.sort(), ['admin', 'owner'])
})

test('developer may manage test keys but never live keys', () => {
  assert.equal(canManageApiKeyEnvironment('developer', 'test'), true)
  assert.equal(canManageApiKeyEnvironment('developer', 'live'), false)
})

test('finance, operations and analyst cannot manage keys at all', () => {
  for (const role of ['finance', 'operations', 'analyst']) {
    assert.equal(canManageApiKeyEnvironment(role, 'test'), false, role)
    assert.equal(canManageApiKeyEnvironment(role, 'live'), false, role)
  }
})

test('unknown environments and roles are denied', () => {
  assert.equal(canManageApiKeyEnvironment('owner', 'production'), false)
  assert.equal(canManageApiKeyEnvironment('owner', undefined), false)
  assert.equal(canManageApiKeyEnvironment('superuser', 'test'), false)
})


test('owner and admin can read team members; only owner/admin can invite', async () => {
  const { can } = await import('../supabase/functions/_shared/merchant-permissions.mjs')
  assert.equal(can('owner', 'team:read'), true)
  assert.equal(can('admin', 'team:read'), true)
  assert.equal(can('developer', 'team:read'), false)
  assert.equal(can('finance', 'team:read'), false)
  assert.equal(can('analyst', 'team:read'), false)
  assert.equal(can('owner', 'team:invite'), true)
  assert.equal(can('admin', 'team:invite'), true)
  assert.equal(can('developer', 'team:invite'), false)
})
