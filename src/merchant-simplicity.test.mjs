import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')

test('merchant navigation groups everyday tasks separately from advanced tools', () => {
  assert.match(app, /nav-group-label/)
  assert.match(app, /EVERYDAY/)
  assert.match(app, /BUSINESS/)
  assert.match(app, /DEVELOPER TOOLS/)
})

test('the main dashboard uses plain-language home and payments labels', () => {
  assert.match(app, /label: 'Home'/)
  assert.match(app, /label: 'Payments'/)
})

test('mobile navigation prioritizes home and payments before secondary features', () => {
  assert.match(app, /primaryOrder: View\[\] = \['overview', 'transactions', 'test-payment'\]/)
})
