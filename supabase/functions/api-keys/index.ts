import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { withClerkAuth, jsonResponse, readBoundedJson, routeSegments } from '../_shared/context.mjs'
import { canManageApiKeyEnvironment } from '../_shared/merchant-permissions.mjs'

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

const VALID_SCOPES = ['payments:read', 'payments:write', 'refunds:request', 'webhooks:manage']
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function handle(request: Request, ctx: { context: { merchantId: string; clerkUserId: string; role: string; can: (p: string) => boolean }; origin: string | null; allowedOrigins: string[] }) {
  const { context, origin, allowedOrigins } = ctx
  const url = new URL(request.url)
  const parts = routeSegments(request, 'api-keys')

  if (request.method === 'GET' && parts.length === 0) {
    if (!context.can('api_keys:manage') && !context.can('api_keys:manage_test')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const { data, error } = await db
      .from('api_keys')
      .select('id, name, key_prefix, scopes, environment, created_at, last_used_at, revoked_at, rate_limit_per_minute')
      .eq('merchant_id', context.merchantId)
      .order('created_at', { ascending: false })
    if (error) return jsonResponse(503, { error: 'keys_unavailable' }, origin, allowedOrigins)
    return jsonResponse(200, { keys: data }, origin, allowedOrigins)
  }

  // API request logs (write-once rows produced by the payment-intents API).
  if (request.method === 'GET' && parts.length === 1 && parts[0] === 'logs') {
    if (!context.can('api_keys:manage') && !context.can('api_keys:manage_test')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const { data, error } = await db
      .from('api_request_logs')
      .select('id, api_key_id, endpoint, method, status_code, latency_ms, created_at')
      .eq('merchant_id', context.merchantId)
      .order('created_at', { ascending: false })
      .limit(100)
    if (error) return jsonResponse(503, { error: 'logs_unavailable' }, origin, allowedOrigins)
    return jsonResponse(200, { logs: data }, origin, allowedOrigins)
  }

  if (request.method === 'POST' && parts.length === 1 && parts[0] === 'create') {
    const body = await readBoundedJson(request).catch(() => null)
    const b = body as Record<string, unknown>
    const environment = b?.environment === 'live' ? 'live' : 'test'
    if (!canManageApiKeyEnvironment(context.role, environment)) {
      return jsonResponse(403, { error: environment === 'live' ? 'live_keys_require_owner_admin' : 'insufficient_permission' }, origin, allowedOrigins)
    }
    if (typeof b?.name !== 'string' || !/^[A-Za-z0-9 ._-]{1,64}$/.test(b.name)) return jsonResponse(422, { error: 'invalid_name' }, origin, allowedOrigins)
    if (!Array.isArray(b?.scopes) || !b.scopes.every((s) => VALID_SCOPES.includes(s))) return jsonResponse(422, { error: 'invalid_scopes' }, origin, allowedOrigins)
    const rateLimit = typeof b?.rate_limit_per_minute === 'number' ? Math.min(10000, Math.max(1, Math.floor(b.rate_limit_per_minute))) : 120
    const { data, error } = await db.rpc('create_api_key', {
      p_merchant_id: context.merchantId,
      p_name: b.name,
      p_scopes: b.scopes,
      p_environment: environment,
      p_created_by: context.clerkUserId,
      p_rate_limit_per_minute: rateLimit,
    })
    if (error) return jsonResponse(503, { error: 'key_creation_failed' }, origin, allowedOrigins)
    const created = data as { id: string; environment: string }
    await auditLog(context.merchantId, context.clerkUserId, 'api_key.created', { key_id: created.id, environment: created.environment, scopes: b.scopes })
    return jsonResponse(201, data, origin, allowedOrigins)
  }

  if (request.method === 'DELETE' && parts.length === 1) {
    if (!context.can('api_keys:manage') && !context.can('api_keys:manage_test')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    if (!UUID_RE.test(parts[0])) return jsonResponse(422, { error: 'invalid_key_id' }, origin, allowedOrigins)
    // Revocation is authorised against the key's own environment: a developer
    // (test-only) must not be able to revoke the merchant's live keys.
    const { data: key, error: keyError } = await db.from('api_keys').select('environment, revoked_at').eq('id', parts[0]).eq('merchant_id', context.merchantId).maybeSingle()
    if (keyError) return jsonResponse(503, { error: 'revoke_failed' }, origin, allowedOrigins)
    if (!key || key.revoked_at) return jsonResponse(404, { error: 'key_not_found' }, origin, allowedOrigins)
    if (!canManageApiKeyEnvironment(context.role, key.environment)) {
      return jsonResponse(403, { error: key.environment === 'live' ? 'live_keys_require_owner_admin' : 'insufficient_permission' }, origin, allowedOrigins)
    }
    const { data, error } = await db.rpc('revoke_api_key', { p_merchant_id: context.merchantId, p_key_id: parts[0], p_revoked_by: context.clerkUserId })
    if (error) return jsonResponse(503, { error: 'revoke_failed' }, origin, allowedOrigins)
    await auditLog(context.merchantId, context.clerkUserId, 'api_key.revoked', { key_id: parts[0] })
    return jsonResponse(200, data, origin, allowedOrigins)
  }

  return jsonResponse(405, { error: 'method_not_allowed' }, origin, allowedOrigins)
}

const clerkRoute = withClerkAuth(handle, { requirePermission: 'payments:read' })
Deno.serve((request: Request) => clerkRoute(request, { db }))
