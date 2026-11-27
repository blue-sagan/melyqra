// Shared request context: Supabase Auth session verification, trusted
// membership resolution, and server-side permission enforcement.
//
// The trust boundary is explicit: a caller presents a Supabase Auth access
// token. We hand it to Supabase Auth (`auth.getUser`), which checks the
// signature, expiry AND that the session has not been signed out or revoked.
// We then resolve the trusted membership row in `merchant_memberships` (keyed
// by the auth user id). The merchant_id and role come from that database row,
// never from the token body or from any client-supplied field. Every
// privileged action re-checks the role's permissions.

import { can, assertPermission, isMerchantRole } from './merchant-permissions.mjs'

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const MAX_BODY_BYTES = 16384
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Verify a Supabase access token and return the confirmed, non-anonymous user.
 * @param {any} db service-role supabase-js client
 * @param {string} token
 * @returns {Promise<{ id: string, email: string }>}
 */
export async function verifySupabaseUser(db, token) {
  if (typeof token !== 'string' || token.length > 8192 || !JWT_SHAPE.test(token)) throw new TypeError('Malformed token')
  const { data, error } = await db.auth.getUser(token)
  const user = data?.user
  if (error || !user) throw new TypeError('Invalid session')
  if (!UUID.test(user.id ?? '')) throw new TypeError('Invalid user id')
  if (user.is_anonymous) throw new TypeError('Anonymous sessions are not allowed')
  if (!user.email || !user.email_confirmed_at) throw new TypeError('E-mail not confirmed')
  return { id: user.id, email: String(user.email).trim().toLowerCase() }
}

export class ContextError extends Error {
  constructor(status, code) {
    super(code)
    this.name = 'ContextError'
    this.status = status
    this.code = code
  }
}

// Resolve the trusted membership for an auth user id. Never trusts client input.
export async function resolveMembership(db, userId) {
  const { data, error } = await db
    .from('merchant_memberships')
    .select('id, merchant_id, role, email, status')
    .eq('user_id', userId)
    .eq('status', 'active')
    .maybeSingle()
  if (error) throw error
  return data
}

/**
 * @param {Request} request
 * @param {{ db: any, requirePermission?: string, allowNoMembership?: boolean, verifyUser?: (db: any, token: string) => Promise<{ id: string, email: string }> }} options
 */
export async function resolveContext(request, { db, requirePermission: required, allowNoMembership = false, verifyUser = verifySupabaseUser } = /** @type {any} */ ({})) {
  const authHeader = request.headers.get('authorization') ?? ''
  const match = /^Bearer (.+)$/.exec(authHeader)
  if (!match) throw new ContextError(401, 'unauthorized')
  let user
  try {
    user = await verifyUser(db, match[1])
  } catch {
    throw new ContextError(401, 'invalid_token')
  }
  const userId = user.id
  let membership = await resolveMembership(db, userId)
  if (!membership) {
    // First request after an invited person signs in with the invited,
    // confirmed address: bind the pending invitation to this user.
    const { data: accepted, error } = await db.rpc('accept_member_invite', { p_user_id: userId })
    if (error) throw error
    if (accepted) membership = await resolveMembership(db, userId)
  }
  if (!membership || !isMerchantRole(membership.role)) {
    if (allowNoMembership) {
      return {
        userId,
        memberId: null,
        merchantId: null,
        role: null,
        email: user.email,
        hasMembership: false,
        can: () => false,
      }
    }
    throw new ContextError(403, 'no_membership')
  }
  if (required) {
    try { assertPermission(membership.role, required) } catch { throw new ContextError(403, 'insufficient_permission') }
  }
  return {
    userId,
    memberId: membership.id,
    merchantId: membership.merchant_id,
    role: membership.role,
    email: membership.email,
    hasMembership: true,
    can: (permission) => can(membership.role, permission),
  }
}

export function corsHeaders(origin, allowedOrigins) {
  const headers = new Headers(JSON_HEADERS)
  if (origin && allowedOrigins.includes(origin)) {
    headers.set('access-control-allow-origin', origin)
    headers.set('vary', 'Origin')
  }
  return headers
}

export function jsonResponse(status, body, origin, allowedOrigins) {
  const headers = corsHeaders(origin, allowedOrigins ?? [])
  return new Response(JSON.stringify(body), { status, headers })
}

export async function readBoundedJson(request, maxBytes = MAX_BODY_BYTES) {
  const contentLength = request.headers.get('content-length')
  if (contentLength && !/^\d+$/.test(contentLength)) throw new SyntaxError('Invalid content length')
  if (contentLength && Number(contentLength) > maxBytes) throw new RangeError('Request body too large')
  const reader = request.body?.getReader()
  if (!reader) throw new TypeError('Request body is required')
  const chunks = []
  let bytes = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > maxBytes) {
      await reader.cancel()
      throw new RangeError('Request body too large')
    }
    chunks.push(value)
  }
  const bodyBytes = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) { bodyBytes.set(chunk, offset); offset += chunk.byteLength }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bodyBytes))
}

// Wrap a handler with Supabase Auth + optional permission gate + CORS preflight.
/** @param {(request: Request, ctx: any) => any} handler @param {{ requirePermission?: string, allowNoMembership?: boolean }} [options] */
export function withAuth(handler, { requirePermission: required, allowNoMembership = false } = {}) {
  return async function (request, ctx) {
    const allowedOrigins = (Deno.env.get('API_ALLOWED_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    const origin = request.headers.get('origin')
    if (request.method === 'OPTIONS') {
      if (!origin) return new Response(null, { status: 204 })
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': allowedOrigins.includes(origin) ? origin : '',
          'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
          'access-control-allow-headers': 'authorization, content-type, idempotency-key',
          'access-control-max-age': '600',
          vary: 'Origin',
        },
      })
    }
    const db = ctx?.db
    if (!db) return jsonResponse(500, { error: 'server_unavailable' }, origin, allowedOrigins)
    try {
      const context = await resolveContext(request, { db, requirePermission: required, allowNoMembership })
      return await handler(request, { ...ctx, context, origin, allowedOrigins })
    } catch (error) {
      if (error instanceof ContextError) return jsonResponse(error.status, { error: error.code }, origin, allowedOrigins)
      return jsonResponse(500, { error: 'request_failed' }, origin, allowedOrigins)
    }
  }
}

/**
 * Path segments AFTER the function name, independent of how the platform
 * prefixes the URL (`/<fn>/...` in production, `/functions/v1/<fn>/...` via
 * some proxies). `/merchant-members/abc/role` -> ['abc', 'role'].
 * @param {Request | string} request @param {string} functionName @returns {string[]}
 */
export function routeSegments(request, functionName) {
  const pathname = new URL(typeof request === 'string' ? request : request.url).pathname
  const segments = pathname.split('/').filter(Boolean).map((segment) => {
    try { return decodeURIComponent(segment) } catch { return segment }
  })
  const index = segments.indexOf(functionName)
  return index === -1 ? segments.slice(1) : segments.slice(index + 1)
}
