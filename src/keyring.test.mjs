import assert from 'node:assert/strict'
import test from 'node:test'
import { parseKeyring } from '../supabase/functions/_shared/keyring.mjs'

const K1 = 'A'.repeat(43)
const K2 = 'B'.repeat(43)

test('compact single key: first entry is active', () => {
  assert.deepEqual(parseKeyring(`k1:${K1}`), { activeKeyId: 'k1', keys: { k1: K1 } })
})

test('compact rotation: first active, older keys retained for decryption', () => {
  assert.deepEqual(parseKeyring(` k2:${K2} , k1:${K1} `), { activeKeyId: 'k2', keys: { k2: K2, k1: K1 } })
})

test('legacy JSON keyring still accepted', () => {
  const json = JSON.stringify({ activeKeyId: 'k1', keys: { k1: K1 } })
  assert.deepEqual(parseKeyring(json), { activeKeyId: 'k1', keys: { k1: K1 } })
})

test('unset, empty, or malformed input fails closed to an empty keyring', () => {
  for (const raw of [undefined, null, '', '   ', '{not json', 'k1', ':abc', `k1:${K1},k1:${K2}`, 'k1:short', `bad id!:${K1}`, `k1:${K1}$`]) {
    assert.deepEqual(parseKeyring(raw), {}, String(raw))
  }
})
