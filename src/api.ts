// Dashboard API client for the Clerk-authenticated Supabase Edge Functions.
// Every request carries the Clerk session JWT; the Edge Function verifies it
// against Clerk's JWKS and resolves the merchant membership server-side. The
// merchant_id never comes from the browser.

const functionsBase = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`

export class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string) {
    super(code)
    this.status = status
    this.code = code
  }
}

async function call<T>(getToken: () => Promise<string | null>, path: string, init: RequestInit = {}): Promise<T> {
  const token = await getToken()
  if (!token) throw new ApiError(401, 'not_signed_in')
  const response = await fetch(`${functionsBase}/${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
  })
  const text = await response.text()
  const body: unknown = text ? JSON.parse(text) : {}
  if (!response.ok) {
    const code = (body as { error?: string }).error ?? 'request_failed'
    throw new ApiError(response.status, code)
  }
  return body as T
}

function jsonBody(payload: unknown): RequestInit {
  return { method: 'POST', body: JSON.stringify(payload) }
}

// ---------------------------------------------------------------------------

export interface PaymentSummary {
  id: string
  merchant_reference: string | null
  amount: number
  currency: string
  status: string
  created_at: string
}

export interface PaymentsResponse {
  payments: (PaymentSummary & { phone: string; account_reference: string; description: string | null; provider: string; updated_at: string; settlement_id: string | null })[]
  viewer: { role: string }
}

export interface PaymentDetail {
  payment: {
    id: string
    merchant_reference: string | null
    amount: number
    currency: string
    phone: string
    account_reference: string
    description: string | null
    status: string
    provider: string
    verified_at: string | null
    verification_source: string | null
    settlement_id: string | null
    created_at: string
    updated_at: string
  }
  events: { id: string; event_type: string; from_status: string | null; to_status: string | null; actor: string; created_at: string }[]
}

export interface Member {
  id: string
  clerk_user_id: string
  email: string | null
  role: string
  status: string
  created_at: string
}

export interface ApiKeyRow {
  id: string
  name: string
  key_prefix: string
  scopes: string[]
  environment: 'live' | 'test'
  created_at: string
  last_used_at: string | null
  revoked_at: string | null
}

export interface CreatedApiKey { id: string; key: string; prefix: string; environment: string }

export interface RefundRow {
  id: string
  payment_id: string
  amount: number
  currency: string
  reason: string | null
  status: string
  requested_by: string | null
  approved_by: string | null
  executed_by: string | null
  created_at: string
}

export interface SettlementRow {
  id: string
  reference: string
  amount: number
  currency: string
  status: string
  provider: string
  payment_count: number
  processed_at: string
  notes: string | null
}

export interface IntentResult { id: string; status: string; created_at: string; replayed: boolean }

export const api = {
  payments: (getToken: () => Promise<string | null>) => call<PaymentsResponse>(getToken, 'payments'),
  payment: (getToken: () => Promise<string | null>, id: string) => call<PaymentDetail>(getToken, `payments/${id}`),
  createIntent: (getToken: () => Promise<string | null>, payload: { destination_id: string; amount: number; phone: string; account_reference: string; description?: string; merchant_reference?: string }, idempotencyKey: string) =>
    call<IntentResult>(getToken, 'create-payment-intent', {
      ...jsonBody(payload),
      headers: { 'idempotency-key': idempotencyKey },
    }),
  members: (getToken: () => Promise<string | null>) => call<{ members: Member[] }>(getToken, 'merchant-members'),
  inviteMember: (getToken: () => Promise<string | null>, payload: { clerk_user_id: string; email: string; role: string }) =>
    call<{ ok: boolean }>(getToken, 'merchant-members/invite', jsonBody(payload)),
  updateMemberRole: (getToken: () => Promise<string | null>, clerkUserId: string, role: string) =>
    call<{ ok: boolean }>(getToken, `merchant-members/${encodeURIComponent(clerkUserId)}/role`, jsonBody({ role })),
  removeMember: (getToken: () => Promise<string | null>, clerkUserId: string) =>
    call<{ ok: boolean }>(getToken, `merchant-members/${encodeURIComponent(clerkUserId)}`, { method: 'DELETE' }),
  apiKeys: (getToken: () => Promise<string | null>) => call<{ keys: ApiKeyRow[] }>(getToken, 'api-keys'),
  createApiKey: (getToken: () => Promise<string | null>, payload: { name: string; scopes: string[]; environment: 'live' | 'test' }) =>
    call<CreatedApiKey>(getToken, 'api-keys/create', jsonBody(payload)),
  revokeApiKey: (getToken: () => Promise<string | null>, keyId: string) =>
    call<{ ok: boolean }>(getToken, `api-keys/${encodeURIComponent(keyId)}`, { method: 'DELETE' }),
  refunds: (getToken: () => Promise<string | null>) => call<{ refunds: RefundRow[] }>(getToken, 'refunds'),
  requestRefund: (getToken: () => Promise<string | null>, payload: { payment_id: string; amount: number; reason: string }) =>
    call<{ refund_id: string; status: string }>(getToken, 'refunds/request', jsonBody(payload)),
  approveRefund: (getToken: () => Promise<string | null>, refundId: string) =>
    call<{ status: string }>(getToken, `refunds/${encodeURIComponent(refundId)}/approve`, { method: 'POST' }),
  executeRefund: (getToken: () => Promise<string | null>, refundId: string) =>
    call<{ status: string }>(getToken, `refunds/${encodeURIComponent(refundId)}/execute`, { method: 'POST' }),
  settlements: (getToken: () => Promise<string | null>) => call<{ settlements: SettlementRow[] }>(getToken, 'settlements'),
  reconcileSettlement: (getToken: () => Promise<string | null>, payload: { reference: string; amount: number; payment_ids: string[]; notes?: string }) =>
    call<{ settlement_id: string; matched_payments: number }>(getToken, 'settlements/reconcile', jsonBody(payload)),
}

export type TokenGetter = () => Promise<string | null>
