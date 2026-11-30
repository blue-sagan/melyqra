import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { withAuth, jsonResponse, readBoundedJson, routeSegments } from '../_shared/context.mjs'
import { encryptWebhookSecret, validateWebhookUrl, assertPublicHost, resolveHostDoh } from '../_shared/webhook-delivery.mjs'
import { encryptDestinationPasskey } from '../_shared/daraja-adapter.mjs'
import { parseKeyring } from '../_shared/keyring.mjs'
import { runDarajaCheck } from '../_shared/daraja-check.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const webhookKeyring = parseKeyring(Deno.env.get('WEBHOOK_SIGNING_KEYRING'))
const destinationKeyring = parseKeyring(Deno.env.get('DARAJA_DESTINATION_KEYRING'))

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function checkWebhookUrl(url: string): Promise<void> {
  validateWebhookUrl(url)
  const hostname = new URL(url).hostname
  await assertPublicHost(hostname, resolveHostDoh)
}

async function handle(request: Request, ctx: { context: { userId: string; email: string | null; merchantId: string | null; hasMembership: boolean; can: (permission: string) => boolean }; origin: string | null; allowedOrigins: string[] }) {
  const { context, origin, allowedOrigins } = ctx
  const parts = routeSegments(request, 'merchant-admin')

  // ---- Merchant onboarding (no membership required; this creates one) ----
  if (request.method === 'POST' && parts.length === 1 && parts[0] === 'merchant') {
    if (context.hasMembership) return jsonResponse(409, { error: 'already_has_merchant' }, origin, allowedOrigins)
    let body: Record<string, unknown>
    try {
      body = await readBoundedJson(request) as Record<string, unknown>
    } catch (error) {
      if (error instanceof RangeError) return jsonResponse(413, { error: 'body_too_large' }, origin, allowedOrigins)
      return jsonResponse(400, { error: 'invalid_json' }, origin, allowedOrigins)
    }
    if (typeof body.name !== 'string' || !/^[A-Za-z0-9 .&()_-]{2,80}$/.test(body.name.trim())) {
      return jsonResponse(422, { error: 'invalid_merchant_name' }, origin, allowedOrigins)
    }
    const webhookUrl = typeof body.webhook_url === 'string' && body.webhook_url.length > 0 ? body.webhook_url : null
    if (webhookUrl) {
      try {
        await checkWebhookUrl(webhookUrl)
      } catch (error) {
        return jsonResponse(422, { error: error instanceof Error && error.name === 'TypeError' ? 'invalid_webhook_url' : 'webhook_url_not_public' }, origin, allowedOrigins)
      }
    }
    if (!webhookKeyring?.activeKeyId) return jsonResponse(503, { error: 'keyring_unavailable' }, origin, allowedOrigins)

    const signingSecret = toHex(crypto.getRandomValues(new Uint8Array(32)))
    // The RPC validates the envelope shape only; the envelope is immediately
    // re-bound to the real merchant id once the RPC returns it.
    const temporaryEnvelope = await encryptWebhookSecret(signingSecret, `onboarding:${context.userId}`, webhookKeyring)
    const { data: created, error: createError } = await db.rpc('create_merchant_for_user_audited', {
      p_user_id: context.userId,
      p_name: body.name.trim(),
      p_signing_secret_encrypted: temporaryEnvelope,
      p_webhook_url: webhookUrl,
    })
    if (createError) {
      if (createError.code === '23505') return jsonResponse(409, { error: 'already_has_merchant' }, origin, allowedOrigins)
      if (createError.code === '22023') return jsonResponse(403, { error: 'email_not_confirmed' }, origin, allowedOrigins)
      return jsonResponse(503, { error: 'merchant_creation_failed' }, origin, allowedOrigins)
    }
    const merchantId = (created as { merchant_id: string }).merchant_id
    try {
      const boundEnvelope = await encryptWebhookSecret(signingSecret, merchantId, webhookKeyring)
      const { error: rebindError } = await db.rpc('rebind_merchant_secret_audited', { p_merchant_id: merchantId, p_signing_secret_encrypted: boundEnvelope, p_actor_user_id: context.userId })
      if (rebindError) throw rebindError
    } catch {
      await db.rpc('abort_merchant_onboarding', { p_merchant_id: merchantId, p_user_id: context.userId }).then(() => undefined, () => undefined)
      return jsonResponse(503, { error: 'merchant_creation_failed' }, origin, allowedOrigins)
    }
    return jsonResponse(201, { merchant_id: merchantId, role: 'owner' }, origin, allowedOrigins)
  }

  if (!context.hasMembership || !context.merchantId) return jsonResponse(403, { error: 'no_membership' }, origin, allowedOrigins)

  // ---- Destinations (read: any role; write: destinations:manage) ----
  if (request.method === 'GET' && parts.length === 1 && parts[0] === 'destinations') {
    if (!context.can('payments:read')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const { data, error } = await db
      .from('destinations')
      .select('id, type, shortcode, account_reference, status, c2b_registered_at, created_at')
      .eq('merchant_id', context.merchantId)
      .order('created_at', { ascending: false })
    if (error) return jsonResponse(503, { error: 'destinations_unavailable' }, origin, allowedOrigins)
    return jsonResponse(200, { destinations: data }, origin, allowedOrigins)
  }

  if (request.method === 'POST' && parts.length === 1 && parts[0] === 'destinations') {
    if (!context.can('destinations:manage')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    let body: Record<string, unknown>
    try {
      body = await readBoundedJson(request) as Record<string, unknown>
    } catch (error) {
      if (error instanceof RangeError) return jsonResponse(413, { error: 'body_too_large' }, origin, allowedOrigins)
      return jsonResponse(400, { error: 'invalid_json' }, origin, allowedOrigins)
    }
    if (typeof body.type !== 'string' || !['paybill', 'buygoods'].includes(body.type)) return jsonResponse(422, { error: 'invalid_type' }, origin, allowedOrigins)
    if (typeof body.shortcode !== 'string' || !/^\d{4,12}$/.test(body.shortcode)) return jsonResponse(422, { error: 'invalid_shortcode' }, origin, allowedOrigins)
    if (typeof body.passkey !== 'string' || body.passkey.length < 8 || body.passkey.length > 64 || /[\u0000-\u001f\u007f]/.test(body.passkey)) return jsonResponse(422, { error: 'invalid_passkey' }, origin, allowedOrigins)
    if (body.account_reference !== undefined && body.account_reference !== null && body.account_reference !== '' && (typeof body.account_reference !== 'string' || !/^[A-Za-z0-9._-]{1,12}$/.test(body.account_reference))) {
      return jsonResponse(422, { error: 'invalid_account_reference' }, origin, allowedOrigins)
    }
    const accountReference = typeof body.account_reference === 'string' && body.account_reference !== '' ? body.account_reference : null
    if (!destinationKeyring?.activeKeyId) return jsonResponse(503, { error: 'keyring_unavailable' }, origin, allowedOrigins)

    const destinationId = `dst_${toHex(crypto.getRandomValues(new Uint8Array(12)))}`
    const envelope = await encryptDestinationPasskey(body.passkey, destinationId, destinationKeyring)
    const { error } = await db.rpc('create_destination_audited', {
      p_merchant_id: context.merchantId,
      p_destination_id: destinationId,
      p_type: body.type,
      p_shortcode: body.shortcode,
      p_account_reference: accountReference,
      p_passkey_encrypted: envelope,
      p_actor_user_id: context.userId,
    })
    if (error?.code === '23505') return jsonResponse(409, { error: 'destination_exists' }, origin, allowedOrigins)
    if (error) return jsonResponse(503, { error: 'destination_creation_failed' }, origin, allowedOrigins)
    return jsonResponse(201, { id: destinationId }, origin, allowedOrigins)
  }

  // ---- Daraja connection test (destinations:manage). Moves no money. ----
  if (request.method === 'POST' && parts.length === 1 && parts[0] === 'daraja-check') {
    if (!context.can('destinations:manage')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const { data: rateOk, error: rateError } = await db.rpc('check_api_rate_limit', {
      p_merchant_id: context.merchantId,
      p_bucket: 'dashboard_daraja_check',
      p_limit: 10,
      p_window_seconds: 600,
    })
    if (rateError) return jsonResponse(503, { error: 'rate_limit_unavailable' }, origin, allowedOrigins)
    if (rateOk === false) return jsonResponse(429, { error: 'rate_limited' }, origin, allowedOrigins)
    const { data: destinations, error } = await db
      .from('destinations')
      .select('id, type, shortcode, status, passkey_encrypted')
      .eq('merchant_id', context.merchantId)
      .order('created_at', { ascending: false })
      .limit(20)
    if (error) return jsonResponse(503, { error: 'destinations_unavailable' }, origin, allowedOrigins)
    const report = await runDarajaCheck({ env: Deno.env.toObject(), keyring: destinationKeyring, destinations: destinations ?? [] })
    return jsonResponse(200, report, origin, allowedOrigins)
  }

  // ---- Audit trail (audit:read) ----
  if (request.method === 'GET' && parts.length === 1 && parts[0] === 'audit') {
    if (!context.can('audit:read')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const { data, error } = await db
      .from('audit_logs')
      .select('id, actor, action, target, detail, created_at')
      .eq('merchant_id', context.merchantId)
      .order('created_at', { ascending: false })
      .limit(100)
    if (error) return jsonResponse(503, { error: 'audit_unavailable' }, origin, allowedOrigins)
    return jsonResponse(200, { events: data }, origin, allowedOrigins)
  }

  return jsonResponse(405, { error: 'method_not_allowed' }, origin, allowedOrigins)
}

// Onboarding must reach this function before a membership exists.
const authedRoute = withAuth(handle, { allowNoMembership: true })
Deno.serve((request: Request) => authedRoute(request, { db }))
