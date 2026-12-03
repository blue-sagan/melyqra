import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const robots = readFileSync(new URL('../public/robots.txt', import.meta.url), 'utf8')
const sitemap = readFileSync(new URL('../public/sitemap.xml', import.meta.url), 'utf8')

test('public landing page has one canonical URL and useful search metadata', () => {
  assert.match(html, /<title>Melyqra Pay \| M-Pesa Payment Gateway for Kenya<\/title>/)
  assert.match(html, /<meta name="description" content="Melyqra Pay helps Kenyan businesses/)
  assert.match(html, /<link rel="canonical" href="https:\/\/melyqra\.melyqratech\.site\/"\s*\/>/)
  assert.match(html, /<meta name="robots" content="index, follow"/)
})

test('static landing content explains the Daraja payment lifecycle and current sandbox limit', () => {
  const start = html.indexOf('<main class="seo-fallback"')
  const end = html.indexOf('</main>', start)
  const fallback = html.slice(start, end + 7)
  const visible = fallback.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, ' ').trim().split(/\s+/).filter(Boolean)
  assert.ok(visible.length >= 350, 'initial HTML has substantial crawlable product content')
  assert.ok(fallback.includes('callback is checked against the payment request'))
  assert.ok(fallback.includes('live collections are not enabled'))
  assert.ok(fallback.includes('https://melyqratech.site/mpesa-integration-kenya'))
})

test('initial HTML contains crawlable product content and accurate preview status', () => {
  assert.match(html, /<h1>M-Pesa payments for Kenyan businesses, with a ledger you can trust\.<\/h1>/)
  assert.match(html, /Sandbox preview: explore the merchant workspace and test the Daraja sandbox\. Live payments are not available yet\./)
  assert.match(html, /href="\/sign-up"/)
  assert.match(html, /href="\/sign-in"/)
})

test('structured data describes the software and visible FAQs', () => {
  const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)
  assert.ok(match, 'JSON-LD block exists')
  const data = JSON.parse(match[1])
  const types = data['@graph'].map((item) => item['@type'])
  assert.ok(types.includes('Organization'))
  assert.ok(types.includes('WebSite'))
  assert.ok(types.includes('SoftwareApplication'))
  assert.ok(types.includes('FAQPage'))
})

test('sitemap lists only public, indexable pages', () => {
  assert.match(sitemap, /<loc>https:\/\/melyqra\.melyqratech\.site\/<\/loc>/)
  for (const page of ['privacy', 'terms', 'support']) assert.match(sitemap, new RegExp(`<loc>https://melyqra\\.melyqratech\\.site/${page}</loc>`))
  assert.doesNotMatch(sitemap, /sign-in|sign-up|\/app|\/checkout/)
})

test('robots points to sitemap and lets crawlers read noindex directives on private routes', () => {
  assert.match(robots, /Sitemap: https:\/\/melyqra\.melyqratech\.site\/sitemap\.xml/)
  assert.match(robots, /Allow: \/\n/)
  assert.doesNotMatch(robots, /Disallow: \/(app|auth|reset-password|checkout)/)
})

const worker = readFileSync(new URL('../worker.js', import.meta.url), 'utf8')

test('public information routes include crawlable initial HTML', () => {
  for (const [name, minimumWords, phrase] of [
    ['PRIVACY_FALLBACK', 300, 'Kenya Data Protection Act, 2019'],
    ['TERMS_FALLBACK', 250, 'sandbox preview'],
    ['SUPPORT_FALLBACK', 180, 'Melyqra Pay support'],
  ]) {
    const prefix = 'const ' + name + ' = `'
    const start = worker.indexOf(prefix)
    assert.notEqual(start, -1, name + ' is defined in the Worker')
    const contentStart = start + prefix.length
    const end = worker.indexOf('`;', contentStart)
    assert.notEqual(end, -1, name + ' template literal is closed')
    const fallback = worker.slice(contentStart, end)
    const visible = fallback.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, ' ').trim().split(/\s+/).filter(Boolean)
    assert.ok(visible.length >= minimumWords, name + ' contains substantial crawlable copy')
    assert.match(fallback, /<h1\b/, name + ' contains a primary heading')
    assert.ok(fallback.includes(phrase), name + ' covers its primary topic')
  }
})

test('public information routes inject static content and WebPage schema before SPA rendering', () => {
  assert.ok(worker.includes('if (page.fallback)'), 'route-specific fallback content is injected')
  assert.ok(worker.includes("html = html.replace(/<div id="), 'fallback content is inserted into the SPA root')
  assert.ok(worker.includes('"@type": "WebPage"'), 'public routes receive WebPage structured data')
})
