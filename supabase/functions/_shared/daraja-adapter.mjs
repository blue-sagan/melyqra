import { normalizeKenyanPhone } from './payment-core.mjs'

const PROVIDER_ORIGINS = Object.freeze({
  sandbox: 'https://sandbox.safaricom.co.ke',
  production: 'https://api.safaricom.co.ke',
})
const TIMEOUT_MS = 8000

export class DarajaCallError extends Error {
  constructor(code, { ambiguous = false, retryable = false } = {}) {
    super(code)
    this.name = 'DarajaCallError'
    this.code = code
    this.ambiguous = ambiguous
    this.retryable = retryable
  }
}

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
  if (raw.length !== 32) throw new TypeError('Destination encryption key must be 32 bytes')
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

function activeKey(keyring) {
  const keyId = keyring?.activeKeyId
  if (typeof keyId !== 'string' || !/^[A-Za-z0-9._-]{1,32}$/.test(keyId) || typeof keyring?.keys?.[keyId] !== 'string') throw new TypeError('Invalid destination encryption keyring')
  if (decodeBase64Url(keyring.keys[keyId]).length !== 32) throw new TypeError('Destination encryption keys must be 32 bytes')
  return { keyId, value: keyring.keys[keyId] }
}

export async function encryptDestinationPasskey(passkey, destinationId, keyring) {
  if (typeof passkey !== 'string' || passkey.length < 8 || passkey.length > 512 || /[\u0000-\u001f\u007f]/.test(passkey)) throw new TypeError('Invalid provider credential')
  if (typeof destinationId !== 'string' || destinationId.length < 1 || destinationId.length > 100) throw new TypeError('Invalid destination identifier')
  const { keyId, value } = activeKey(keyring)
  const key = await encryptionKey(value)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const aad = new TextEncoder().encode(`melyqra:daraja-passkey:v1:${keyId}:${destinationId}`)
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, key, new TextEncoder().encode(passkey)))
  return `v1.${keyId}.${encodeBase64Url(iv)}.${encodeBase64Url(ciphertext)}`
}

export async function decryptDestinationPasskey(envelope, destinationId, keyring) {
  if (typeof destinationId !== 'string' || destinationId.length < 1 || destinationId.length > 100) throw new TypeError('Invalid destination identifier')
  if (typeof envelope !== 'string' || !envelope.startsWith('v1.')) throw new TypeError('Unsupported encrypted provider credential')
  const parts = envelope.split('.')
  if (parts.length !== 4 || !/^[A-Za-z0-9._-]{1,32}$/.test(parts[1])) throw new TypeError('Malformed encrypted provider credential')
  const keyId = parts[1]
  const encodedKey = keyring?.keys?.[keyId]
  if (typeof encodedKey !== 'string') throw new TypeError('Unknown destination encryption key version')
  const iv = decodeBase64Url(parts[2])
  const ciphertext = decodeBase64Url(parts[3])
  if (iv.length !== 12 || ciphertext.length < 24 || ciphertext.length > 1024) throw new TypeError('Malformed encrypted provider credential')
  const key = await encryptionKey(encodedKey)
  const aad = new TextEncoder().encode(`melyqra:daraja-passkey:v1:${keyId}:${destinationId}`)
  try {
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, key, ciphertext)
    const passkey = new TextDecoder('utf-8', { fatal: true }).decode(plaintext)
    if (passkey.length < 8 || passkey.length > 512 || /[\u0000-\u001f\u007f]/.test(passkey)) throw new Error('invalid passkey')
    return passkey
  } catch {
    throw new TypeError('Provider credential authentication failed')
  }
}

export function darajaTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date)
  const byType = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return `${byType.year}${byType.month}${byType.day}${byType.hour}${byType.minute}${byType.second}`
}

