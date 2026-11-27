import { constantTimeEqualBytes, sha256Bytes } from './payment-core.mjs'

// Merchant webhook signing, SSRF protection, and delivery worker.
//
// Every payment event is queued in `webhook_deliveries` (the outbox) in the
// same transaction that transitions the payment, so a webhook is never lost
// because the process crashed after committing. This worker claims due
// deliveries, signs the canonical payload with the merchant's secret, and
// POSTs it with bounded retries. Secrets are AES-GCM envelopes bound to the
// merchant ID, mirroring the Daraja destination passkey scheme.

const SIGNATURE_TOLERANCE_SECONDS = 300
const DELIVERY_TIMEOUT_MS = 10000

function encodeBase64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function decodeBase64Url(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError('Invalid encoded key material')
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4)
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
}

async function encryptionKey(encodedKey) {
  const raw = decodeBase64Url(encodedKey)
  if (raw.length !== 32) throw new TypeError('Webhook signing key must be 32 bytes')
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

function activeKey(keyring) {
  const keyId = keyring?.activeKeyId
  if (typeof keyId !== 'string' || !/^[A-Za-z0-9._-]{1,32}$/.test(keyId) || typeof keyring?.keys?.[keyId] !== 'string') throw new TypeError('Invalid webhook signing keyring')
  if (decodeBase64Url(keyring.keys[keyId]).length !== 32) throw new TypeError('Webhook signing keys must be 32 bytes')
  return { keyId, value: keyring.keys[keyId] }
}

export async function encryptWebhookSecret(secret, merchantId, keyring) {
  if (typeof secret !== 'string' || secret.length < 32 || secret.length > 512 || /[\u0000-\u001f\u007f]/.test(secret)) throw new TypeError('Invalid webhook signing secret')
  if (typeof merchantId !== 'string' || !merchantId || merchantId.length > 100) throw new TypeError('Invalid merchant identifier')
  const { keyId, value } = activeKey(keyring)
  const key = await encryptionKey(value)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const aad = new TextEncoder().encode(`melyqra:webhook-secret:v1:${keyId}:${merchantId}`)
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, key, new TextEncoder().encode(secret)))
  return `v1.${keyId}.${encodeBase64Url(iv)}.${encodeBase64Url(ciphertext)}`
}

export async function decryptWebhookSecret(envelope, merchantId, keyring) {
  if (typeof merchantId !== 'string' || !merchantId || merchantId.length > 100) throw new TypeError('Invalid merchant identifier')
  if (typeof envelope !== 'string' || !envelope.startsWith('v1.')) throw new TypeError('Unsupported encrypted webhook secret')
  const parts = envelope.split('.')
  if (parts.length !== 4 || !/^[A-Za-z0-9._-]{1,32}$/.test(parts[1])) throw new TypeError('Malformed encrypted webhook secret')
  const keyId = parts[1]
  const encodedKey = keyring?.keys?.[keyId]
  if (typeof encodedKey !== 'string') throw new TypeError('Unknown webhook signing key version')
  const iv = decodeBase64Url(parts[2])
  const ciphertext = decodeBase64Url(parts[3])
  if (iv.length !== 12 || ciphertext.length < 40 || ciphertext.length > 1024) throw new TypeError('Malformed encrypted webhook secret')
  const key = await encryptionKey(encodedKey)
  const aad = new TextEncoder().encode(`melyqra:webhook-secret:v1:${keyId}:${merchantId}`)
  try {
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, key, ciphertext)
    const secret = new TextDecoder('utf-8', { fatal: true }).decode(plaintext)
    if (secret.length < 32 || secret.length > 512) throw new Error('invalid secret')
    return secret
  } catch {
    throw new TypeError('Webhook secret authentication failed')
  }
}

async function hmacSha256Hex(secret, message) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)))
  return [...signature].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function fromHex(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/i.test(hex)) return null
  return new Uint8Array(hex.match(/.{2}/g).map((byte) => Number.parseInt(byte, 16)))
}

// Sign a webhook payload. Returns the canonical body plus header values.
// Merchants verify with: HMAC_SHA256(secret, "<timestamp>.<body>").
export async function signWebhookPayload({ payload, secret, timestampSeconds }) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const timestamp = String(timestampSeconds ?? Math.floor(Date.now() / 1000))
  const signature = await hmacSha256Hex(secret, `${timestamp}.${body}`)
  return Object.freeze({ body, timestamp, signature })
}

