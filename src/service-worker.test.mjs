// Tests for public/sw.js: request classification must never let payment data,
// API calls or HTML into Cache Storage, and the file must be stampable.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8')
const ORIGIN = 'https://melyqra.melyqratech.site'

// Evaluate the worker in a sandbox without ServiceWorkerGlobalScope, so no
// listeners register and only the pure helpers are defined.
const sandbox = { URL, self: {}, console }
vm.createContext(sandbox)
vm.runInContext(source, sandbox)
const { classify } = sandbox

const req = (path, { method = 'GET', mode = 'cors', origin = ORIGIN } = {}) => ({ url: origin + path, method, mode })

test('classify: navigations go to the network with offline fallback', () => {
  assert.equal(classify(req('/app', { mode: 'navigate' }), ORIGIN), 'navigate')
  assert.equal(classify(req('/', { mode: 'navigate' }), ORIGIN), 'navigate')
  assert.equal(classify(req('/auth/callback?code=x', { mode: 'navigate' }), ORIGIN), 'navigate')
})

test('classify: fingerprinted assets and brand files are cache-first', () => {
  for (const path of ['/assets/index-abc123.js', '/assets/index-abc123.css', '/brand/melyqra-pay-logo.png', '/icons/icon-192.png', '/favicon.ico', '/manifest.webmanifest', '/offline.html']) {
    assert.equal(classify(req(path), ORIGIN), 'static', path)
  }
})

test('classify: cross-origin (Supabase) and non-GET requests are never touched', () => {
  const supabase = 'https://wmtnqtyigmlcahjckpup.supabase.co'
  assert.equal(classify(req('/functions/v1/payments', { origin: supabase }), ORIGIN), 'bypass')
  assert.equal(classify(req('/auth/v1/token', { origin: supabase, method: 'POST' }), ORIGIN), 'bypass')
  assert.equal(classify(req('/assets/x.js', { method: 'POST' }), ORIGIN), 'bypass')
  assert.equal(classify(req('/app', { method: 'POST', mode: 'navigate' }), ORIGIN), 'bypass')
})

test('classify: unknown same-origin paths and query strings bypass the cache', () => {
  assert.equal(classify(req('/index.html'), ORIGIN), 'bypass')
  assert.equal(classify(req('/sw.js'), ORIGIN), 'bypass')
  assert.equal(classify(req('/assets/x.js?v=2'), ORIGIN), 'bypass')
  assert.equal(classify({ url: 'not a url', method: 'GET', mode: 'cors' }, ORIGIN), 'bypass')
})

test('sw.js carries the build-time version placeholder', () => {
  assert.match(source, /const VERSION = '__MELYQRA_SW_VERSION__'/)
})
