import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { createWebhookDeliveryHandler } from '../_shared/webhook-delivery.mjs'
import { parseKeyring } from '../_shared/keyring.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
const workerSecret = Deno.env.get('WEBHOOK_DELIVERY_SECRET')
if (!supabaseUrl || !backendSecretKey || !workerSecret) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const enabled = Deno.env.get('WEBHOOK_DELIVERY_ENABLED') === 'true'
const keyring = parseKeyring(Deno.env.get('WEBHOOK_SIGNING_KEYRING'))

const handler = createWebhookDeliveryHandler({
  enabled,
  workerSecret,
  keyring,
  async claimDelivery() {
    const { data, error } = await db.rpc('claim_webhook_delivery')
    if (error) throw error
    return data?.[0] ?? null
  },
  async loadMerchant(merchantId: string) {
    const { data, error } = await db
      .from('merchants')
      .select('webhook_url, signing_secret_encrypted')
      .eq('id', merchantId)
      .maybeSingle()
    if (error) throw error
    return data
  },
  async finishDelivery(args: { delivery_id: string; outcome: string; status_code?: number | null; error_code?: string | null; retry_delay_seconds?: number }) {
    const { error } = await db.rpc('finish_webhook_delivery', {
      p_delivery_id: args.delivery_id,
      p_outcome: args.outcome,
      p_status_code: args.status_code ?? null,
      p_error_code: args.error_code ?? null,
      p_retry_delay_seconds: args.retry_delay_seconds ?? 30,
    })
    if (error) throw error
  },
})

Deno.serve(handler)
