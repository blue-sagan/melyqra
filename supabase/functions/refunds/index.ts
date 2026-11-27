import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { withClerkAuth, jsonResponse, readBoundedJson, routeSegments } from '../_shared/context.mjs'
import { refundExecutionMode, SIMULATED_REVERSAL_REFERENCE } from '../_shared/refund-execution.mjs'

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
  const parts = routeSegments(request, 'refunds')

  if (request.method === 'GET' && parts.length === 0) {
    if (!context.can('payments:read')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const { data, error } = await db
      .from('refunds')
      .select('id, payment_id, amount, currency, reason, status, requested_by, approved_by, executed_by, created_at')
      .eq('merchant_id', context.merchantId)
      .order('created_at', { ascending: false })
      .limit(200)
    if (error) return jsonResponse(503, { error: 'refunds_unavailable' }, origin, allowedOrigins)
    return jsonResponse(200, { refunds: data }, origin, allowedOrigins)
  }

  if (request.method === 'POST' && parts.length === 1 && parts[0] === 'request') {
    if (!context.can('refunds:request')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const body = await readBoundedJson(request).catch(() => null)
    const b = body as Record<string, unknown>
    const amount = Number(b?.amount)
    if (typeof b?.payment_id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(b.payment_id)) return jsonResponse(422, { error: 'invalid_payment_id' }, origin, allowedOrigins)
    if (!Number.isInteger(amount) || amount < 1 || amount > 250000) return jsonResponse(422, { error: 'invalid_amount' }, origin, allowedOrigins)
    const { data, error } = await db.rpc('request_refund', {
      p_merchant_id: context.merchantId,
      p_payment_id: b.payment_id,
      p_amount: amount,
      p_reason: typeof b?.reason === 'string' ? b.reason.slice(0, 500) : '',
      p_requested_by: context.clerkUserId,
    })
    if (error) return jsonResponse(503, { error: 'refund_request_failed' }, origin, allowedOrigins)
    await auditLog(context.merchantId, context.clerkUserId, 'refund.requested', { payment_id: b.payment_id, amount })
    return jsonResponse(201, data, origin, allowedOrigins)
  }

  if (request.method === 'POST' && parts.length === 2 && parts[1] === 'approve') {
    if (!context.can('refunds:approve')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const { data, error } = await db.rpc('approve_refund', { p_merchant_id: context.merchantId, p_refund_id: parts[0], p_approved_by: context.clerkUserId })
    if (error) return jsonResponse(503, { error: 'refund_approve_failed' }, origin, allowedOrigins)
    await auditLog(context.merchantId, context.clerkUserId, 'refund.approved', { refund_id: parts[0] })
    return jsonResponse(200, data, origin, allowedOrigins)
  }

  if (request.method === 'POST' && parts.length === 2 && parts[1] === 'execute') {
    if (!context.can('refunds:execute')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    // Fail closed before touching state: there is no real Reversal API call yet.
    if (refundExecutionMode(Deno.env) !== 'simulated') return jsonResponse(501, { error: 'refund_execution_unavailable' }, origin, allowedOrigins)
    const { error: startError } = await db.rpc('execute_refund', { p_merchant_id: context.merchantId, p_refund_id: parts[0], p_executed_by: context.clerkUserId })
    if (startError) return jsonResponse(503, { error: 'refund_execute_failed' }, origin, allowedOrigins)
    // Sandbox-only simulated reversal (guarded above). A production build must
    // call the Daraja Reversal API here and finalize from its result callback.
    const { data, error } = await db.rpc('finalize_refund', { p_merchant_id: context.merchantId, p_refund_id: parts[0], p_provider_reference: SIMULATED_REVERSAL_REFERENCE, p_status: 'completed' })
    if (error) return jsonResponse(503, { error: 'refund_finalize_failed' }, origin, allowedOrigins)
    await auditLog(context.merchantId, context.clerkUserId, 'refund.executed', { refund_id: parts[0] })
    return jsonResponse(200, data, origin, allowedOrigins)
  }

  return jsonResponse(405, { error: 'method_not_allowed' }, origin, allowedOrigins)
}

const clerkRoute = withClerkAuth(handle, { requirePermission: 'payments:read' })
Deno.serve((request: Request) => clerkRoute(request, { db }))
