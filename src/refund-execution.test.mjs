import test from 'node:test'
import assert from 'node:assert/strict'
import { refundExecutionMode } from '../supabase/functions/_shared/refund-execution.mjs'

test('refund execution is disabled unless sandbox + explicit opt-in', () => {
  assert.equal(refundExecutionMode({}), 'disabled')
  assert.equal(refundExecutionMode({ DARAJA_ENVIRONMENT: 'sandbox' }), 'disabled')
  assert.equal(refundExecutionMode({ REFUNDS_SIMULATED_EXECUTION_ENABLED: 'true' }), 'disabled')
  assert.equal(refundExecutionMode({ DARAJA_ENVIRONMENT: 'production', REFUNDS_SIMULATED_EXECUTION_ENABLED: 'true' }), 'disabled')
  assert.equal(refundExecutionMode({ DARAJA_ENVIRONMENT: 'sandbox', REFUNDS_SIMULATED_EXECUTION_ENABLED: '1' }), 'disabled')
  assert.equal(refundExecutionMode({ DARAJA_ENVIRONMENT: 'sandbox', REFUNDS_SIMULATED_EXECUTION_ENABLED: 'true', DARAJA_PRODUCTION_ENABLED: 'true' }), 'disabled')
  assert.equal(refundExecutionMode({ DARAJA_ENVIRONMENT: 'sandbox', REFUNDS_SIMULATED_EXECUTION_ENABLED: 'true' }), 'simulated')
})

test('accepts a Deno.env-style getter', () => {
  const env = new Map([['DARAJA_ENVIRONMENT', 'sandbox'], ['REFUNDS_SIMULATED_EXECUTION_ENABLED', 'true']])
  assert.equal(refundExecutionMode({ get: (k) => env.get(k) }), 'simulated')
  assert.equal(refundExecutionMode({ get: () => undefined }), 'disabled')
})
