import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { createPublicCheckoutHandler } from '../_shared/checkout.mjs'
import { paymentIntentsAvailable } from '../_shared/payment-intent-handler.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})
// Only the Melyqra site that serves /checkout/<id> may call this from a browser.
const allowedOrigins = (Deno.env.get('API_ALLOWED_ORIGINS') ?? '').split(',').map((item) => item.trim()).filter(Boolean)

const handler = createPublicCheckoutHandler({
  enabled: paymentIntentsAvailable(Deno.env),
  liveEnabled: Deno.env.get('PAYMENTS_LIVE_ENABLED') === 'true',
  allowedOrigins,
  async getPublicSession(sessionId: string) {
    const { data, error } = await db.rpc('get_checkout_session_public', { p_session_id: sessionId })
    if (error) throw error
    return data
  },
  async startPayment(sessionId: string, phone: string) {
    const { data, error } = await db.rpc('start_checkout_payment', { p_session_id: sessionId, p_phone: phone })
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
})

Deno.serve(handler)
