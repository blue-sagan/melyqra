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

async function handle(request: Request, ctx: { context: { merchantId: string; clerkUserId: string; can: (permission: string) => boolean }; origin: string | null; allowedOrigins: string[] }) {
  const { context, origin, allowedOrigins } = ctx
  const url = new URL(request.url)
  const parts = routeSegments(request, 'merchant-members')

  if (request.method === 'GET' && parts.length === 0) {
    const { data, error } = await db
      .from('merchant_memberships')
      .select('id, clerk_user_id, email, role, status, created_at')
      .eq('merchant_id', context.merchantId)
      .order('created_at', { ascending: true })
    if (error) return jsonResponse(503, { error: 'members_unavailable' }, origin, allowedOrigins)
    return jsonResponse(200, { members: data }, origin, allowedOrigins)
  }

  if (request.method === 'POST' && parts.length === 1 && parts[0] === 'invite') {
    if (!context.can('team:manage')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const body = await readBoundedJson(request).catch(() => null)
    const b = body as Record<string, unknown>
    if (typeof b?.clerk_user_id !== 'string' || !/^[A-Za-z0-9_|-]{1,128}$/.test(b.clerk_user_id)) return jsonResponse(422, { error: 'invalid_clerk_user_id' }, origin, allowedOrigins)
    if (typeof b?.email !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email)) return jsonResponse(422, { error: 'invalid_email' }, origin, allowedOrigins)
    if (typeof b?.role !== 'string' || !['admin', 'developer', 'finance', 'operations', 'analyst'].includes(b.role)) return jsonResponse(422, { error: 'invalid_role' }, origin, allowedOrigins)
    const { data, error } = await db.rpc('invite_member', {
      p_merchant_id: context.merchantId,
      p_clerk_user_id: b.clerk_user_id,
      p_email: b.email,
      p_role: b.role,
      p_invited_by: context.clerkUserId,
    })
    if (error) return jsonResponse(503, { error: 'invite_failed' }, origin, allowedOrigins)
    await auditLog(context.merchantId, context.clerkUserId, 'member.invited', { clerk_user_id: b.clerk_user_id, role: b.role })
    return jsonResponse(201, data, origin, allowedOrigins)
  }

  if (request.method === 'PATCH' && parts.length === 2 && parts[1] === 'role') {
    if (!context.can('team:manage')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const targetClerkId = parts[0]
    const body = await readBoundedJson(request).catch(() => null)
    const b = body as Record<string, unknown>
    if (typeof b?.role !== 'string' || !['admin', 'developer', 'finance', 'operations', 'analyst'].includes(b.role)) return jsonResponse(422, { error: 'invalid_role' }, origin, allowedOrigins)
    const { data, error } = await db.rpc('update_member_role', {
      p_merchant_id: context.merchantId,
      p_target_clerk_user_id: targetClerkId,
      p_new_role: b.role,
      p_actor_clerk_user_id: context.clerkUserId,
    })
    if (error) return jsonResponse(503, { error: 'update_failed' }, origin, allowedOrigins)
    await auditLog(context.merchantId, context.clerkUserId, 'member.role_changed', { clerk_user_id: targetClerkId, role: b.role })
    return jsonResponse(200, data, origin, allowedOrigins)
  }

  if (request.method === 'DELETE' && parts.length === 1) {
    if (!context.can('team:manage')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const { data, error } = await db.rpc('remove_member', { p_merchant_id: context.merchantId, p_target_clerk_user_id: parts[0] })
    if (error) return jsonResponse(503, { error: 'remove_failed' }, origin, allowedOrigins)
    await auditLog(context.merchantId, context.clerkUserId, 'member.removed', { clerk_user_id: parts[0] })
    return jsonResponse(200, data, origin, allowedOrigins)
  }

  return jsonResponse(405, { error: 'method_not_allowed' }, origin, allowedOrigins)
}

const clerkRoute = withClerkAuth(handle, { requirePermission: 'payments:read' })
Deno.serve((request: Request) => clerkRoute(request, { db }))
