import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { withAuth, jsonResponse, readBoundedJson, routeSegments } from '../_shared/context.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const INVITABLE_ROLES = ['admin', 'developer', 'finance', 'operations', 'analyst']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

async function auditLog(merchantId: string, actor: string, action: string, detail: Record<string, unknown> = {}) {
  try {
    await db.rpc('append_audit_log', { p_merchant_id: merchantId, p_actor: actor, p_action: action, p_detail: detail })
  } catch {
    // Audit is best-effort on the request path.
  }
}

/** Map RPC errors raised by the membership functions to API responses. */
function rpcFailure(error: { code?: string; message?: string }, fallback: string): [number, string] {
  if (error.code === '42501') return [403, 'insufficient_permission']
  if (error.code === '22023') return [422, 'invalid_request']
  if (error.code === 'P0001' && /already a member/.test(error.message ?? '')) return [409, 'already_a_member']
  if (error.code === 'P0001' && /not found/.test(error.message ?? '')) return [404, 'member_not_found']
  return [503, fallback]
}

async function handle(request: Request, ctx: { context: { merchantId: string; userId: string; can: (permission: string) => boolean }; origin: string | null; allowedOrigins: string[] }) {
  const { context, origin, allowedOrigins } = ctx
  const parts = routeSegments(request, 'merchant-members')

  if (request.method === 'GET' && parts.length === 0) {
    const { data, error } = await db
      .from('merchant_memberships')
      .select('id, user_id, email, role, status, created_at, accepted_at')
      .eq('merchant_id', context.merchantId)
      .neq('status', 'removed')
      .order('created_at', { ascending: true })
    if (error) return jsonResponse(503, { error: 'members_unavailable' }, origin, allowedOrigins)
    return jsonResponse(200, { members: data }, origin, allowedOrigins)
  }

  if (request.method === 'POST' && parts.length === 1 && parts[0] === 'invite') {
    if (!context.can('team:manage')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const body = await readBoundedJson(request).catch(() => null)
    const b = body as Record<string, unknown>
    const email = typeof b?.email === 'string' ? b.email.trim().toLowerCase() : ''
    if (!EMAIL.test(email) || email.length > 254) return jsonResponse(422, { error: 'invalid_email' }, origin, allowedOrigins)
    if (typeof b?.role !== 'string' || !INVITABLE_ROLES.includes(b.role)) return jsonResponse(422, { error: 'invalid_role' }, origin, allowedOrigins)
    const { data, error } = await db.rpc('invite_member', {
      p_merchant_id: context.merchantId,
      p_email: email,
      p_role: b.role,
      p_invited_by: context.userId,
    })
    if (error) {
      const [status, code] = rpcFailure(error, 'invite_failed')
      return jsonResponse(status, { error: code }, origin, allowedOrigins)
    }
    await auditLog(context.merchantId, context.userId, 'member.invited', { member_id: (data as { id: string }).id, role: b.role })
    return jsonResponse(201, data, origin, allowedOrigins)
  }

  if (request.method === 'PATCH' && parts.length === 2 && parts[1] === 'role') {
    if (!context.can('team:manage')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const memberId = parts[0]
    if (!UUID.test(memberId)) return jsonResponse(404, { error: 'member_not_found' }, origin, allowedOrigins)
    const body = await readBoundedJson(request).catch(() => null)
    const b = body as Record<string, unknown>
    if (typeof b?.role !== 'string' || !INVITABLE_ROLES.includes(b.role)) return jsonResponse(422, { error: 'invalid_role' }, origin, allowedOrigins)
    const { data, error } = await db.rpc('update_member_role', {
      p_merchant_id: context.merchantId,
      p_member_id: memberId,
      p_new_role: b.role,
      p_actor_user_id: context.userId,
    })
    if (error) {
      const [status, code] = rpcFailure(error, 'update_failed')
      return jsonResponse(status, { error: code }, origin, allowedOrigins)
    }
    await auditLog(context.merchantId, context.userId, 'member.role_changed', { member_id: memberId, role: b.role })
    return jsonResponse(200, data, origin, allowedOrigins)
  }

  if (request.method === 'DELETE' && parts.length === 1) {
    if (!context.can('team:manage')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const memberId = parts[0]
    if (!UUID.test(memberId)) return jsonResponse(404, { error: 'member_not_found' }, origin, allowedOrigins)
    const { data, error } = await db.rpc('remove_member', {
      p_merchant_id: context.merchantId,
      p_member_id: memberId,
      p_actor_user_id: context.userId,
    })
    if (error) {
      const [status, code] = rpcFailure(error, 'remove_failed')
      return jsonResponse(status, { error: code }, origin, allowedOrigins)
    }
    await auditLog(context.merchantId, context.userId, 'member.removed', { member_id: memberId })
    return jsonResponse(200, data, origin, allowedOrigins)
  }

  return jsonResponse(405, { error: 'method_not_allowed' }, origin, allowedOrigins)
}

const authedRoute = withAuth(handle, { requirePermission: 'payments:read' })
Deno.serve((request: Request) => authedRoute(request, { db }))
