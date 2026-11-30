// Plain-English explanations for Daraja/M-Pesa outcomes, shared by the
// dashboard (connection test + live payment tracker) and the tests.
// Pure functions only: no I/O, safe to import from the browser bundle.

/**
 * @param {string | null | undefined} code
 * @returns {{ title: string, hint: string }}
 */
export function explainDarajaCode(code) {
  const value = String(code ?? '')
  if (!value) return { title: 'Unknown problem', hint: 'Try again. If it keeps happening, contact support.' }

  if (value === 'DARAJA_AUTH_INVALID_CLIENT' || value === 'DARAJA_AUTH_UNAUTHORIZED_CLIENT' || /^DARAJA_AUTH_HTTP_40[01]/.test(value) || value === 'DARAJA_AUTH_HTTP_ERROR') {
    return {
      title: 'Safaricom rejected the consumer key or secret',
      hint: 'Copy the Consumer Key and Consumer Secret again from the Daraja portal under My Apps (no spaces), and make sure they belong to a sandbox app when testing or a production app when live. Then save them as DARAJA_CONSUMER_KEY and DARAJA_CONSUMER_SECRET in Supabase secrets.',
    }
  }
  if (value === 'DARAJA_AUTH_ACCESS_DENIED' || /^DARAJA_AUTH_HTTP_403/.test(value)) {
    return { title: 'This Daraja app is not allowed to use M-Pesa Express', hint: 'In the Daraja portal, open the app and add the “M-Pesa Express” (Lipa na M-Pesa Online) product, or create a new app that includes it.' }
  }
  if (value === 'DARAJA_AUTH_INVALID_REQUEST') {
    return { title: 'Safaricom did not accept the token request', hint: 'This usually means the key/secret pair is malformed. Re-copy both values from the Daraja portal.' }
  }
  if (value === 'DARAJA_AUTH_TRANSPORT_ERROR') {
    return { title: 'Could not reach Safaricom', hint: 'Safaricom did not answer in time. Wait a minute and test again.' }
  }
  if (/^DARAJA_AUTH_HTTP_(?:429|5\d\d)/.test(value)) {
    return { title: 'Safaricom is busy or down', hint: 'Daraja returned a temporary error. Wait a few minutes and test again.' }
  }
  if (value.startsWith('DARAJA_AUTH_PROVIDER_') || value.startsWith('DARAJA_AUTH_HTTP_') || value === 'DARAJA_AUTH_INVALID_RESPONSE') {
    return { title: 'Safaricom returned an unexpected answer to the login request', hint: `Re-check the consumer key and secret. Reference: ${value}.` }
  }

  switch (value) {
    case 'DARAJA_CONFIG_MISSING_CONSUMER_KEY':
    case 'DARAJA_CONFIG_MISSING_CONSUMER_SECRET':
    case 'DARAJA_CONFIG_MISSING_CREDENTIALS':
      return { title: 'Daraja credentials are not set', hint: 'Add DARAJA_CONSUMER_KEY and DARAJA_CONSUMER_SECRET in Supabase under Edge Functions, Secrets.' }
    case 'DARAJA_CONFIG_MISSING_CALLBACK':
    case 'DARAJA_CONFIG_BAD_CALLBACK':
      return { title: 'The payment callback address is missing or wrong', hint: 'DARAJA_CALLBACK_URL must be the HTTPS address of the daraja-callback function. Without it Safaricom cannot tell Melyqra a payment finished.' }
    case 'DARAJA_CONFIG_KEYRING':
      return { title: 'The passkey encryption key is not set', hint: 'DARAJA_DESTINATION_KEYRING is missing, so stored passkeys cannot be used. Restore the original keyring secret.' }
    case 'DARAJA_CONFIG_ENVIRONMENT':
      return { title: 'Unknown Daraja environment', hint: 'Set DARAJA_ENVIRONMENT to “sandbox” or “production”.' }
    case 'DARAJA_CONFIG_PRODUCTION_DISABLED':
      return { title: 'Live mode is locked', hint: 'DARAJA_ENVIRONMENT is “production” but live payments have not been switched on. This is deliberate until go-live.' }
    case 'DARAJA_WORKER_DISABLED':
      return { title: 'The payment sender is switched off', hint: 'Payments are accepted but no M-Pesa prompt is sent. Turn on DARAJA_STK_WORKER_ENABLED when you are ready.' }
    case 'DARAJA_NO_ACTIVE_DESTINATION':
      return { title: 'No active shortcode', hint: 'Add a Paybill or Till number with its passkey below.' }
    case 'DARAJA_DESTINATION_NO_PASSKEY':
      return { title: 'This shortcode has no passkey', hint: 'Add the shortcode again with its Lipa na M-Pesa passkey.' }
    case 'DARAJA_DESTINATION_PASSKEY_UNREADABLE':
      return { title: 'The stored passkey cannot be read', hint: 'The encryption key changed since this shortcode was added. Add the shortcode again with its passkey.' }
    case 'DARAJA_STK_REJECTED':
    case 'DARAJA_PROVIDER_REJECTED':
      return { title: 'Safaricom refused the payment request', hint: 'Usually the passkey does not match the shortcode, the shortcode is not enabled for M-Pesa Express, or the phone number is not a Safaricom line.' }
    case 'DARAJA_STK_SUBMISSION_UNKNOWN':
    case 'DARAJA_STK_RESPONSE_UNKNOWN':
      return { title: 'Safaricom did not confirm the request', hint: 'The prompt may or may not have been sent. Melyqra checks with Safaricom automatically — do not retry yet.' }
    case 'DARAJA_RETRYABLE_ERROR':
    case 'DARAJA_WORKER_LEASE_EXPIRED':
      return { title: 'Temporary problem — retrying', hint: 'Melyqra will try again automatically.' }
    case 'DARAJA_CHECK_FAILED':
      return { title: 'The check could not finish', hint: 'Try again in a minute.' }
    default:
      return { title: 'Payment provider error', hint: `Reference: ${value}.` }
  }
}

