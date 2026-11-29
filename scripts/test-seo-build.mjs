import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dist = join(process.cwd(), 'dist');
const html = readFileSync(join(dist, 'index.html'), 'utf8');
const sitemap = readFileSync(join(dist, 'sitemap.xml'), 'utf8');
const robots = readFileSync(join(dist, 'robots.txt'), 'utf8');

assert.match(html, /M-Pesa payments for Kenyan businesses, with a ledger you can trust\./);
assert.match(html, /rel="canonical" href="https:\/\/melyqra\.melyqratech\.site\//);
assert.ok(sitemap.includes('https://melyqra.melyqratech.site/'));
assert.ok(robots.includes('https://melyqra.melyqratech.site/sitemap.xml'));
assert.ok(readdirSync(join(dist, 'assets')).some((file) => file.endsWith('.css')), 'built output contains a stylesheet');
for (const file of ['sw.js', 'manifest.webmanifest', 'robots.txt', 'sitemap.xml']) {
  assert.ok(existsSync(join(dist, file)), 'built output contains ' + file);
}
console.log('Built Melyqra Pay SEO assets verified.');
