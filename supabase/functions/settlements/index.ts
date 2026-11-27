import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { withClerkAuth, jsonResponse, readBoundedJson, routeSegments } from '../_shared/context.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

async function auditLog(merchantId: string, actor: string, action: string, detail: Record<string, unknown> = {}) {
  try {
    await db.rpc('append_audit_log', { p_merchant_id: merchantId, p_actor: actor, p_action: action, p_detail: detail })
  } catch {
    // Audit is best-effort on the request path.
  }
}

async function handle(request: Request, ctx: { context: { merchantId: string; clerkUserId: string; can: (p: string) => boolean }; origin: string | null; allowedOrigins: string[] }) {
  const { context, origin, allowedOrigins } = ctx
  const url = new URL(request.url)
  const parts = routeSegments(request, 'settlements')

  if (request.method === 'GET' && parts.length === 0) {
    if (!context.can('settlements:read')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const { data, error } = await db
      .from('settlements')
      .select('id, reference, amount, currency, status, provider, payment_count, processed_at, notes')
      .eq('merchant_id', context.merchantId)
      .order('processed_at', { ascending: false })
      .limit(200)
    if (error) return jsonResponse(503, { error: 'settlements_unavailable' }, origin, allowedOrigins)
    return jsonResponse(200, { settlements: data }, origin, allowedOrigins)
  }

  if (request.method === 'POST' && parts.length === 1 && parts[0] === 'reconcile') {
    if (!context.can('settlements:manage')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const body = await readBoundedJson(request).catch(() => null)
    const b = body as Record<string, unknown>
    if (typeof b?.reference !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(b.reference)) return jsonResponse(422, { error: 'invalid_reference' }, origin, allowedOrigins)
    const amount = Number(b?.amount)
    if (!Number.isInteger(amount) || amount < 0) return jsonResponse(422, { error: 'invalid_amount' }, origin, allowedOrigins)
    const paymentIds = Array.isArray(b?.payment_ids) ? (b.payment_ids as unknown[]).filter((x) => typeof x === 'string') : []
    const { data, error } = await db.rpc('reconcile_settlement', {
      p_merchant_id: context.merchantId,
      p_reference: b.reference,
      p_amount: amount,
      p_payment_ids: paymentIds,
      p_notes: typeof b?.notes === 'string' ? b.notes.slice(0, 500) : null,
    })
    if (error) return jsonResponse(503, { error: 'reconcile_failed' }, origin, allowedOrigins)
    await auditLog(context.merchantId, context.clerkUserId, 'settlement.reconciled', { reference: b.reference, amount, payment_ids: paymentIds })
    return jsonResponse(201, data, origin, allowedOrigins)
  }

  return jsonResponse(405, { error: 'method_not_allowed' }, origin, allowedOrigins)
}

const clerkRoute = withClerkAuth(handle, { requirePermission: 'payments:read' })
Deno.serve((request: Request) => clerkRoute(request, { db }))
