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
  const fallback = html.match(/<main class="seo-fallback"[\\s\\S]*?<\\/main>/)?.[0] ?? ''
  const visible = fallback.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, ' ').split(/\\s+/).filter(Boolean)
  assert.ok(visible.length >= 350, 'initial HTML has substantial crawlable product content')
  assert.match(fallback, /callback is checked against the payment request/)
  assert.match(fallback, /live collections are not enabled/)
  assert.match(fallback, /melyqratech\\.site\\/mpesa-integration-kenya/)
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

test('sitemap contains only the public canonical landing page', () => {
  assert.match(sitemap, /<loc>https:\/\/melyqra\.melyqratech\.site\/<\/loc>/)
  assert.doesNotMatch(sitemap, /sign-in|sign-up|\/app|\/checkout/)
})

test('robots points to sitemap and keeps private or session paths out of crawling', () => {
  assert.match(robots, /Sitemap: https:\/\/melyqra\.melyqratech\.site\/sitemap\.xml/)
  assert.match(robots, /Disallow: \/app/)
  assert.match(robots, /Disallow: \/checkout\//)
})
