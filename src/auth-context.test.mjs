import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveContext, verifySupabaseUser, ContextError } from '../supabase/functions/_shared/context.mjs'

const USER = '0b9c1f7e-1111-4222-8333-944445555666'
const MERCHANT = '1a2b3c4d-1111-4222-8333-944445555666'
const TOKEN = 'aaa.bbb.ccc'

/** Minimal supabase-js stand-in: memberships keyed by user id, optional pending invite. */
function fakeDb({ user = { id: USER, email: 'Owner@Example.com', email_confirmed_at: '2026-11-26T00:00:00Z' }, authError = null, memberships = {}, invite = null } = {}) {
  const calls = { rpc: [] }
  const db = {
    calls,
    auth: { getUser: async (token) => (token === TOKEN && !authError ? { data: { user }, error: null } : { data: { user: null }, error: authError ?? new Error('bad') }) },
    from(table) {
      assert.equal(table, 'merchant_memberships')
      const filters = {}
      const q = {
        select: () => q,
        eq: (column, value) => { filters[column] = value; return q },
        maybeSingle: async () => {
          const row = memberships[filters.user_id]
          return { data: row && row.status === filters.status ? row : null, error: null }
        },
      }
      return q
    },
    async rpc(name, args) {
      calls.rpc.push([name, args])
      if (name === 'accept_member_invite' && invite) {
        memberships[args.p_user_id] = { id: 'm-1', merchant_id: invite.merchant_id, role: invite.role, email: 'x', status: 'active' }
        return { data: invite, error: null }
      }
      return { data: null, error: null }
    },
  }
  return db
}

const req = (auth) => new Request('https://x.test/fn', { headers: auth ? { authorization: auth } : {} })

async function rejects(promise, status, code) {
  await assert.rejects(promise, (error) => error instanceof ContextError && error.status === status && error.code === code)
}

test('missing bearer token is 401 unauthorized', async () => {
  await rejects(resolveContext(req(null), { db: fakeDb() }), 401, 'unauthorized')
})

test('token rejected by Supabase Auth is 401 invalid_token', async () => {
  await rejects(resolveContext(req('Bearer xxx.yyy.zzz'), { db: fakeDb() }), 401, 'invalid_token')
})

test('malformed token never reaches Supabase Auth', async () => {
  let called = false
  const db = fakeDb(); db.auth.getUser = async () => { called = true; return { data: {}, error: null } }
  await assert.rejects(verifySupabaseUser(db, 'not-a-jwt'))
  assert.equal(called, false)
})

test('unconfirmed and anonymous users are rejected', async () => {
  await rejects(resolveContext(req(`Bearer ${TOKEN}`), { db: fakeDb({ user: { id: USER, email: 'a@b.co', email_confirmed_at: null } }) }), 401, 'invalid_token')
  await rejects(resolveContext(req(`Bearer ${TOKEN}`), { db: fakeDb({ user: { id: USER, email: 'a@b.co', email_confirmed_at: 'x', is_anonymous: true } }) }), 401, 'invalid_token')
})

test('active member: merchant and role come from the membership row', async () => {
  const db = fakeDb({ memberships: { [USER]: { id: 'm-0', merchant_id: MERCHANT, role: 'finance', email: 'owner@example.com', status: 'active' } } })
  const ctx = await resolveContext(req(`Bearer ${TOKEN}`), { db, requirePermission: 'payments:read' })
  assert.equal(ctx.userId, USER)
  assert.equal(ctx.memberId, 'm-0')
  assert.equal(ctx.merchantId, MERCHANT)
  assert.equal(ctx.role, 'finance')
  assert.equal(db.calls.rpc.length, 0, 'no invite lookup for existing members')
})

test('pending invitation is accepted on first request', async () => {
  const db = fakeDb({ invite: { merchant_id: MERCHANT, role: 'developer' } })
  const ctx = await resolveContext(req(`Bearer ${TOKEN}`), { db })
  assert.deepEqual(db.calls.rpc, [['accept_member_invite', { p_user_id: USER }]])
  assert.equal(ctx.merchantId, MERCHANT)
  assert.equal(ctx.role, 'developer')
})

test('no membership: 403 unless onboarding allows it (with normalised e-mail)', async () => {
  await rejects(resolveContext(req(`Bearer ${TOKEN}`), { db: fakeDb() }), 403, 'no_membership')
  const ctx = await resolveContext(req(`Bearer ${TOKEN}`), { db: fakeDb(), allowNoMembership: true })
  assert.equal(ctx.hasMembership, false)
  assert.equal(ctx.email, 'owner@example.com')
  assert.equal(ctx.can('payments:read'), false)
})

test('missing permission is 403 insufficient_permission, not a 500', async () => {
  const db = fakeDb({ memberships: { [USER]: { id: 'm-0', merchant_id: MERCHANT, role: 'analyst', email: 'a', status: 'active' } } })
  await rejects(resolveContext(req(`Bearer ${TOKEN}`), { db, requirePermission: 'team:manage' }), 403, 'insufficient_permission')
})
