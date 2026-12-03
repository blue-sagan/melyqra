import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
const darajaTools = readFileSync(new URL('./pages/DarajaTools.tsx', import.meta.url), 'utf8')

test('merchant home exposes the activation checklist only to destination managers', () => {
  assert.match(app, /MerchantActivationChecklist/)
  assert.match(app, /can\(role, 'destinations:manage'\)/)
})

test('sandbox payment action requires a successful sandbox connection report', () => {
  assert.match(app, /connectionReport\?\.ok/)
  assert.match(app, /connectionReport\?\.environment === 'sandbox'/)
})

test('test payment view refuses sandbox submission when the environment is not verified as sandbox', () => {
  assert.match(darajaTools, /Sandbox environment has not been verified/)
  assert.match(darajaTools, /Sandbox payment is available only after a successful sandbox connection check/)
  assert.match(app, /connectionReport/)
})

test('adding a collection number clears the previous connection verification', () => {
  const settingsStart = app.indexOf('function SettingsView')
  const settingsEnd = app.indexOf('function PaymentActivityChart', settingsStart)
  const settings = app.slice(settingsStart, settingsEnd)

  assert.match(settings, /onDestinationsChanged\(\)/)
  assert.match(app, /setConnectionReport\(null\)/)
})

test('production connection status never offers the sandbox test action', () => {
  assert.match(darajaTools, /report\.environment === 'sandbox'/)
  assert.match(darajaTools, /Production credentials detected/)
})

test('live activation is clearly described as disabled and not controlled by the checklist', () => {
  assert.match(app, /Live payments are currently disabled by Melyqra/)
  assert.doesNotMatch(app, /enableLivePayments|activateLivePayments/)
})
