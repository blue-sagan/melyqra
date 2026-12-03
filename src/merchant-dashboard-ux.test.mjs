import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')

test('dashboard activity labels its 14-day data as a recent-record view', () => {
  assert.match(app, /Payment activity/)
  assert.match(app, /Loading recent activity/)
  assert.match(app, /latest \{recordCount\} records/)
  assert.match(app, /Only verified successful payments contribute to volume/)
})

test('payment setup explains the shortcode, passkey and safe connection sequence', () => {
  const start = app.indexOf('function SettingsView')
  const end = app.indexOf('function Metric', start)
  const settings = app.slice(start, end)

  assert.match(settings, /Connect a collection number/)
  assert.match(settings, /Paybill or Buy Goods \(Till\)/)
  assert.match(settings, /passkey from your Safaricom Daraja STK Push setup/i)
  assert.match(settings, /Do not enter your consumer key or consumer secret in this form/)
  assert.match(settings, /type="password"/)
  assert.match(settings, /Destination added successfully/)
  assert.match(settings, /api\.createDestination\(getToken/)
})