export async function verifyWebhookSignature({ body, timestamp, signature, secret, nowSeconds }) {
  if (typeof body !== 'string' || typeof signature !== 'string' || typeof secret !== 'string') return false
  const timestampValue = Number(timestamp)
  if (!Number.isFinite(timestampValue)) return false
  const now = nowSeconds ?? Math.floor(Date.now() / 1000)
  if (Math.abs(now - timestampValue) > SIGNATURE_TOLERANCE_SECONDS) return false
  const expected = fromHex(await hmacSha256Hex(secret, `${timestamp}.${body}`))
  const provided = fromHex(signature)
  if (!expected || !provided) return false
  return constantTimeEqualBytes(expected, provided)
}

// --- SSRF protection -------------------------------------------------------

function ipv4ToInt(ip) {
  const parts = ip.split('.')
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return null
  return parts.reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0
}

export function isPublicIp(ip) {
  if (typeof ip !== 'string') return false
  const v4 = ipv4ToInt(ip)
  if (v4 != null) {
    const octet = (shift) => (v4 >>> shift) & 0xff
    if (octet(24) === 10) return false // 10.0.0.0/8
    if (octet(24) === 127) return false // loopback
    if (octet(24) === 0) return false // 0.0.0.0/8
    if (octet(24) === 169 && octet(16) === 254) return false // link-local / cloud metadata
    if (octet(24) === 172 && octet(16) >= 16 && octet(16) <= 31) return false // 172.16.0.0/12
    if (octet(24) === 192 && octet(16) === 168) return false // 192.168.0.0/16
    if (octet(24) === 100 && octet(16) >= 64 && octet(16) <= 127) return false // CGNAT
    if (octet(24) >= 224) return false // multicast + reserved
    return true
  }
  const lower = ip.toLowerCase()
  if (lower === '::1' || lower === '::') return false
  if (lower.startsWith('fc') || lower.startsWith('fd')) return false // unique local
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return false // link-local
  if (lower.startsWith('::ffff:')) {
    const embedded = lower.slice(7)
    return ipv4ToInt(embedded) != null ? isPublicIp(embedded) : false
  }
  // Any other IPv6 literal is treated as non-public unless it is a plain
  // global unicast address (2xxx/3xxx). Fail closed.
  return /^[23]/.test(lower)
}

// Validate a merchant webhook URL without touching the network. DNS is
// checked separately at delivery time via assertPublicHost.
export function validateWebhookUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) throw new TypeError('Webhook URL must be a string')
  let url
  try { url = new URL(value) } catch { throw new TypeError('Webhook URL is invalid') }
  if (url.protocol !== 'https:') throw new TypeError('Webhook URL must use HTTPS')
  if (url.username || url.password) throw new TypeError('Webhook URL must not contain credentials')
  if (url.hash) throw new TypeError('Webhook URL must not contain a fragment')
  if (url.port && url.port !== '443') throw new TypeError('Webhook URL must use port 443')
  const host = url.hostname.toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) throw new TypeError('Webhook URL host is not allowed')
  // IP literals are checked immediately; hostnames are resolved at delivery.
  if (ipv4ToInt(host) != null || host.includes(':')) {
    if (!isPublicIp(host)) throw new TypeError('Webhook URL host is not a public address')
  }
  return url.toString()
}

// Resolve a hostname (via injected resolver returning IP strings) and ensure
// every address is public. Guards against DNS rebinding to private ranges.
export async function assertPublicHost(hostname, resolveHost) {
  if (typeof hostname !== 'string' || !hostname) throw new TypeError('Invalid hostname')
  if (ipv4ToInt(hostname) != null || hostname.includes(':')) {
    if (!isPublicIp(hostname)) throw new TypeError('Webhook host is not public')
    return true
  }
  if (typeof resolveHost !== 'function') throw new TypeError('Host resolver is required')
  const addresses = await resolveHost(hostname)
  if (!Array.isArray(addresses) || addresses.length === 0) throw new TypeError('Webhook host could not be resolved')
  for (const address of addresses) {
    if (!isPublicIp(address)) throw new TypeError('Webhook host resolves to a non-public address')
  }
  return true
}

