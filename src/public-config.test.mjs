// The committed browser config may contain ONLY public values. This test fails
// the build if anyone pastes a secret key or service_role JWT into it.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('./lib/public-config.ts', import.meta.url), 'utf8')
const value = (name) => source.match(new RegExp(`export const ${name} = '([^']*)'`))?.[1]

test('public config holds the production project URL', () => {
  assert.equal(value('PUBLIC_SUPABASE_URL'), 'https://wmtnqtyigmlcahjckpup.supabase.co')
})

test('public config holds a publishable key, never a secret', () => {
  assert.match(value('PUBLIC_SUPABASE_PUBLISHABLE_KEY') ?? '', /^sb_publishable_[A-Za-z0-9_-]+$/)
  const code = source.replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(code, /sb_secret_/)
  assert.doesNotMatch(code, /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'no JWTs (service_role or anon) in browser config')
  assert.doesNotMatch(code, /service_role|DARAJA|PASSKEY|SIGNING/i)
})
