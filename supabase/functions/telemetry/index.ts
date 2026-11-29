import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { createTelemetryHandler, NIL_UUID } from '../_shared/telemetry.mjs'

// Public, unauthenticated beacon endpoint for first-party page analytics and
// browser error reports. All validation and scrubbing happens server-side in
// _shared/telemetry.mjs; only our own origins are accepted.

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const handler = createTelemetryHandler({
  allowedOrigins: () => (Deno.env.get('API_ALLOWED_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  insertEvent: async (row) => {
    const { error } = await db.from('analytics_events').insert(row)
    if (error) throw error
  },
  insertError: async (row) => {
    const { error } = await db.from('client_errors').insert(row)
    if (error) throw error
  },
  rateLimit: async (bucket, limit, windowSeconds) => {
    const { data, error } = await db.rpc('check_api_rate_limit', { p_merchant_id: NIL_UUID, p_bucket: bucket, p_limit: limit, p_window_seconds: windowSeconds })
    if (error) throw error
    return data === true
  },
  // The visitor hash is salted with a server secret so it cannot be reversed
  // to an IP address; the IP itself is never stored.
  salt: () => Deno.env.get('TELEMETRY_SALT') ?? backendSecretKey,
})

Deno.serve(handler)
