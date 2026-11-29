import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../worker.js'

const shell = '<!doctype html><html><head><meta name="robots" content="index, follow" /><link rel="canonical" href="https://melyqra.melyqratech.site/" /></head><body><main>Merchant portal</main></body></html>'
const env = { ASSETS: { fetch: async () => new Response(shell, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }) } }

for (const path of ['/sign-in', '/sign-up', '/forgot-password', '/reset-password', '/auth/callback', '/app', '/app/settings', '/checkout/session-123']) {
  test(path + ' is marked noindex and does not inherit the landing-page canonical', async () => {
    const response = await worker.fetch(new Request('https://melyqra.melyqratech.site' + path), env)
    assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow')
    const html = await response.text()
    assert.match(html, /<meta name="robots" content="noindex, nofollow"/)
    assert.doesNotMatch(html, /rel="canonical"/)
  })
}

test('the public landing page remains indexable with its own canonical', async () => {
  const response = await worker.fetch(new Request('https://melyqra.melyqratech.site/'), env)
  assert.equal(response.headers.get('X-Robots-Tag'), null)
  const html = await response.text()
  assert.match(html, /<meta name="robots" content="index, follow"/)
  assert.match(html, /rel="canonical" href="https:\/\/melyqra\.melyqratech\.site\//)
})

test('IndexNow verification file serves only the exact key', async () => {
  const key = 'b050eaf5099644ee98df14fa194bca04'
  const response = await worker.fetch(new Request('https://melyqra.melyqratech.site/' + key + '.txt'), env)
  assert.equal(response.status, 200)
  assert.ok((response.headers.get('Content-Type') ?? '').includes('text/plain'))
  assert.equal(await response.text(), key)
})

test('robots.txt allows crawlers to discover noindex instructions on private routes', async () => {
  const response = await worker.fetch(new Request('https://melyqra.melyqratech.site/robots.txt'), env)
  const robots = await response.text()
  assert.match(robots, /Allow: \/\n/)
  assert.doesNotMatch(robots, /Disallow: \/(app|auth|reset-password|checkout)/)
})
