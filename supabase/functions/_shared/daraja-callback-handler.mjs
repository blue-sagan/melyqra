import { sha256Bytes } from './payment-core.mjs'
import { DarajaCallError } from './daraja-adapter.mjs'

// Daraja callback handler.
//
// Daraja callbacks are unauthenticated server-to-server POSTs: anyone who
// knows the URL can send one. The callback is therefore treated as an
// untrusted hint, never as proof of payment. Every terminal outcome is
// confirmed with a server-to-server STK query (see daraja-adapter) before
// the payment is transitioned, and transitions are applied through the
// `apply_verified_payment_outcome` RPC which enforces monotonic states,
// replay protection, and the merchant webhook outbox in one transaction.

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const MAX_BODY_BYTES = 65536
const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'expired', 'reversed'])

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
}

function toHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function readBoundedJson(request) {
  const contentLengthHeader = request.headers.get('content-length')
  if (contentLengthHeader && !/^\d+$/.test(contentLengthHeader)) throw new SyntaxError('Invalid content length')
  if (contentLengthHeader && Number(contentLengthHeader) > MAX_BODY_BYTES) throw new RangeError('Callback body too large')
  const reader = request.body?.getReader()
  if (!reader) throw new TypeError('Request body is required')
  const chunks = []
  let bytes = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > MAX_BODY_BYTES) {
      await reader.cancel()
      throw new RangeError('Callback body too large')
    }
    chunks.push(value)
  }
  const bodyBytes = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) { bodyBytes.set(chunk, offset); offset += chunk.byteLength }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bodyBytes))
}

function callbackMetadataValue(items, name) {
  if (!Array.isArray(items)) return null
  const item = items.find((entry) => entry && entry.Name === name)
  return item && item.Value != null ? String(item.Value) : null
}

// Extract the correlation fields from a Daraja stkCallback payload.
// Returns null when the payload cannot be correlated to a checkout request.
export function parseDarajaCallback(payload) {
  const callback = payload?.Body?.stkCallback
  if (!callback || typeof callback !== 'object') return null
  const checkoutRequestId = callback.CheckoutRequestID
  if (typeof checkoutRequestId !== 'string' || !checkoutRequestId || checkoutRequestId.length > 200) return null
  const merchantRequestId = typeof callback.MerchantRequestID === 'string' ? callback.MerchantRequestID : null
  const resultCode = callback.ResultCode == null ? null : String(callback.ResultCode)
  const resultDesc = typeof callback.ResultDesc === 'string' ? callback.ResultDesc.slice(0, 500) : null
  const mpesaReceipt = callbackMetadataValue(callback.CallbackMetadata?.Item, 'MpesaReceiptNumber')
  const amountValue = callbackMetadataValue(callback.CallbackMetadata?.Item, 'Amount')
  const amount = amountValue == null ? null : Number(amountValue)
  return { checkoutRequestId, merchantRequestId, resultCode, resultDesc, mpesaReceipt, amount }
}

export async function callbackPayloadHash(parsed) {
  const canonical = JSON.stringify({
    checkout: parsed.checkoutRequestId,
    merchant: parsed.merchantRequestId,
    code: parsed.resultCode,
    receipt: parsed.mpesaReceipt,
    amount: parsed.amount,
  })
  return toHex(await sha256Bytes(canonical))
}

export function createDarajaCallbackHandler(deps) {
  return async function handleDarajaCallback(request) {
    if (request.method !== 'POST' || request.headers.has('origin')) return json(405, { error: 'method_not_allowed' })
    if (!deps.enabled) return json(503, { error: 'daraja_callback_disabled' })

    let payload
    try {
      payload = await readBoundedJson(request)
    } catch (error) {
      if (error instanceof RangeError) return json(413, { error: 'request_too_large' })
      return json(400, { error: 'invalid_json' })
    }

    const parsed = parseDarajaCallback(payload)
    if (!parsed) return json(400, { error: 'uncorrelatable_callback' })

    let payment
    try {
      payment = await deps.findPaymentByCheckout(parsed.checkoutRequestId)
    } catch {
      return json(503, { error: 'payment_lookup_unavailable' })
    }
    // Unknown checkout IDs are acknowledged so Daraja stops retrying; the
    // payment row is always created before dispatch, so an unknown ID means
    // this callback does not belong to a Melyqra payment.
    if (!payment) return json(200, { received: true, correlated: false })

    const payloadHash = await callbackPayloadHash(parsed)

    // Terminal payments never transition again. Acknowledge duplicates and
    // out-of-order callbacks without touching the payment.
    if (TERMINAL_STATUSES.has(payment.status)) {
      try {
        await deps.recordReceipt({
          payment_id: payment.id,
          merchant_id: payment.merchant_id,
          checkout_request_id: parsed.checkoutRequestId,
          payload_hash: payloadHash,
          verification_status: 'duplicate_terminal',
        })
      } catch { /* receipt recording must not fail the acknowledgement */ }
      return json(200, { received: true, duplicate: true })
    }

    let receipt
    try {
      receipt = await deps.recordReceipt({
        payment_id: payment.id,
        merchant_id: payment.merchant_id,
        checkout_request_id: parsed.checkoutRequestId,
        payload_hash: payloadHash,
        verification_status: 'received',
      })
    } catch {
      return json(503, { error: 'receipt_unavailable' })
    }
    if (receipt?.replayed) return json(200, { received: true, duplicate: true })

    let destination
    try {
      destination = await deps.loadDestination(payment)
    } catch {
      return json(503, { error: 'destination_unavailable' })
    }
    if (!destination || destination.merchant_id !== payment.merchant_id) {
      return json(503, { error: 'destination_unavailable' })
    }

    // Verify server-to-server. The callback payload is never trusted alone.
    let verified
    try {
      verified = await deps.verifyWithProvider({
        destination,
        checkoutRequestId: parsed.checkoutRequestId,
        expectedAmount: payment.amount,
      })
    } catch (error) {
      if (error instanceof DarajaCallError && error.retryable) {
        // Ask Daraja to retry the callback while verification is unavailable.
        return json(503, { error: 'verification_unavailable' })
      }
      return json(503, { error: 'verification_unavailable' })
    }

    if (verified.outcome === 'pending') {
      try {
        await deps.updateReceiptStatus(payment.id, payloadHash, 'pending_requery')
      } catch { /* non-fatal */ }
      return json(200, { received: true, verification: 'pending' })
    }

    try {
      await deps.applyVerifiedOutcome({
        payment_id: payment.id,
        merchant_id: payment.merchant_id,
        outcome: verified.outcome,
        result_code: verified.resultCode,
        result_desc: verified.resultDesc,
        mpesa_receipt: verified.mpesaReceipt,
        callback_hash: payloadHash,
        verification_source: 'stk_query',
      })
    } catch {
      return json(503, { error: 'outcome_unavailable' })
    }
    try {
      await deps.updateReceiptStatus(payment.id, payloadHash, 'verified')
    } catch { /* non-fatal */ }
    return json(200, { received: true, verification: 'verified', outcome: verified.outcome })
  }
}
