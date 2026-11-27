import { constantTimeEqualBytes, sha256Bytes } from './payment-core.mjs'
import { DarajaCallError } from './daraja-adapter.mjs'

// Requery worker: finds payments stuck in `pending` (delayed or lost
// callbacks, ambiguous submissions) and verifies them server-to-server
// with Daraja. This is the safety net that guarantees every payment
// eventually reaches a verified terminal state without trusting callbacks.

function json(status, value) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
}

export function createPaymentRequeryHandler(deps) {
  return async function requeryPayments(request) {
    if (request.method !== 'POST' || request.headers.has('origin')) return json(405, { error: 'method_not_allowed' })
    if (!deps.enabled) return json(503, { error: 'payment_requery_disabled' })
    const provided = request.headers.get('x-melyqra-worker-secret')
    if (typeof provided !== 'string' || provided.length < 32 || !deps.workerSecret) return json(401, { error: 'unauthorized' })
    const [providedHash, expectedHash] = await Promise.all([sha256Bytes(provided), sha256Bytes(deps.workerSecret)])
    if (!constantTimeEqualBytes(providedHash, expectedHash)) return json(401, { error: 'unauthorized' })

    let payments
    try {
      payments = await deps.claimStalePending(deps.batchSize ?? 10)
    } catch {
      return json(503, { error: 'queue_unavailable' })
    }
    if (!Array.isArray(payments) || payments.length === 0) return json(200, { processed: false })

    let verified = 0
    let stillPending = 0
    let failed = 0
    for (const payment of payments) {
      if (!payment?.id || !payment?.merchant_id || !payment?.checkout_request_id) {
        failed += 1
        continue
      }
      let destination
      try {
        destination = await deps.loadDestination(payment)
      } catch {
        failed += 1
        continue
      }
      if (!destination || destination.merchant_id !== payment.merchant_id) {
        failed += 1
        continue
      }
      let result
      try {
        result = await deps.verifyWithProvider({
          destination,
          checkoutRequestId: payment.checkout_request_id,
          expectedAmount: payment.amount,
        })
      } catch (error) {
        // Retryable provider errors leave the payment pending for the next
        // run; non-retryable errors are counted as failed attempts.
        if (error instanceof DarajaCallError && error.retryable) stillPending += 1
        else failed += 1
        continue
      }
      if (result.outcome === 'pending') {
        stillPending += 1
        continue
      }
      try {
        await deps.applyVerifiedOutcome({
          payment_id: payment.id,
          merchant_id: payment.merchant_id,
          outcome: result.outcome,
          result_code: result.resultCode,
          result_desc: result.resultDesc,
          mpesa_receipt: result.mpesaReceipt,
          callback_hash: null,
          verification_source: 'requery',
        })
        verified += 1
      } catch {
        failed += 1
      }
    }
    return json(200, { processed: true, verified, still_pending: stillPending, failed })
  }
}

// claim_stale_pending_payments returns (id, merchant_id, checkout_request_id,
// amount) — no destination_id. Resolve the destination through the payment
// row, merchant-scoped at both hops, so a payment can never be verified
// against another merchant's shortcode/passkey.
export async function loadDestinationForPayment(db, payment) {
  if (!payment?.id || !payment?.merchant_id) return null
  const { data: row, error: paymentError } = await db
    .from('payments')
    .select('destination_id')
    .eq('id', payment.id)
    .eq('merchant_id', payment.merchant_id)
    .maybeSingle()
  if (paymentError) throw paymentError
  if (!row?.destination_id) return null
  const { data: destination, error } = await db
    .from('destinations')
    .select('id, merchant_id, type, shortcode, passkey_encrypted, status')
    .eq('id', row.destination_id)
    .eq('merchant_id', payment.merchant_id)
    .maybeSingle()
  if (error) throw error
  return destination ?? null
}
