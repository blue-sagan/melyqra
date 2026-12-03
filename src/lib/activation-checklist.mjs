export function buildActivationChecklist({
  destinationCount = 0,
  connectionReport = null,
  sandboxPaymentCompleted = false,
} = {}) {
  const hasDestination = Number.isFinite(destinationCount) && destinationCount > 0
  const connectionPassed = hasDestination && connectionReport?.ok === true
  const sandboxVerified = connectionPassed && connectionReport.environment === 'sandbox'
  const productionDetected = connectionReport?.environment === 'production'
  const unknownEnvironment = connectionReport !== null && connectionReport.environment !== 'sandbox' && connectionReport.environment !== 'production'

  return [
    {
      id: 'workspace',
      title: 'Business workspace created',
      state: 'complete',
      detail: 'Your business workspace and secure account are ready.',
    },
    {
      id: 'destination',
      title: 'Connect a Paybill or Till',
      state: hasDestination ? 'complete' : 'action',
      detail: hasDestination
        ? `${destinationCount} active collection ${destinationCount === 1 ? 'number is' : 'numbers are'} connected.`
        : 'Add the Safaricom collection number that should receive M-Pesa payments.',
    },
    {
      id: 'connection',
      title: 'Verify the M-Pesa connection',
      state: !hasDestination ? 'waiting' : connectionPassed ? 'complete' : 'action',
      detail: !hasDestination
        ? 'Add an active Paybill or Till before running the connection check.'
        : connectionPassed
          ? productionDetected
            ? 'The connection check passed against production credentials. This does not enable live payments.'
            : 'Daraja credentials and the saved collection passkeys passed the connection check.'
          : 'Run the no-money connection check in Business settings. Fix any items it reports, then test again.',
    },
    {
      id: 'sandbox',
      title: 'Complete a sandbox test payment',
      state: sandboxPaymentCompleted && sandboxVerified
        ? 'complete'
        : productionDetected || unknownEnvironment
          ? 'blocked'
          : sandboxVerified
            ? 'action'
            : 'waiting',
      detail: sandboxPaymentCompleted && sandboxVerified
        ? 'A dashboard sandbox test payment was confirmed successful.'
        : productionDetected
          ? 'Production credentials detected. Do not send the sandbox test number to a production shortcode.'
          : unknownEnvironment
            ? 'The gateway environment is not confirmed as sandbox. Do not send a sandbox test number.'
            : sandboxVerified
              ? 'Send the sandbox STK Push to Safaricom test number 254708374149 and confirm the result.'
              : 'This step unlocks only after the connection check passes in the sandbox environment.',
    },
    {
      id: 'live',
      title: 'Live payments',
      state: 'blocked',
      detail: 'Live payments are currently disabled by Melyqra. Completing sandbox steps does not enable live payment processing.',
    },
  ]
}
