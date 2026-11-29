import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { deleteAccount } from '../supabase/functions/_shared/account.mjs'

const USER = '7d1e2f30-aaaa-4bbb-8ccc-0123456789ab'

function effects({ dataError, authError } = {}) {
  const calls = []
  return {
    calls,
    deleteData: async (userId, email) => { calls.push(['data', userId, email]); if (dataError) throw dataError; return { workspace: 'closed' } },
    deleteAuthUser: async (userId) => { calls.push(['auth', userId]); if (authError) throw authError },
  }
}

test('requires the account email as typed confirmation (case-insensitive) and does nothing otherwise', async () => {
  for (const confirm of [undefined, '', 'someone@else.com', 42]) {
    const fx = effects()
    const result = await deleteAccount({ userId: USER, email: 'owner@shop.co.ke', confirm, ...fx })
    assert.deepEqual(result, { status: 422, body: { error: 'confirmation_mismatch' } })
    assert.equal(fx.calls.length, 0)
  }
})

test('deletes workspace data first, then the auth user, using the verified user id', async () => {
  const fx = effects()
  const result = await deleteAccount({ userId: USER, email: 'Owner@Shop.co.ke', confirm: ' owner@shop.co.ke ', ...fx })
  assert.deepEqual(result, { status: 200, body: { deleted: true, workspace: 'closed' } })
  assert.deepEqual(fx.calls, [['data', USER, 'owner@shop.co.ke'], ['auth', USER]])
})

test('a sole owner with teammates is told to hand over ownership; the login is kept', async () => {
  const fx = effects({ dataError: Object.assign(new Error('workspace_has_members'), { code: 'P0001' }) })
  const result = await deleteAccount({ userId: USER, email: 'a@b.co', confirm: 'a@b.co', ...fx })
  assert.deepEqual(result, { status: 409, body: { error: 'workspace_has_members' } })
  assert.deepEqual(fx.calls.map((call) => call[0]), ['data'])
})

test('database and auth failures are reported without leaking details', async () => {
  const dataFail = await deleteAccount({ userId: USER, email: 'a@b.co', confirm: 'a@b.co', ...effects({ dataError: new Error('connection reset') }) })
  assert.deepEqual(dataFail, { status: 503, body: { error: 'deletion_failed' } })
  const authFail = await deleteAccount({ userId: USER, email: 'a@b.co', confirm: 'a@b.co', ...effects({ authError: new Error('boom') }) })
  assert.deepEqual(authFail, { status: 503, body: { error: 'auth_deletion_failed' } })
})

test('migration keeps payment records, never strands a team, and is service-role only', () => {
  const sql = readFileSync(new URL('../supabase/migrations/20261130090000_account_deletion_and_telemetry.sql', import.meta.url), 'utf8')
  assert.match(sql, /raise exception 'workspace_has_members'/)
  assert.match(sql, /status = 'closed'/)
  assert.doesNotMatch(sql, /delete from public\.payments/)
  assert.match(sql, /revoke all on function public\.delete_account_data\(uuid, text\) from public, anon, authenticated/)
  assert.match(sql, /grant execute on function public\.delete_account_data\(uuid, text\) to service_role/)
  assert.match(sql, /alter table public\.analytics_events enable row level security/)
  assert.match(sql, /alter table public\.client_errors enable row level security/)
})

test('every withAuth Edge Function passes the service client to the wrapper (ctx.db)', async () => {
  const { readdirSync, existsSync } = await import('node:fs')
  const dir = new URL('../supabase/functions/', import.meta.url)
  for (const name of readdirSync(dir)) {
    const file = new URL(`${name}/index.ts`, dir)
    if (!existsSync(file)) continue
    const source = readFileSync(file, 'utf8')
    if (!/\bwithAuth\(/.test(source)) continue
    assert.match(source, /Deno\.serve\(\(request: Request\) => authedRoute\(request, \{ db \}\)\)/, name)
  }
})
