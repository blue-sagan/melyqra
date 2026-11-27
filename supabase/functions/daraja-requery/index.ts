import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { createDarajaAdapter } from '../_shared/daraja-adapter.mjs'
import { createPaymentRequeryHandler } from '../_shared/payment-requery-handler.mjs'
import { verifyWorkerSecret } from '../_shared/worker-auth.mjs'
import { parseKeyring } from '../_shared/keyring.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
const workerSecret = Deno.env.get('DARAJA_DISPATCH_SECRET')
if (!supabaseUrl || !backendSecretKey || !workerSecret) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const enabled = Deno.env.get('DARAJA_REQUERY_ENABLED') === 'true'
const environment = Deno.env.get('DARAJA_ENVIRONMENT') ?? 'sandbox'
// Built only when enabled, so the function boots (and answers 503 'disabled')
// before Daraja credentials exist instead of crashing at startup.
const adapter = enabled ? createDarajaAdapter({
  environment,
  productionEnabled: Deno.env.get('DARAJA_PRODUCTION_ENABLED') === 'true',
  consumerKey: Deno.env.get('DARAJA_CONSUMER_KEY') ?? '',
  consumerSecret: Deno.env.get('DARAJA_CONSUMER_SECRET') ?? '',
  callbackUrl: Deno.env.get('DARAJA_CALLBACK_URL') ?? '',
  destinationKeyring: parseKeyring(Deno.env.get('DARAJA_DESTINATION_KEYRING')),
}) : null

const handler = createPaymentRequeryHandler({
  enabled,
  workerSecret,
  batchSize: 10,
  async claimStalePending(batch: number) {
    const { data, error } = await db.rpc('claim_stale_pending_payments', { p_batch: batch })
    if (error) throw error
    return (data ?? []).map((row: { id: string; merchant_id: string; checkout_request_id: string; amount: number }) => ({
      id: row.id,
      merchant_id: row.merchant_id,
      checkout_request_id: row.checkout_request_id,
      amount: row.amount,
    }))
  },
  async loadDestination(payment: { merchant_id: string; destination_id: string }) {
    const { data, error } = await db
      .from('destinations')
      .select('id, merchant_id, type, shortcode, passkey_encrypted, status')
      .eq('id', payment.destination_id)
      .eq('merchant_id', payment.merchant_id)
      .maybeSingle()
    if (error) throw error
    return data
  },
  verifyWithProvider: (args: { destination: Record<string, unknown>; checkoutRequestId: string; expectedAmount: number }) => {
    if (!adapter) throw new TypeError('Daraja requery is disabled')
    return adapter.queryStkStatus({ destination: args.destination as never, checkoutRequestId: args.checkoutRequestId, expectedAmount: args.expectedAmount })
  },
  async applyVerifiedOutcome(args: {
    payment_id: string; merchant_id: string; outcome: string; result_code: number | null;
    result_desc: string | null; mpesa_receipt: string | null; callback_hash: string | null; verification_source: string;
  }) {
    const { data, error } = await db.rpc('apply_verified_payment_outcome', {
      p_payment_id: args.payment_id,
      p_merchant_id: args.merchant_id,
      p_outcome: args.outcome,
      p_result_code: args.result_code,
      p_result_desc: args.result_desc,
      p_mpesa_receipt: args.mpesa_receipt,
      p_callback_hash: args.callback_hash,
      p_verification_source: args.verification_source,
    })
    if (error) throw error
    return data
  },
})

Deno.serve(handler)
