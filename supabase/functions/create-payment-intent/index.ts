import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { validatePaymentRequest, sha256Bytes } from '../_shared/payment-core.mjs'
import { withClerkAuth, jsonResponse, readBoundedJson } from '../_shared/context.mjs'
import { paymentIntentsAvailable } from '../_shared/payment-intent-handler.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const IDENTITY_RE = /^[A-Za-z0-9._:-]{8,128}$/

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')
}

function validateBody(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Invalid body')
  const b = body as Record<string, unknown>
  if (typeof b.destination_id !== 'string' || !/^[A-Za-z0-9._:-]{1,100}$/.test(b.destination_id)) throw new RangeError('Invalid destination')
  if (typeof b.account_reference !== 'string' || !/^[A-Za-z0-9._-]{1,12}$/.test(b.account_reference)) throw new RangeError('Invalid account reference')
  if (b.merchant_reference != null && (typeof b.merchant_reference !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(b.merchant_reference))) throw new RangeError('Invalid merchant reference')
  const payment = validatePaymentRequest({ amount: b.amount, phone: b.phone, reference: b.account_reference, description: b.description })
  return { ...payment, destination_id: b.destination_id, merchant_reference: (b.merchant_reference as string | null) ?? null }
}

async function handle(request: Request, ctx: { context: { merchantId: string; clerkUserId: string; role: string; can: (permission: string) => boolean }; origin: string | null; allowedOrigins: string[] }) {
  const { context, origin, allowedOrigins } = ctx
  if (request.method !== 'POST') return jsonResponse(405, { error: 'method_not_allowed' }, origin, allowedOrigins)
  if (!paymentIntentsAvailable(Deno.env)) return jsonResponse(503, { error: 'payment_intents_unavailable' }, origin, allowedOrigins)
  const idempotencyKey = request.headers.get('idempotency-key')
  if (!idempotencyKey || !IDENTITY_RE.test(idempotencyKey)) {
    return jsonResponse(400, { error: 'valid_idempotency_key_required' }, origin, allowedOrigins)
  }

  let content: unknown
  try {
    content = await readBoundedJson(request)
  } catch (error) {
    if (error instanceof RangeError) return jsonResponse(413, { error: 'body_too_large' }, origin, allowedOrigins)
    return jsonResponse(400, { error: 'invalid_json' }, origin, allowedOrigins)
  }

  let payment: ReturnType<typeof validateBody>
  try {
    payment = validateBody(content)
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) return jsonResponse(422, { error: 'invalid_payment_request' }, origin, allowedOrigins)
    throw error
  }

  // The hash covers everything that defines the payment, so an idempotency
  // key can never be silently reused for a different intent.
  const requestHash = toHex(
    await sha256Bytes(JSON.stringify({
      amount: payment.amount,
      currency: payment.currency,
      phone: payment.phone,
      account_reference: payment.reference,
      merchant_reference: payment.merchant_reference,
      description: payment.description,
      destination_id: payment.destination_id,
    })),
  )

  const { data: rateOk, error: rateError } = await db.rpc('check_api_rate_limit', {
    p_merchant_id: context.merchantId,
    p_bucket: 'dashboard_create_payment_intent',
    p_limit: 60,
    p_window_seconds: 60,
  })
  if (rateError) return jsonResponse(503, { error: 'rate_limit_unavailable' }, origin, allowedOrigins)
  if (rateOk === false) return jsonResponse(429, { error: 'rate_limited' }, origin, allowedOrigins)

  const { data, error } = await db.rpc('create_payment_intent', {
    p_merchant_id: context.merchantId,
    p_destination_id: payment.destination_id,
    p_idempotency_key: idempotencyKey,
    p_request_hash: requestHash,
    p_amount: payment.amount,
    p_phone: payment.phone,
    p_account_reference: payment.reference,
    p_merchant_reference: payment.merchant_reference,
    p_description: payment.description,
  })
  if (error) {
    if (error.code === '23505') return jsonResponse(409, { error: 'idempotency_key_conflict' }, origin, allowedOrigins)
    if (error.code === '22023') return jsonResponse(422, { error: 'invalid_payment_request' }, origin, allowedOrigins)
    if (error.code === '42501' || error.code === 'P0001') return jsonResponse(409, { error: 'intent_unavailable' }, origin, allowedOrigins)
    return jsonResponse(503, { error: 'payment_intent_unavailable' }, origin, allowedOrigins)
  }
  const result = data as { payment_id: string; status: string; created_at: string; replayed: boolean }
  return jsonResponse(202, { id: result.payment_id, status: result.status, created_at: result.created_at, replayed: result.replayed }, origin, allowedOrigins)
}

const clerkRoute = withClerkAuth(handle, { requirePermission: 'payments:write' })
Deno.serve((request: Request) => clerkRoute(request, { db }))
