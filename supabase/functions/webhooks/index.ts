import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { withClerkAuth, jsonResponse, readBoundedJson, routeSegments } from '../_shared/context.mjs'
import { encryptWebhookSecret, validateWebhookUrl, assertPublicHost, resolveHostDoh } from '../_shared/webhook-delivery.mjs'
import { parseKeyring } from '../_shared/keyring.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const webhookKeyring = parseKeyring(Deno.env.get('WEBHOOK_SIGNING_KEYRING'))

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function auditLog(merchantId: string, actor: string, action: string, detail: Record<string, unknown> = {}) {
  try {
    await db.rpc('append_audit_log', { p_merchant_id: merchantId, p_actor: actor, p_action: action, p_detail: detail })
  } catch {
    // Audit is best-effort on the request path.
  }
}

async function handle(request: Request, ctx: { context: { clerkUserId: string; merchantId: string; can: (permission: string) => boolean }; origin: string | null; allowedOrigins: string[] }) {
  const { context, origin, allowedOrigins } = ctx
  const parts = routeSegments(request, 'webhooks')

  // ---- Delivery monitor (any role that can read payments) ----
  if (request.method === 'GET' && parts.length === 1 && parts[0] === 'deliveries') {
    if (!context.can('payments:read')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const { data, error } = await db
      .from('webhook_deliveries')
      .select('id, payment_id, event_id, event_type, url, status, attempts, max_attempts, next_attempt_at, last_status_code, last_error, created_at, updated_at')
      .eq('merchant_id', context.merchantId)
      .order('created_at', { ascending: false })
      .limit(100)
    if (error) return jsonResponse(503, { error: 'deliveries_unavailable' }, origin, allowedOrigins)
    const deliveries = data ?? []
    return jsonResponse(200, {
      deliveries,
      summary: {
        pending: deliveries.filter((row) => row.status === 'pending').length,
        delivered: deliveries.filter((row) => row.status === 'delivered').length,
        failed: deliveries.filter((row) => row.status === 'failed').length,
      },
    }, origin, allowedOrigins)
  }

  // ---- Current webhook configuration ----
  if (request.method === 'GET' && parts.length === 1 && parts[0] === 'config') {
    if (!context.can('webhooks:manage')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    const { data, error } = await db
      .from('merchants')
      .select('webhook_url, updated_at')
      .eq('id', context.merchantId)
      .maybeSingle()
    if (error || !data) return jsonResponse(503, { error: 'config_unavailable' }, origin, allowedOrigins)
    return jsonResponse(200, { webhook_url: data.webhook_url, updated_at: data.updated_at }, origin, allowedOrigins)
  }

  // ---- Set webhook URL with SSRF checks ----
  if (request.method === 'PUT' && parts.length === 1 && parts[0] === 'config') {
    if (!context.can('webhooks:manage')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    let body: Record<string, unknown>
    try {
      body = await readBoundedJson(request) as Record<string, unknown>
    } catch (error) {
      if (error instanceof RangeError) return jsonResponse(413, { error: 'body_too_large' }, origin, allowedOrigins)
      return jsonResponse(400, { error: 'invalid_json' }, origin, allowedOrigins)
    }
    if (typeof body.webhook_url !== 'string' || body.webhook_url.length === 0) return jsonResponse(422, { error: 'invalid_webhook_url' }, origin, allowedOrigins)
    try {
      validateWebhookUrl(body.webhook_url)
      await assertPublicHost(new URL(body.webhook_url).hostname, resolveHostDoh)
    } catch (error) {
      return jsonResponse(422, { error: error instanceof Error && error.name === 'TypeError' ? 'invalid_webhook_url' : 'webhook_url_not_public' }, origin, allowedOrigins)
    }
    const { error } = await db.from('merchants').update({ webhook_url: body.webhook_url }).eq('id', context.merchantId)
    if (error) return jsonResponse(503, { error: 'config_update_failed' }, origin, allowedOrigins)
    await auditLog(context.merchantId, context.clerkUserId, 'webhook.configured', { url: body.webhook_url })
    return jsonResponse(200, { ok: true }, origin, allowedOrigins)
  }

  // ---- Rotate the webhook signing secret (plaintext shown once) ----
  if (request.method === 'POST' && parts.length === 1 && parts[0] === 'rotate-secret') {
    if (!context.can('webhooks:manage')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)
    if (!webhookKeyring?.activeKeyId) return jsonResponse(503, { error: 'keyring_unavailable' }, origin, allowedOrigins)
    const signingSecret = toHex(crypto.getRandomValues(new Uint8Array(32)))
    const envelope = await encryptWebhookSecret(signingSecret, context.merchantId, webhookKeyring)
    const { error } = await db.from('merchants').update({ signing_secret_encrypted: envelope }).eq('id', context.merchantId)
    if (error) return jsonResponse(503, { error: 'rotation_failed' }, origin, allowedOrigins)
    await auditLog(context.merchantId, context.clerkUserId, 'webhook.secret_rotated', {})
    return jsonResponse(200, { secret: signingSecret, note: 'Copy it now; it is stored encrypted and never shown again. Existing in-flight deliveries signed with the previous secret will fail verification for up to a minute.' }, origin, allowedOrigins)
  }

  return jsonResponse(405, { error: 'method_not_allowed' }, origin, allowedOrigins)
}

const clerkRoute = withClerkAuth(handle, { requirePermission: 'payments:read' })
Deno.serve((request: Request) => clerkRoute(request, { db }))