// Default resolver using DNS-over-HTTPS (works in Deno and Node).
export async function resolveHostDoh(hostname) {
  const response = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=A`, {
    headers: { accept: 'application/dns-json' },
  })
  if (!response.ok) throw new TypeError('Webhook host resolution failed')
  const data = await response.json()
  const answers = Array.isArray(data?.Answer) ? data.Answer : []
  return answers.filter((entry) => entry.type === 1).map((entry) => entry.data)
}

// --- Delivery worker --------------------------------------------------------

function json(status, value) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
}

async function boundedFetch(fetchImpl, url, init, timeoutMs = DELIVERY_TIMEOUT_MS) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal, redirect: 'error' })
  } finally {
    clearTimeout(timeout)
  }
}

export function retryDelaySeconds(attempts) {
  return Math.min(900, 30 * (2 ** Math.max(0, attempts - 1)))
}

export function createWebhookDeliveryHandler(deps) {
  return async function deliverWebhook(request) {
    if (request.method !== 'POST' || request.headers.has('origin')) return json(405, { error: 'method_not_allowed' })
    if (!deps.enabled) return json(503, { error: 'webhook_delivery_disabled' })
    const provided = request.headers.get('x-melyqra-worker-secret')
    if (typeof provided !== 'string' || provided.length < 32 || !deps.workerSecret) return json(401, { error: 'unauthorized' })
    const [providedHash, expectedHash] = await Promise.all([sha256Bytes(provided), sha256Bytes(deps.workerSecret)])
    if (!constantTimeEqualBytes(providedHash, expectedHash)) return json(401, { error: 'unauthorized' })

    let delivery
    try { delivery = await deps.claimDelivery() } catch { return json(503, { error: 'queue_unavailable' }) }
    if (!delivery) return json(200, { processed: false })

    let merchant
    try { merchant = await deps.loadMerchant(delivery.merchant_id) } catch { return json(503, { error: 'merchant_unavailable' }) }
    if (!merchant?.webhook_url || !merchant?.signing_secret_encrypted) {
      try { await deps.finishDelivery({ delivery_id: delivery.id, outcome: 'failed', error_code: 'WEBHOOK_NOT_CONFIGURED' }) } catch { return json(503, { error: 'queue_unavailable' }) }
      return json(200, { processed: true, result: 'failed' })
    }

    let url
    try {
      url = validateWebhookUrl(merchant.webhook_url)
      await assertPublicHost(new URL(url).hostname, deps.resolveHost ?? resolveHostDoh)
    } catch {
      try { await deps.finishDelivery({ delivery_id: delivery.id, outcome: 'failed', error_code: 'WEBHOOK_URL_BLOCKED' }) } catch { return json(503, { error: 'queue_unavailable' }) }
      return json(200, { processed: true, result: 'failed' })
    }

    let secret
    try {
      secret = await decryptWebhookSecret(merchant.signing_secret_encrypted, delivery.merchant_id, deps.keyring)
    } catch {
      try { await deps.finishDelivery({ delivery_id: delivery.id, outcome: 'failed', error_code: 'WEBHOOK_SECRET_UNAVAILABLE' }) } catch { return json(503, { error: 'queue_unavailable' }) }
      return json(200, { processed: true, result: 'failed' })
    }

    const signed = await signWebhookPayload({ payload: delivery.payload, secret })
    let statusCode = null
    let transportFailed = false
    try {
      const response = await boundedFetch(deps.fetchImpl ?? fetch, url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-melyqra-timestamp': signed.timestamp,
          'x-melyqra-signature': `v1=${signed.signature}`,
          'x-melyqra-event': delivery.event_type,
          'x-melyqra-delivery': delivery.id,
        },
        body: signed.body,
      })
      statusCode = response.status
      // Drain the body so the connection can be reused; never log it.
      try { await response.text() } catch { /* ignore */ }
    } catch {
      transportFailed = true
    }

    if (!transportFailed && statusCode >= 200 && statusCode < 300) {
      try { await deps.finishDelivery({ delivery_id: delivery.id, outcome: 'delivered', status_code: statusCode }) } catch { return json(503, { error: 'queue_unavailable' }) }
      return json(200, { processed: true, result: 'delivered' })
    }

    const retryable = transportFailed || statusCode === 408 || statusCode === 429 || (statusCode != null && statusCode >= 500)
    const outcome = retryable ? 'retry' : 'failed'
    const errorCode = transportFailed ? 'WEBHOOK_TRANSPORT_ERROR' : `WEBHOOK_HTTP_${statusCode}`
    try {
      await deps.finishDelivery({
        delivery_id: delivery.id,
        outcome,
        status_code: statusCode,
        error_code: errorCode,
        retry_delay_seconds: retryDelaySeconds(delivery.attempts ?? 1),
      })
    } catch { return json(503, { error: 'queue_unavailable' }) }
    return json(200, { processed: true, result: outcome })
  }
}