function validateProviderConfig(config) {
  if (!config || !PROVIDER_ORIGINS[config.environment]) throw new TypeError('Daraja environment must be sandbox or production')
  if (config.environment === 'production' && config.productionEnabled !== true) throw new TypeError('Daraja production is disabled')
  for (const key of ['consumerKey', 'consumerSecret', 'callbackUrl']) {
    if (typeof config[key] !== 'string' || config[key].trim().length === 0) throw new TypeError(`Missing Daraja configuration: ${key}`)
  }
  activeKey(config.destinationKeyring)
  const callback = new URL(config.callbackUrl)
  if (callback.protocol !== 'https:' || callback.username || callback.password || callback.hash) throw new TypeError('Daraja callback URL must be a clean HTTPS URL')
  return { origin: PROVIDER_ORIGINS[config.environment], callbackUrl: callback.toString() }
}

async function boundedFetch(fetchImpl, url, init, timeoutMs = TIMEOUT_MS) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal, redirect: 'error' })
  } finally {
    clearTimeout(timeout)
  }
}

function basicAuthorization(clientId, clientSecret) {
  // Dashboard copy/paste can include surrounding whitespace or a trailing newline.
  // Normalize only the outer whitespace; never alter characters inside either credential.
  const bytes = new TextEncoder().encode(`${clientId.trim()}:${clientSecret.trim()}`)
  return `Basic ${btoa(String.fromCharCode(...bytes))}`
}

// Map a Daraja STK ResultCode to a Melyqra outcome. Only 0 is success.
// 1037 (timeout) means Safaricom has not reached a terminal state, so the
// payment must stay pending and be requeried — never failed.
export function mapDarajaResultCode(resultCode) {
  const code = String(resultCode ?? '')
  if (code === '0') return 'succeeded'
  if (code === '1032') return 'cancelled'
  if (code === '1037') return 'pending'
  return 'failed'
}

