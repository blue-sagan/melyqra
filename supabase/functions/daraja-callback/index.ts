import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { createDarajaAdapter, DarajaCallError } from '../_shared/daraja-adapter.mjs'
import { createDarajaCallbackHandler } from '../_shared/daraja-callback-handler.mjs'
import { parseKeyring } from '../_shared/keyring.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const environment = Deno.env.get('DARAJA_ENVIRONMENT') ?? 'sandbox'
const callbackFlag = Deno.env.get('DARAJA_CALLBACK_ENABLED')
const enabled = callbackFlag === 'true' || (callbackFlag == null && environment === 'sandbox')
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

const handler = createDarajaCallbackHandler({
  enabled,
  async findPaymentByCheckout(checkoutRequestId: string) {
    const { data, error } = await db
      .from('payments')
      .select('id, merchant_id, destination_id, amount, status, checkout_request_id')
      .eq('checkout_request_id', checkoutRequestId)
      .maybeSingle()
    if (error) throw error
    return data
  },
  async recordReceipt(args: { payment_id: string; merchant_id: string; checkout_request_id: string; payload_hash: string; verification_status: string }) {
    const { data, error } = await db.rpc('record_callback_receipt', {
      p_payment_id: args.payment_id,
      p_merchant_id: args.merchant_id,
      p_checkout_request_id: args.checkout_request_id,
      p_payload_hash: args.payload_hash,
      p_verification_status: args.verification_status,
    })
    if (error) throw error
    return data as { replayed: boolean } | null
  },
  async updateReceiptStatus(paymentId: string, payloadHash: string, status: string) {
    const { error } = await db.rpc('update_callback_receipt_status', {
      p_payment_id: paymentId,
      p_payload_hash: payloadHash,
      p_status: status,
    })
    if (error) throw error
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
  async verifyWithProvider(args: { destination: Record<string, unknown>; checkoutRequestId: string; expectedAmount: number }) {
    if (!adapter) throw new TypeError('Daraja callback verification is disabled')
    return adapter.queryStkStatus({
      destination: args.destination as never,
      checkoutRequestId: args.checkoutRequestId,
      expectedAmount: args.expectedAmount,
    })
  },
  async applyVerifiedOutcome(args: {
    payment_id: string; merchant_id: string; outcome: string; result_code: number | null;
    result_desc: string | null; mpesa_receipt: string | null; callback_hash: string; verification_source: string;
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
