import test from 'node:test'
import assert from 'node:assert/strict'
import { assertPublicHost, createWebhookDeliveryHandler, isPublicIp, resolveHostDoh, validateWebhookUrl } from '../supabase/functions/_shared/webhook-delivery.mjs'

test('public IP validation rejects reserved and special-use IPv4 ranges', () => {
  for (const ip of [
    '0.0.0.1', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.169.254',
    '172.16.0.1', '192.0.0.1', '192.0.2.1', '192.168.1.1', '198.18.0.1',
    '198.51.100.1', '203.0.113.1', '224.0.0.1', '240.0.0.1', '255.255.255.255',
  ]) assert.equal(isPublicIp(ip), false, ip)
  assert.equal(isPublicIp('1.1.1.1'), true)
  assert.equal(isPublicIp('8.8.8.8'), true)
})

test('public IP validation rejects special-use IPv6 and accepts global unicast', () => {
  for (const ip of [
    '::', '::1', 'fc00::1', 'fd00::1', 'fe80::1', '2001:db8::1',
    '2001:0:1::1', '2001:2::1', '2001:10::1', '2002::1', '3fff::1',
    '::ffff:127.0.0.1', '64:ff9b::a00:1',
  ]) assert.equal(isPublicIp(ip), false, ip)
  assert.equal(isPublicIp('2606:4700:4700::1111'), true)
})

test('DoH resolver checks both A and AAAA records', async () => {
  const requested = []
  const fetchImpl = async (url) => {
    const parsed = new URL(url)
    requested.push(parsed.searchParams.get('type'))
    const answer = parsed.searchParams.get('type') === 'A'
      ? [{ type: 1, data: '1.1.1.1' }]
      : [{ type: 28, data: '2606:4700:4700::1111' }]
    return new Response(JSON.stringify({ Answer: answer }), { status: 200 })
  }
  const addresses = await resolveHostDoh('example.com', fetchImpl)
  assert.deepEqual(requested.sort(), ['A', 'AAAA'])
  assert.deepEqual(addresses.sort(), ['1.1.1.1', '2606:4700:4700::1111'].sort())
})

test('mixed public and private A/AAAA answers fail closed', async () => {
  await assert.rejects(
    assertPublicHost('attacker.example', async () => ['1.1.1.1', 'fd00::1']),
    /non-public address/,
  )
})

test('webhook URLs reject non-HTTPS, credentials, non-standard ports and local hosts', () => {
  for (const value of [
    'http://example.com/hook',
    'https://user:pass@example.com/hook',
    'https://example.com:8443/hook',
    'https://localhost/hook',
    'https://service.internal/hook',
    'https://127.0.0.1/hook',
    'https://[::1]/hook',
  ]) assert.throws(() => validateWebhookUrl(value), undefined, value)
})

test('webhook delivery refuses to claim jobs without an IP-pinned egress transport', async () => {
  const secret = 'w'.repeat(40)
  let claimed = false
  const handler = createWebhookDeliveryHandler({
    enabled: true,
    workerSecret: secret,
    claimDelivery: async () => { claimed = true; return null },
  })
  const response = await handler(new Request('https://worker.example/', {
    method: 'POST',
    headers: { 'x-melyqra-worker-secret': secret },
  }))
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'webhook_egress_not_secure' })
  assert.equal(claimed, false)
})