export function createDarajaAdapter(config, { fetchImpl = fetch, now = () => new Date(), timeoutMs = TIMEOUT_MS } = {}) {
  const { origin, callbackUrl } = validateProviderConfig(config)
  let cachedToken

  async function getAccessToken() {
    if (cachedToken && cachedToken.expiresAt > Date.now() + 30_000) return cachedToken.value
    let response
    try {
      response = await boundedFetch(fetchImpl, `${origin}/oauth/v1/generate?grant_type=client_credentials`, {
        method: 'GET',
        headers: { authorization: basicAuthorization(config.consumerKey, config.consumerSecret), accept: 'application/json' },
      }, timeoutMs)
    } catch {
      throw new DarajaCallError('DARAJA_AUTH_TRANSPORT_ERROR', { retryable: true })
    }
    if (!response.ok) {
      // Classify only a small allowlist of provider error labels. Never persist
      // the raw OAuth body, request IDs, tokens, or credential-related text.
      let providerError = ''
      let providerCode = ''
      let bodyKind = 'EMPTY'
      let bodyFields = ''
      try {
        const bodyText = await response.clone().text()
        if (bodyText.trim()) {
          bodyKind = 'TEXT'
          providerError = bodyText.toLowerCase()
          try {
            const data = JSON.parse(bodyText)
            bodyKind = 'JSON'
            bodyFields = Object.keys(data ?? {}).filter((key) => /^[A-Za-z0-9_]{1,24}$/.test(key)).slice(0, 5).join('_').toUpperCase()
            providerError += ' ' + [data?.error, data?.errorCode, data?.error_code, data?.error_description, data?.errorMessage, data?.error?.message, data?.error?.code]
              .filter((value) => typeof value === 'string')
              .join(' ')
              .toLowerCase()
            const candidate = data?.errorCode ?? data?.error_code ?? data?.code ?? data?.error?.code
            if (typeof candidate === 'string' && /^[A-Za-z0-9._-]{1,32}$/.test(candidate)) providerCode = candidate.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 32)
          } catch { /* provider may return plain text */ }
          const codeMatch = /"(?:errorcode|error_code|code)"\s*:\s*"([a-z0-9._-]{1,32})"/i.exec(bodyText)
          if (!providerCode && codeMatch) providerCode = codeMatch[1].toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 32)
        }
      } catch { /* status-only fallback */ }
      let code = `DARAJA_AUTH_HTTP_${response.status}_BODY_${bodyKind}`
      if (/invalid.?client|client.?not.?found|invalid.?credential/.test(providerError)) code = 'DARAJA_AUTH_INVALID_CLIENT'
      else if (/unauthorized.?client/.test(providerError)) code = 'DARAJA_AUTH_UNAUTHORIZED_CLIENT'
      else if (/invalid.?request|unsupported.?grant/.test(providerError)) code = 'DARAJA_AUTH_INVALID_REQUEST'
      else if (/access.?denied/.test(providerError)) code = 'DARAJA_AUTH_ACCESS_DENIED'
      else if (providerCode) code = `DARAJA_AUTH_PROVIDER_${providerCode}`
      else if (bodyFields) code += `_FIELDS_${bodyFields}`
      throw new DarajaCallError(code, { retryable: response.status === 429 || response.status >= 500 })
    }
    let data
    try { data = await response.json() } catch { throw new DarajaCallError('DARAJA_AUTH_INVALID_RESPONSE') }
    if (typeof data.access_token !== 'string' || data.access_token.length < 16) throw new DarajaCallError('DARAJA_AUTH_INVALID_RESPONSE')
    const expiresIn = Number(data.expires_in)
    cachedToken = { value: data.access_token, expiresAt: Date.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 300_000) }
    return cachedToken.value
  }

  return Object.freeze({
    // Diagnostic only: proves the consumer key/secret by fetching a fresh
    // OAuth token. Moves no money and never returns the token.
    async checkCredentials() {
      cachedToken = undefined
      await getAccessToken()
      return Object.freeze({ ok: true })
    },

    async initiateStkPush({ destination, payment }) {
      if (!destination || !['paybill', 'buygoods'].includes(destination.type) || !/^\d{4,12}$/.test(destination.shortcode ?? '')) throw new TypeError('Invalid Daraja destination')
      if (typeof destination.id !== 'string' || !destination.id || typeof destination.passkey_encrypted !== 'string') throw new TypeError('Invalid Daraja destination credentials')
      if (!payment || !Number.isSafeInteger(payment.amount) || payment.amount < 1 || payment.amount > 250_000) throw new TypeError('Invalid payment amount')
      const phone = normalizeKenyanPhone(payment.phone)
      const accountReference = payment.account_reference
      if (typeof accountReference !== 'string' || !/^[A-Za-z0-9._-]{1,12}$/.test(accountReference)) throw new TypeError('Invalid account reference')
      const passkey = await decryptDestinationPasskey(destination.passkey_encrypted, destination.id, config.destinationKeyring)
      const timestamp = darajaTimestamp(now())
      const passwordBytes = new TextEncoder().encode(`${destination.shortcode}${passkey}${timestamp}`)
      const password = btoa(String.fromCharCode(...passwordBytes))
      const transactionDesc = Array.from(String(payment.description ?? 'Payment')
        .normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 ._-]/g, ' ').replace(/\s+/g, ' ').trim())
        .slice(0, 13).join('') || 'Payment'
      const transactionType = destination.type === 'paybill' ? 'CustomerPayBillOnline' : 'CustomerBuyGoodsOnline'

      let accessToken
      try { accessToken = await getAccessToken() } catch (error) { throw error }
      let response
      try {
        response = await boundedFetch(fetchImpl, `${origin}/mpesa/stkpush/v1/processrequest`, {
          method: 'POST',
          headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            BusinessShortCode: destination.shortcode,
            Password: password,
            Timestamp: timestamp,
            TransactionType: transactionType,
            Amount: payment.amount,
            PartyA: phone,
            PartyB: destination.shortcode,
            PhoneNumber: phone,
            CallBackURL: callbackUrl,
            AccountReference: accountReference,
            TransactionDesc: transactionDesc,
          }),
        }, timeoutMs)
      } catch {
        // A transport timeout may happen after Safaricom accepted the request. Never retry it blindly.
        throw new DarajaCallError('DARAJA_STK_SUBMISSION_UNKNOWN', { ambiguous: true })
      }
      let data
      try { data = await response.json() } catch { throw new DarajaCallError('DARAJA_STK_RESPONSE_UNKNOWN', { ambiguous: true }) }
      if (!response.ok) {
        if (response.status >= 500) throw new DarajaCallError('DARAJA_STK_RESPONSE_UNKNOWN', { ambiguous: true })
        throw new DarajaCallError('DARAJA_STK_REJECTED', { retryable: false })
      }
      if (data.ResponseCode == null) throw new DarajaCallError('DARAJA_STK_RESPONSE_UNKNOWN', { ambiguous: true })
      if (String(data.ResponseCode) !== '0') throw new DarajaCallError('DARAJA_STK_REJECTED', { retryable: false })
      if (typeof data.MerchantRequestID !== 'string' || typeof data.CheckoutRequestID !== 'string' || !data.CheckoutRequestID) throw new DarajaCallError('DARAJA_STK_RESPONSE_UNKNOWN', { ambiguous: true })
      return Object.freeze({
        merchantRequestId: data.MerchantRequestID,
        checkoutRequestId: data.CheckoutRequestID,
        responseCode: String(data.ResponseCode),
      })
    },

    // Server-to-server status verification. A callback payload alone is never
    // proof of payment: the callback handler calls this before recording a
    // terminal status.
    async queryStkStatus({ destination, checkoutRequestId, expectedAmount }) {
      if (!destination || !['paybill', 'buygoods'].includes(destination.type) || !/^\d{4,12}$/.test(destination.shortcode ?? '')) throw new TypeError('Invalid Daraja destination')
      if (typeof destination.id !== 'string' || !destination.id || typeof destination.passkey_encrypted !== 'string') throw new TypeError('Invalid Daraja destination credentials')
      if (typeof checkoutRequestId !== 'string' || !checkoutRequestId || checkoutRequestId.length > 200) throw new TypeError('Invalid checkout request ID')
      if (expectedAmount != null && (!Number.isSafeInteger(expectedAmount) || expectedAmount < 1)) throw new TypeError('Invalid expected amount')
      const passkey = await decryptDestinationPasskey(destination.passkey_encrypted, destination.id, config.destinationKeyring)
      const timestamp = darajaTimestamp(now())
      const passwordBytes = new TextEncoder().encode(`${destination.shortcode}${passkey}${timestamp}`)
      const password = btoa(String.fromCharCode(...passwordBytes))
      const accessToken = await getAccessToken()
      let response
      try {
        response = await boundedFetch(fetchImpl, `${origin}/mpesa/stkpush/v1/query`, {
          method: 'POST',
          headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            BusinessShortCode: destination.shortcode,
            Password: password,
            Timestamp: timestamp,
            CheckoutRequestID: checkoutRequestId,
          }),
        }, timeoutMs)
      } catch {
        throw new DarajaCallError('DARAJA_QUERY_TRANSPORT_ERROR', { retryable: true })
      }
      let data
      try { data = await response.json() } catch { throw new DarajaCallError('DARAJA_QUERY_INVALID_RESPONSE', { retryable: true }) }
      if (!response.ok) throw new DarajaCallError('DARAJA_QUERY_HTTP_ERROR', { retryable: response.status === 429 || response.status >= 500 })
      if (data.ResultCode == null) throw new DarajaCallError('DARAJA_QUERY_INVALID_RESPONSE', { retryable: true })
      const outcome = mapDarajaResultCode(data.ResultCode)
      const amount = data.Amount == null ? null : Number(data.Amount)
      // A success with a mismatched amount is not a success. Treat it as a
      // terminal failure so the payment is never marked succeeded on bad data.
      if (outcome === 'succeeded' && expectedAmount != null && amount !== expectedAmount) {
        return Object.freeze({ outcome: 'failed', resultCode: String(data.ResultCode), resultDesc: 'Provider amount mismatch', mpesaReceipt: null, amount })
      }
      if (outcome === 'succeeded' && (typeof data.MpesaReceiptNumber !== 'string' || !data.MpesaReceiptNumber)) {
        throw new DarajaCallError('DARAJA_QUERY_INVALID_RESPONSE', { retryable: true })
      }
      return Object.freeze({
        outcome,
        resultCode: String(data.ResultCode),
        resultDesc: typeof data.ResultDesc === 'string' ? data.ResultDesc.slice(0, 500) : null,
        mpesaReceipt: typeof data.MpesaReceiptNumber === 'string' ? data.MpesaReceiptNumber : null,
        amount,
      })
    },
  })
}
