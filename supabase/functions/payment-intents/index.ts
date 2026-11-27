import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { createPaymentIntentHandler, mapIntentRpcError } from '../_shared/payment-intent-handler.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})
const allowedOrigins = (Deno.env.get('API_ALLOWED_ORIGINS') ?? '').split(',').map((item) => item.trim()).filter(Boolean)

const handler = createPaymentIntentHandler({
  enabled: Deno.env.get('PAYMENT_INTENTS_ENABLED') === 'true',
  workerEnabled: Deno.env.get('DARAJA_STK_WORKER_ENABLED') === 'true',
  liveEnabled: Deno.env.get('PAYMENTS_LIVE_ENABLED') === 'true',
  allowedOrigins,
  async findApiKey(prefix: string) {
    const { data, error } = await db.from('api_keys').select('id, merchant_id, key_hash, scopes, revoked_at, rate_limit_per_minute').eq('key_prefix', prefix).is('revoked_at', null).maybeSingle()
    if (error) throw error
    return data
  },
  async checkRateLimit(args: { merchant_id: string; bucket: string; limit: number; window_seconds: number }) {
    const { data, error } = await db.rpc('check_api_rate_limit', {
      p_merchant_id: args.merchant_id,
      p_bucket: args.bucket,
      p_limit: args.limit,
      p_window_seconds: args.window_seconds,
    })
    if (error) throw error
    return data === true
  },
  async findMerchant(merchantId: string) {
    const { data, error } = await db.from('merchants').select('status').eq('id', merchantId).maybeSingle()
    if (error) throw error
    return data
  },
  async writeIntent(args: Record<string, unknown>) {
    const { data, error } = await db.rpc('create_payment_intent', {
      p_merchant_id: args.merchant_id,
      p_destination_id: args.destination_id,
      p_idempotency_key: args.idempotency_key,
      p_request_hash: args.request_hash,
      p_amount: args.amount,
      p_phone: args.phone,
      p_account_reference: args.account_reference,
      p_merchant_reference: args.merchant_reference,
      p_description: args.description,
    })
    if (error) throw mapIntentRpcError(error)
    return data as { payment_id: string; status: string; created_at: string; replayed: boolean }
  },
  async markApiKeyUsed(id: string) {
    await db.from('api_keys').update({ last_used_at: new Date().toISOString() }).eq('id', id)
  },
  async logApiRequest(entry: Record<string, unknown>) {
    await db.from('api_request_logs').insert({
      merchant_id: entry.merchant_id,
      api_key_id: entry.api_key_id,
      endpoint: entry.endpoint,
      method: entry.method,
      status_code: entry.status_code,
      latency_ms: entry.latency_ms,
    })
  },
})

Deno.serve(handler)
