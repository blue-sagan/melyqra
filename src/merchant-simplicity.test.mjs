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

test('first-time setup keeps webhook configuration in optional advanced settings', () => {
  const start = app.indexOf('function OnboardingScreen')
  const end = app.indexOf('function WebhooksView', start)
  const onboarding = app.slice(start, end)
  const primaryStep = onboarding.split('<details className="onboarding-advanced">')[0]

  assert.match(primaryStep, /<span>Business name<\/span>/)
  assert.match(primaryStep, /placeholder="e.g. Acme Stores"/)
  assert.doesNotMatch(primaryStep, /Webhook URL/)
  assert.match(onboarding, /<summary>Advanced setup \(optional\)<\/summary>/)
  assert.match(onboarding, /You can set it up later under Developer tools/)
})
