import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../worker.js'

const shell = '<!doctype html><html><head><meta name="robots" content="index, follow" /><link rel="canonical" href="https://melyqra.melyqratech.site/" /><script type="application/ld+json">{"@type":"FAQPage","name":"OLD_SCHEMA"}</script></head><body><div id="root"><main class="seo-fallback">OLD_FALLBACK</main></div></body></html>'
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

test('the public homepage refreshes its fallback content and publisher schema', async () => {
  const response = await worker.fetch(new Request('https://melyqra.melyqratech.site/'), env)
  const html = await response.text()
  assert.match(html, /How an M-Pesa STK Push payment moves through the system/)
  assert.match(html, /"@type": "Organization"/)
  assert.match(html, /"@type": "WebSite"/)
  assert.doesNotMatch(html, /OLD_FALLBACK|OLD_SCHEMA/)
})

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

const page = (path) => worker.fetch(new Request('https://melyqra.melyqratech.site' + path), env)

for (const [path, title] of [['/privacy', 'Privacy policy'], ['/terms', 'Terms of service'], ['/support', 'Support']]) {
  test(path + ' is indexable with its own title and canonical, without landing-page content', async () => {
    const response = await page(path)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('X-Robots-Tag'), null)
    const html = await response.text()
    assert.match(html, new RegExp('<title>' + title + ' \\| Melyqra Pay</title>'))
    assert.match(html, new RegExp('<link rel="canonical" href="https://melyqra\\.melyqratech\\.site' + path + '" />'))
    assert.doesNotMatch(html, /OLD_FALLBACK|OLD_SCHEMA|FAQPage/)
  })
}

test('sitemap served by the worker lists the public pages and matches public/sitemap.xml', async () => {
  const xml = await (await page('/sitemap.xml')).text()
  for (const path of ['/', '/privacy', '/terms', '/support']) assert.ok(xml.includes('<loc>https://melyqra.melyqratech.site' + path + '</loc>'), path)
  assert.doesNotMatch(xml, /sign-in|sign-up|\/app|\/checkout|account-deleted/)
  const { readFileSync } = await import('node:fs')
  assert.equal(xml, readFileSync(new URL('../public/sitemap.xml', import.meta.url), 'utf8'))
})

test('unknown routes get the app shell with a real 404 status and noindex', async () => {
  const response = await page('/this-page-does-not-exist')
  assert.equal(response.status, 404)
  assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow')
  const html = await response.text()
  assert.match(html, /<div id="root">/)
  assert.doesNotMatch(html, /OLD_FALLBACK|rel="canonical"/)
})

test('known routes and real files are not turned into 404s', async () => {
  for (const path of ['/', '/sign-in', '/app/settings', '/checkout/cs_123', '/account-deleted', '/contact']) {
    assert.equal((await page(path)).status, 200, path)
  }
  assert.equal((await page('/offline.html')).status, 200)
  const css = { ASSETS: { fetch: async () => new Response('body{}', { headers: { 'Content-Type': 'text/css' } }) } }
  assert.equal((await worker.fetch(new Request('https://melyqra.melyqratech.site/assets/x.css'), css)).status, 200)
})

test('account-deleted confirmation is not indexed', async () => {
  const response = await page('/account-deleted')
  assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow')
})
