import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { withAuth, jsonResponse, readBoundedJson, routeSegments } from '../_shared/context.mjs'
import { deleteAccount } from '../_shared/account.mjs'

// Self-service account deletion (DELETE /account with {"confirm": "<email>"}).
// The session is verified with Supabase Auth by withAuth; the user id comes
// from that verified session, never from the request body.

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

async function handle(request: Request, ctx: { context: { userId: string; email: string }; origin: string | null; allowedOrigins: string[] }) {
  const { context, origin, allowedOrigins } = ctx
  const parts = routeSegments(request, 'account')
  if (parts.length !== 0) return jsonResponse(404, { error: 'not_found' }, origin, allowedOrigins)

  if (request.method === 'GET') {
    const { data, error } = await db.rpc('account_deletion_preview', { p_user_id: context.userId })
    if (error) return jsonResponse(503, { error: 'account_unavailable' }, origin, allowedOrigins)
    return jsonResponse(200, { email: context.email, ...(data ?? {}) }, origin, allowedOrigins)
  }

  if (request.method !== 'DELETE' && request.method !== 'POST') return jsonResponse(405, { error: 'method_not_allowed' }, origin, allowedOrigins)
  let body: unknown
  try { body = await readBoundedJson(request, 1024) } catch { return jsonResponse(400, { error: 'invalid_request' }, origin, allowedOrigins) }

  const result = await deleteAccount({
    userId: context.userId,
    email: context.email,
    confirm: (body as { confirm?: unknown })?.confirm,
    deleteData: async (userId: string, email: string) => {
      const { data, error } = await db.rpc('delete_account_data', { p_user_id: userId, p_email: email })
      if (error) throw error
      return data
    },
    deleteAuthUser: async (userId: string) => {
      const { error } = await db.auth.admin.deleteUser(userId)
      if (error) throw error
    },
  })
  return jsonResponse(result.status, result.body, origin, allowedOrigins)
}

const authedRoute = withAuth(handle, { allowNoMembership: true })
Deno.serve((request: Request) => authedRoute(request, { db }))
