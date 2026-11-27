// Refund execution has no real M-Pesa Reversal integration yet. The only mode
// available is a *simulated* reversal (synthetic provider reference), and it
// must never run outside the Daraja sandbox or without an explicit opt-in.
export const SIMULATED_REVERSAL_REFERENCE = 'SANDBOX-REVERSAL'

export function refundExecutionMode(env) {
  const get = (k) => (typeof env?.get === 'function' ? env.get(k) : env?.[k])
  if (get('DARAJA_ENVIRONMENT') !== 'sandbox') return 'disabled'
  if (get('DARAJA_PRODUCTION_ENABLED') === 'true') return 'disabled'
  if (get('REFUNDS_SIMULATED_EXECUTION_ENABLED') !== 'true') return 'disabled'
  return 'simulated'
}