/**
 * What the M-Pesa result code means, worded for the merchant.
 * @param {number | string | null | undefined} resultCode
 */
export function explainResultCode(resultCode) {
  switch (resultCode == null || resultCode === '' ? null : Number(resultCode)) {
    case 0: return 'Paid.'
    case 1: return 'The customer’s M-Pesa balance was not enough.'
    case 1032: return 'The customer cancelled the M-Pesa prompt.'
    case 1037: return 'The phone did not respond — it may be off, out of network, or the prompt timed out.'
    case 2001: return 'The customer entered the wrong M-Pesa PIN.'
    case 1001: return 'Another M-Pesa transaction was already in progress on that phone.'
    case 1019: return 'The prompt expired before the customer responded.'
    case 1025: case 9999: return 'M-Pesa could not deliver the prompt to the phone.'
    case null: return 'The payment did not go through.'
    default: return `M-Pesa returned code ${resultCode}.`
  }
}

const STEP_LABELS = Object.freeze({
  created: 'Payment created',
  sent: 'Prompt sent to phone',
  confirm: 'Customer enters PIN',
  done: 'Payment confirmed',
})

/**
 * Turns a payment status snapshot into a step-by-step progress model.
 * @param {{
 *   status: string,
 *   checkout_request_id_present?: boolean,
 *   result_code?: number | null,
 *   mpesa_receipt?: string | null,
 *   job?: { status: string, attempts: number, last_error_code: string | null } | null,
 * }} snapshot
 */
export function describePaymentProgress(snapshot) {
  const status = snapshot?.status ?? 'created'
  const sent = Boolean(snapshot?.checkout_request_id_present)
  const job = snapshot?.job ?? null
  const steps = ['created', 'sent', 'confirm', 'done'].map((id) => ({ id, label: STEP_LABELS[id], state: 'todo' }))
  const mark = (current, currentState = 'current') => {
    const order = ['created', 'sent', 'confirm', 'done']
    for (const step of steps) {
      const index = order.indexOf(step.id)
      if (index < order.indexOf(current)) step.state = 'done'
      else if (step.id === current) step.state = currentState
    }
  }

  if (status === 'succeeded') {
    for (const step of steps) step.state = 'done'
    return { phase: 'paid', steps, headline: 'Payment received', detail: snapshot?.mpesa_receipt ? `M-Pesa receipt ${snapshot.mpesa_receipt}` : 'Confirmed with Safaricom.', code: null }
  }

  if (status === 'reversed') {
    for (const step of steps) step.state = 'done'
    return { phase: 'failed', steps, headline: 'Payment reversed', detail: 'This payment was paid and later reversed.', code: null }
  }

  if (['failed', 'cancelled', 'expired'].includes(status)) {
    if (!sent) {
      mark('sent', 'failed')
      const code = job?.last_error_code ?? null
      const explained = code ? explainDarajaCode(code) : { title: 'The prompt was never sent', hint: 'The request stopped before reaching Safaricom.' }
      return { phase: 'failed', steps, headline: explained.title, detail: explained.hint, code }
    }
    mark('confirm', 'failed')
    const headline = status === 'cancelled' ? 'Payment cancelled' : status === 'expired' ? 'Payment expired' : 'Payment not completed'
    return { phase: 'failed', steps, headline, detail: explainResultCode(snapshot?.result_code), code: snapshot?.result_code == null ? null : String(snapshot.result_code) }
  }

  // Still in flight.
  if (sent || status === 'pending') {
    mark('confirm')
    if (job?.status === 'unknown') return { phase: 'working', steps, headline: 'Confirming with Safaricom', detail: 'Safaricom did not reply clearly, so Melyqra is checking the result directly.', code: job.last_error_code ?? null }
    return { phase: 'working', steps, headline: 'Waiting for the customer', detail: 'An M-Pesa prompt is on the phone. The customer enters their PIN to pay.', code: null }
  }

  mark('sent')
  if (job?.status === 'unknown') {
    const explained = explainDarajaCode(job.last_error_code ?? 'DARAJA_STK_SUBMISSION_UNKNOWN')
    return { phase: 'working', steps, headline: explained.title, detail: explained.hint, code: job.last_error_code ?? null }
  }
  if (job?.last_error_code && job.attempts > 0) {
    const explained = explainDarajaCode(job.last_error_code)
    return { phase: 'working', steps, headline: 'Retrying…', detail: `${explained.title}. ${explained.hint}`, code: job.last_error_code }
  }
  return { phase: 'working', steps, headline: 'Sending the M-Pesa prompt', detail: 'Melyqra is asking Safaricom to send a payment prompt to the phone.', code: null }
}
