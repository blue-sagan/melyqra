// Shared request context: Clerk JWT verification, trusted membership resolution,
// and server-side permission enforcement.
//
// The trust boundary is explicit: a caller presents a Clerk session JWT. We
// verify its signature against Clerk's JWKS, then resolve the trusted
// membership row in `merchant_memberships` (keyed by the Clerk `sub`). The
// merchant_id and role come from that database row, never from the token body
// or from any client-supplied field. Every privileged action re-checks the
// role's permissions.

import { can, assertPermission, isMerchantRole } from './merchant-permissions.mjs'

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const MAX_BODY_BYTES = 16384

function base64UrlDecode(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError('Invalid base64url')
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
  return new TextDecoder('utf-8', { fatal: true }).decode(
    Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)),
  )
}

function decodeJwt(token) {
  const segments = token.split('.')
  if (segments.length !== 3) throw new TypeError('Malformed JWT')
  const header = JSON.parse(base64UrlDecode(segments[0]))
  const payload = JSON.parse(base64UrlDecode(segments[1]))
  const signature = Uint8Array.from(atob(segments[2].replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (segments[2].length % 4)) % 4)), (c) => c.charCodeAt(0))
  return { header, payload, signature, signingInput: new TextEncoder().encode(`${segments[0]}.${segments[1]}`) }
}

let jwksCache = null
let jwksCachedAt = 0

async function fetchJwks(domain, fetchImpl) {
  const now = Date.now()
  if (jwksCache && now - jwksCachedAt < 300_000) return jwksCache
  const response = await fetchImpl(`https://${domain}/.well-known/jwks.json`)
  if (!response.ok) throw new TypeError('JWKS request failed')
  const data = await response.json()
  jwksCache = data.keys ?? []
  jwksCachedAt = now
  return jwksCache
}

async function importRsaPublicKey(jwk) {
  const keyData = {
    kty: jwk.kty,
    n: jwk.n,
    e: jwk.e,
    alg: jwk.alg ?? 'RS256',
    ext: true,
  }
  return crypto.subtle.importKey('jwk', keyData, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
}

export async function verifyClerkToken(token, { domain, fetchImpl = fetch } = {}) {
  if (!domain) throw new TypeError('Clerk domain is not configured')
  const { header, payload, signature, signingInput } = decodeJwt(token)
  if (header.alg !== 'RS256') throw new TypeError('Unsupported JWT algorithm')
  const keys = await fetchJwks(domain, fetchImpl)
  const jwk = keys.find((key) => key.kid === header.kid)
  if (!jwk) throw new TypeError('No matching JWK')
  const publicKey = await importRsaPublicKey(jwk)
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, signature, signingInput)
  if (!valid) throw new TypeError('Invalid JWT signature')
  const nowSeconds = Math.floor(Date.now() / 1000)
  if (typeof payload.exp !== 'number' || payload.exp < nowSeconds) throw new TypeError('JWT expired')
  if (typeof payload.iat !== 'number' || payload.iat > nowSeconds + 300) throw new TypeError('JWT issued in the future')
  if (payload.iss && payload.iss !== `https://${domain}` && payload.iss !== `https://${domain}/`) {
    throw new TypeError('JWT issuer mismatch')
  }
  return payload
}

export class ContextError extends Error {
  constructor(status, code) {
    super(code)
    this.name = 'ContextError'
    this.status = status
    this.code = code
  }
}

// Resolve the trusted membership for a Clerk `sub`. Never trusts client input.
export async function resolveMembership(db, clerkUserId) {
  const { data, error } = await db
    .from('merchant_memberships')
    .select('merchant_id, role, email, status')
    .eq('clerk_user_id', clerkUserId)
    .eq('status', 'active')
    .maybeSingle()
  if (error) throw error
  return data
}

export async function resolveContext(request, { db, clerkDomain, requirePermission: required, allowNoMembership = false } = {}) {
  const authHeader = request.headers.get('authorization') ?? ''
  const match = /^Bearer (.+)$/.exec(authHeader)
  if (!match) throw new ContextError(401, 'unauthorized')
  const token = match[1]
  let claims
  try {
    claims = await verifyClerkToken(token, { domain: clerkDomain })
  } catch {
    throw new ContextError(401, 'invalid_token')
  }
  const clerkUserId = claims.sub
  if (!clerkUserId) throw new ContextError(401, 'invalid_token')
  const membership = await resolveMembership(db, clerkUserId)
  if (!membership || !isMerchantRole(membership.role)) {
    if (allowNoMembership) {
      return {
        clerkUserId,
        merchantId: null,
        role: null,
        email: claims.email ?? null,
        hasMembership: false,
        can: () => false,
      }
    }
    throw new ContextError(403, 'no_membership')
  }
  if (required) assertPermission(membership.role, required)
  return {
    clerkUserId,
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

// Wrap a handler with Clerk auth + optional permission gate + CORS preflight.
/**
 * @typedef {Object} ClerkAuthOptions
 * @property {string} [requirePermission] permission required before the handler runs
 * @property {boolean} [allowNoMembership] let requests through without a merchant membership (onboarding)
 * @property {string} [clerkDomain] Clerk domain override; defaults to the CLERK_DOMAIN env var
 */
/** @param {(request: Request, ctx: any) => any} handler @param {{ requirePermission?: string, allowNoMembership?: boolean, clerkDomain?: string }} [options] */
export function withClerkAuth(handler, { requirePermission: required, allowNoMembership = false, clerkDomain } = {}) {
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
      const context = await resolveContext(request, { db, clerkDomain: clerkDomain ?? Deno.env.get('CLERK_DOMAIN'), requirePermission: required, allowNoMembership })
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
