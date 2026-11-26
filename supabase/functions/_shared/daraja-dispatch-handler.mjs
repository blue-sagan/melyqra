import { constantTimeEqualBytes, sha256Bytes } from './payment-core.mjs'
import { DarajaCallError } from './daraja-adapter.mjs'

function json(status, value) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
}

export function createDarajaDispatchHandler(deps) {
  return async function dispatch(request) {
    if (request.method !== 'POST' || request.headers.has('origin')) return json(405, { error: 'method_not_allowed' })
    if (!deps.enabled) return json(503, { error: 'daraja_worker_disabled' })
    const provided = request.headers.get('x-melyqra-worker-secret')
    if (typeof provided !== 'string' || provided.length < 32 || !deps.workerSecret) return json(401, { error: 'unauthorized' })
    const [providedHash, expectedHash] = await Promise.all([sha256Bytes(provided), sha256Bytes(deps.workerSecret)])
    if (!constantTimeEqualBytes(providedHash, expectedHash)) return json(401, { error: 'unauthorized' })

    try { await deps.reapStaleJobs() } catch { return json(503, { error: 'queue_unavailable' }) }
    let job
    try { job = await deps.claimJob() } catch { return json(503, { error: 'queue_unavailable' }) }
    if (!job) return json(200, { processed: false })
    if (!job.job_id || !job.payment_id || !job.merchant_id || !Number.isInteger(job.attempts)) return json(503, { error: 'queue_unavailable' })

    let record
    try { record = await deps.loadPaymentDestination(job) } catch { return json(503, { error: 'payment_unavailable' }) }
    if (!record || record.payment?.merchant_id !== job.merchant_id || record.destination?.merchant_id !== job.merchant_id || record.destination?.status !== 'active') {
      try { await deps.finishJob({ job_id: job.job_id, outcome: 'rejected', error_code: 'DARAJA_INVALID_DESTINATION' }) } catch { return json(503, { error: 'queue_unavailable' }) }
      return json(200, { processed: true, result: 'rejected' })
    }

    let submitted
    try {
      submitted = await deps.submit({ payment: record.payment, destination: record.destination })
    } catch (error) {
      let outcome = 'ambiguous'
      let errorCode = 'DARAJA_SUBMISSION_UNKNOWN'
      let retryDelaySeconds = 30
      if (error instanceof DarajaCallError) {
        errorCode = error.code
        if (error.ambiguous) outcome = 'ambiguous'
        else if (error.retryable) {
          outcome = 'retry'
          retryDelaySeconds = Math.min(900, 30 * (2 ** Math.min(job.attempts - 1, 5)))
        } else outcome = 'rejected'
      } else if (error instanceof TypeError || error instanceof RangeError) {
        outcome = 'rejected'
        errorCode = 'DARAJA_INVALID_CONFIGURATION'
      }
      try { await deps.finishJob({ job_id: job.job_id, outcome, error_code: errorCode, retry_delay_seconds: retryDelaySeconds }) }
      catch { return json(503, { error: 'queue_unavailable' }) }
      return json(200, { processed: true, result: outcome })
    }

    if (!submitted?.merchantRequestId || !submitted?.checkoutRequestId) {
      try { await deps.finishJob({ job_id: job.job_id, outcome: 'ambiguous', error_code: 'DARAJA_STK_RESPONSE_UNKNOWN' }) }
      catch { return json(503, { error: 'queue_unavailable' }) }
      return json(200, { processed: true, result: 'ambiguous' })
    }
    try {
      await deps.finishJob({
        job_id: job.job_id,
        outcome: 'submitted',
        merchant_request_id: submitted.merchantRequestId,
        checkout_request_id: submitted.checkoutRequestId,
      })
    } catch {
      // Never requeue an accepted STK request when its correlation IDs could not be committed.
      return json(503, { error: 'submission_reconciliation_required' })
    }
    return json(200, { processed: true, result: 'submitted' })
  }
}
