import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { createDarajaAdapter } from '../_shared/daraja-adapter.mjs'
import { createDarajaDispatchHandler } from '../_shared/daraja-dispatch-handler.mjs'
import { parseKeyring } from '../_shared/keyring.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
const workerSecret = Deno.env.get('DARAJA_DISPATCH_SECRET')
const destinationKeyring = parseKeyring(Deno.env.get('DARAJA_DESTINATION_KEYRING'))
const environment = Deno.env.get('DARAJA_ENVIRONMENT') ?? 'sandbox'
const workerFlag = Deno.env.get('DARAJA_STK_WORKER_ENABLED')
const workerEnabled = workerFlag === 'true' || (workerFlag == null && environment === 'sandbox')
if (!supabaseUrl || !backendSecretKey || !workerSecret) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
const adapter = workerEnabled ? createDarajaAdapter({
  environment,
  productionEnabled: Deno.env.get('DARAJA_PRODUCTION_ENABLED') === 'true',
  consumerKey: Deno.env.get('DARAJA_CONSUMER_KEY') ?? '',
  consumerSecret: Deno.env.get('DARAJA_CONSUMER_SECRET') ?? '',
  callbackUrl: Deno.env.get('DARAJA_CALLBACK_URL') ?? '',
  destinationKeyring,
}) : null

const handler = createDarajaDispatchHandler({
  workerSecret,
  enabled: workerEnabled,
  async reapStaleJobs() {
    const { error } = await db.rpc('reap_stale_payment_provider_jobs')
    if (error) throw error
  },
  async claimJob() {
    const { data, error } = await db.rpc('claim_payment_provider_job')
    if (error) throw error
    return data?.[0] ?? null
  },
  async loadPaymentDestination(job: { payment_id: string; merchant_id: string }) {
    const { data: payment, error: paymentError } = await db.from('payments')
      .select('id, merchant_id, destination_id, amount, phone, account_reference, description, status')
      .eq('id', job.payment_id).eq('merchant_id', job.merchant_id).maybeSingle()
    if (paymentError) throw paymentError
    if (!payment) return null
    const { data: destination, error: destinationError } = await db.from('destinations')
      .select('id, merchant_id, type, shortcode, passkey_encrypted, status')
      .eq('id', payment.destination_id).eq('merchant_id', job.merchant_id).maybeSingle()
    if (destinationError) throw destinationError
    return { payment, destination }
  },
  submit: ({ payment, destination }: { payment: Record<string, unknown>; destination: Record<string, unknown> }) => {
    if (!adapter) throw new TypeError('Daraja worker is disabled')
    return adapter.initiateStkPush({ payment, destination })
  },
  async finishJob(args: Record<string, unknown>) {
    const { data, error } = await db.rpc('finish_payment_provider_job', {
      p_job_id: args.job_id,
      p_outcome: args.outcome,
      p_error_code: args.error_code ?? null,
      p_retry_delay_seconds: args.retry_delay_seconds ?? 30,
      p_merchant_request_id: args.merchant_request_id ?? null,
      p_checkout_request_id: args.checkout_request_id ?? null,
    })
    if (error) throw error
    return data
  },
})

Deno.serve(handler)
