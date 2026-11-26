import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { withClerkAuth, jsonResponse, readBoundedJson } from '../_shared/context.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const VALID_SCOPES = ['payments:read', 'payments:write', 'refunds:request', 'webhooks:manage']

async function handle(request: Request, ctx: { context: { merchantId: string; clerkUserId: string; can: (p: string) => boolean }; origin: string | null; allowedOrigins: string[] }) {
  const { context, origin, allowedOrigins } = ctx
  const url = new URL(request.url)
  const parts = url.pathname.replace(/^\/+|\/+$/g, '').split('/')

  if (request.method === 'GET' && parts[1] === 'keys') {
    if (!context.can('api_keys:manage') && !context.can('api_keys:manage_test')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const { data, error } = await db
      .from('api_keys')
      .select('id, name, key_prefix, scopes, environment, created_at, last_used_at, revoked_at, rate_limit_per_minute')
      .eq('merchant_id', context.merchantId)
      .order('created_at', { ascending: false })
    if (error) return jsonResponse(503, { error: 'keys_unavailable' }, origin, allowedOrigins)
    return jsonResponse(200, { keys: data }, origin, allowedOrigins)
  }

  if (request.method === 'POST' && parts[1] === 'keys' && parts[2] === 'create') {
    const body = await readBoundedJson(request).catch(() => null)
    const b = body as Record<string, unknown>
    const environment = b?.environment === 'live' ? 'live' : 'test'
    const canManage = context.can('api_keys:manage')
    const canManageTest = context.can('api_keys:manage_test')
    if (environment === 'live' && !canManage) return jsonResponse(403, { error: 'live_keys_require_owner_admin' }, origin, allowedOrigins)
    if (environment === 'test' && !canManage && !canManageTest) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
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
    return jsonResponse(201, data, origin, allowedOrigins)
  }

  if (request.method === 'DELETE' && parts[1] === 'keys' && parts[2]) {
    if (!context.can('api_keys:manage') && !context.can('api_keys:manage_test')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const { data, error } = await db.rpc('revoke_api_key', { p_merchant_id: context.merchantId, p_key_id: parts[2], p_revoked_by: context.clerkUserId })
    if (error) return jsonResponse(503, { error: 'revoke_failed' }, origin, allowedOrigins)
    return jsonResponse(200, data, origin, allowedOrigins)
  }

  return jsonResponse(405, { error: 'method_not_allowed' }, origin, allowedOrigins)
}

const clerkRoute = withClerkAuth(handle, { requirePermission: 'payments:read' })
Deno.serve((request: Request) => clerkRoute(request, { db }))
