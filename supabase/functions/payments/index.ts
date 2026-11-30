import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { withAuth, jsonResponse, routeSegments } from '../_shared/context.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

// Payment ids are UUIDs (create_payment_intent) or legacy 'pay_<24 hex>'.
const PAYMENT_ID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|pay_[0-9a-f]{24})$/i

async function handle(request: Request, ctx: { context: { merchantId: string; role: string; can: (permission: string) => boolean }; origin: string | null; allowedOrigins: string[] }) {
  const { context, origin, allowedOrigins } = ctx
  const url = new URL(request.url)
  const parts = routeSegments(request, 'payments')

  if (request.method === 'GET' && parts.length === 0) {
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

  // Compact, poll-friendly snapshot for the live payment tracker.
  if (request.method === 'GET' && parts.length === 2 && parts[1] === 'status') {
    if (!PAYMENT_ID_RE.test(parts[0])) return jsonResponse(422, { error: 'invalid_payment_id' }, origin, allowedOrigins)
    const { data: payment, error } = await db
      .from('payments')
      .select('id, amount, currency, phone, account_reference, status, checkout_request_id, mpesa_receipt, result_code, result_desc, verified_at, created_at, updated_at')
      .eq('id', parts[0])
      .eq('merchant_id', context.merchantId)
      .maybeSingle()
    if (error) return jsonResponse(503, { error: 'payment_unavailable' }, origin, allowedOrigins)
    if (!payment) return jsonResponse(404, { error: 'payment_not_found' }, origin, allowedOrigins)
    const { data: job } = await db
      .from('payment_provider_jobs')
      .select('status, attempts, last_error_code, next_attempt_at')
      .eq('payment_id', parts[0])
      .eq('merchant_id', context.merchantId)
      .maybeSingle()
    const { checkout_request_id: checkoutRequestId, ...rest } = payment as Record<string, unknown>
    return jsonResponse(200, { ...rest, checkout_request_id_present: Boolean(checkoutRequestId), job: job ?? null }, origin, allowedOrigins)
  }

  if (request.method === 'GET' && parts.length === 1) {
    if (!context.can('payments:read')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    if (!PAYMENT_ID_RE.test(parts[0])) return jsonResponse(422, { error: 'invalid_payment_id' }, origin, allowedOrigins)
    const { data: payment, error } = await db
      .from('payments')
      .select('id, merchant_id, merchant_reference, amount, currency, phone, account_reference, description, status, provider, callback_data, verified_at, verification_source, settlement_id, created_at, updated_at')
      .eq('id', parts[0])
      .eq('merchant_id', context.merchantId)
      .maybeSingle()
    if (error) return jsonResponse(503, { error: 'payment_unavailable' }, origin, allowedOrigins)
    if (!payment) return jsonResponse(404, { error: 'payment_not_found' }, origin, allowedOrigins)
    const { data: events } = await db
      .from('payment_events')
      .select('id, event_type, from_status, to_status, actor, data, created_at')
      .eq('payment_id', parts[0])
      .eq('merchant_id', context.merchantId)
      .order('created_at', { ascending: true })
      .limit(200)
    return jsonResponse(200, { payment, events: events ?? [] }, origin, allowedOrigins)
  }

  return jsonResponse(405, { error: 'method_not_allowed' }, origin, allowedOrigins)
}

const authedRoute = withAuth(handle, { requirePermission: 'payments:read' })
Deno.serve((request: Request) => authedRoute(request, { db }))
