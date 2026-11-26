import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { withClerkAuth, jsonResponse } from '../_shared/context.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function handle(request: Request, ctx: { context: { merchantId: string; role: string; can: (permission: string) => boolean }; origin: string | null; allowedOrigins: string[] }) {
  const { context, origin, allowedOrigins } = ctx
  const url = new URL(request.url)
  const parts = url.pathname.replace(/^\/+|\/+$/g, '').split('/')

  if (request.method === 'GET' && (parts[1] === undefined || parts[1] === 'payments') && !parts[2]) {
    if (!context.can('payments:read')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const limitParam = Number(url.searchParams.get('limit') ?? '100')
    const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, Math.floor(limitParam))) : 100
    const statusFilter = url.searchParams.get('status')
    const query = db
      .from('payments')
      .select('id, merchant_reference, amount, currency, phone, account_reference, description, status, provider, created_at, updated_at, settlement_id')
      .eq('merchant_id', context.merchantId)
      .order('created_at', { ascending: false })
      .limit(limit)
    const { data, error } = statusFilter && /^[a-z_]{1,20}$/.test(statusFilter) ? await query.eq('status', statusFilter) : await query
    if (error) return jsonResponse(503, { error: 'payments_unavailable' }, origin, allowedOrigins)
    return jsonResponse(200, { payments: data, viewer: { role: context.role } }, origin, allowedOrigins)
  }

  if (request.method === 'GET' && parts[1] === 'payments' && parts[2]) {
    if (!context.can('payments:read')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    if (!UUID_RE.test(parts[2])) return jsonResponse(422, { error: 'invalid_payment_id' }, origin, allowedOrigins)
    const { data: payment, error } = await db
      .from('payments')
      .select('id, merchant_id, merchant_reference, amount, currency, phone, account_reference, description, status, provider, callback_data, verified_at, verification_source, settlement_id, created_at, updated_at')
      .eq('id', parts[2])
      .eq('merchant_id', context.merchantId)
      .maybeSingle()
    if (error) return jsonResponse(503, { error: 'payment_unavailable' }, origin, allowedOrigins)
    if (!payment) return jsonResponse(404, { error: 'payment_not_found' }, origin, allowedOrigins)
    const { data: events } = await db
      .from('payment_events')
      .select('id, event_type, from_status, to_status, actor, data, created_at')
      .eq('payment_id', parts[2])
      .eq('merchant_id', context.merchantId)
      .order('created_at', { ascending: true })
      .limit(200)
    return jsonResponse(200, { payment, events: events ?? [] }, origin, allowedOrigins)
  }

  return jsonResponse(405, { error: 'method_not_allowed' }, origin, allowedOrigins)
}

const clerkRoute = withClerkAuth(handle, { requirePermission: 'payments:read' })
Deno.serve((request: Request) => clerkRoute(request, { db }))
