// Dashboard API client for the Supabase Auth-protected Edge Functions.
// Every request carries the user's Supabase access token; the Edge Function
// verifies the session with Supabase Auth and resolves the merchant membership server-side. The
// merchant_id never comes from the browser.

import { supabaseUrl } from './lib/supabase'

const functionsBase = `${supabaseUrl}/functions/v1`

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
  user_id: string | null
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

export interface Destination {
  id: string
  type: 'paybill' | 'buygoods'
  shortcode: string
  account_reference: string | null
  status: string
  c2b_registered_at: string | null
  created_at: string
}

export interface AuditEvent {
  id: number
  actor: string
  action: string
  target: string | null
  detail: Record<string, unknown>
  created_at: string
}

export interface DeliveryRow {
  id: string
  payment_id: string | null
  event_id: string
  event_type: string
  url: string
  status: string
  attempts: number
  max_attempts: number
  next_attempt_at: string
  last_status_code: number | null
  last_error: string | null
  created_at: string
  updated_at: string
}

export interface ApiLogRow {
  id: string
  api_key_id: string | null
  endpoint: string
  method: string
  status_code: number
  latency_ms: number | null
  created_at: string
}

export interface IntentResult { id: string; status: string; created_at: string; replayed: boolean }

export interface AccountPreview {
  email: string
  /** none: no workspace · leave: only your access is removed · close: workspace closed, payment records kept · delete: workspace deleted · blocked: other members need a new owner first */
  outcome: 'none' | 'leave' | 'close' | 'delete' | 'blocked'
  workspace?: string
  role?: string
  other_members?: number
}

export interface DarajaCheckItem {
  id: 'config' | 'worker' | 'oauth' | 'destinations' | 'destination'
  ok: boolean
  code?: string
  codes?: string[]
  skipped?: boolean
  latency_ms?: number
  destination_id?: string
  type?: string
  shortcode?: string
}

export interface DarajaCheckReport {
  ok: boolean
  environment: string
  checked_at: string
  checks: DarajaCheckItem[]
}

export interface PaymentStatusSnapshot {
  id: string
  amount: number
  currency: string
  phone: string
  account_reference: string
  status: string
  checkout_request_id_present: boolean
  mpesa_receipt: string | null
  result_code: number | null
  result_desc: string | null
  verified_at: string | null
  created_at: string
  updated_at: string
  job: { status: string; attempts: number; last_error_code: string | null; next_attempt_at: string } | null
}

export const api = {
  payments: (getToken: () => Promise<string | null>) => call<PaymentsResponse>(getToken, 'payments'),
  payment: (getToken: () => Promise<string | null>, id: string) => call<PaymentDetail>(getToken, `payments/${id}`),
  createIntent: (getToken: () => Promise<string | null>, payload: { destination_id: string; amount: number; phone: string; account_reference: string; description?: string; merchant_reference?: string }, idempotencyKey: string) =>
    call<IntentResult>(getToken, 'create-payment-intent', {
      ...jsonBody(payload),
      headers: { 'idempotency-key': idempotencyKey },
    }),
  members: (getToken: () => Promise<string | null>) => call<{ members: Member[] }>(getToken, 'merchant-members'),
  inviteMember: (getToken: () => Promise<string | null>, payload: { email: string; role: string }) =>
    call<{ id: string; email: string; role: string; status: string }>(getToken, 'merchant-members/invite', jsonBody(payload)),
  updateMemberRole: (getToken: () => Promise<string | null>, memberId: string, role: string) =>
    call<{ ok: boolean }>(getToken, `merchant-members/${encodeURIComponent(memberId)}/role`, { method: 'PATCH', body: JSON.stringify({ role }) }),
  removeMember: (getToken: () => Promise<string | null>, memberId: string) =>
    call<{ ok: boolean }>(getToken, `merchant-members/${encodeURIComponent(memberId)}`, { method: 'DELETE' }),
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
  createMerchant: (getToken: () => Promise<string | null>, payload: { name: string; webhook_url?: string }) =>
    call<{ merchant_id: string; role: string }>(getToken, 'merchant-admin/merchant', jsonBody(payload)),
  destinations: (getToken: () => Promise<string | null>) => call<{ destinations: Destination[] }>(getToken, 'merchant-admin/destinations'),
  createDestination: (getToken: () => Promise<string | null>, payload: { type: 'paybill' | 'buygoods'; shortcode: string; passkey: string; account_reference?: string }) =>
    call<{ id: string }>(getToken, 'merchant-admin/destinations', jsonBody(payload)),
  darajaCheck: (getToken: () => Promise<string | null>) => call<DarajaCheckReport>(getToken, 'merchant-admin/daraja-check', jsonBody({})),
  paymentStatus: (getToken: () => Promise<string | null>, id: string) => call<PaymentStatusSnapshot>(getToken, `payments/${encodeURIComponent(id)}/status`),
  audit: (getToken: () => Promise<string | null>) => call<{ events: AuditEvent[] }>(getToken, 'merchant-admin/audit'),
  webhookConfig: (getToken: () => Promise<string | null>) => call<{ webhook_url: string | null; updated_at: string }>(getToken, 'webhooks/config'),
  setWebhookConfig: (getToken: () => Promise<string | null>, webhook_url: string) =>
    call<{ ok: boolean }>(getToken, 'webhooks/config', { method: 'PUT', body: JSON.stringify({ webhook_url }) }),
  rotateWebhookSecret: (getToken: () => Promise<string | null>) =>
    call<{ secret: string; note: string }>(getToken, 'webhooks/rotate-secret', { method: 'POST', body: JSON.stringify({}) }),
  deliveries: (getToken: () => Promise<string | null>) =>
    call<{ deliveries: DeliveryRow[]; summary: { pending: number; delivered: number; failed: number } }>(getToken, 'webhooks/deliveries'),
  apiLogs: (getToken: () => Promise<string | null>) => call<{ logs: ApiLogRow[] }>(getToken, 'api-keys/logs'),
  accountPreview: (getToken: () => Promise<string | null>) => call<AccountPreview>(getToken, 'account'),
  deleteAccount: (getToken: () => Promise<string | null>, confirm: string) =>
    call<{ deleted: boolean; workspace: string }>(getToken, 'account', { method: 'DELETE', body: JSON.stringify({ confirm }) }),
  exportPaymentsCsv: async (getToken: () => Promise<string | null>, from: string, to: string) => {
    const token = await getToken()
    if (!token) throw new ApiError(401, 'not_signed_in')
    const query = new URLSearchParams({ from, to })
    const response = await fetch(`${functionsBase}/reports-export/export?${query}`, { headers: { authorization: `Bearer ${token}` } })
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { error?: string }
      throw new ApiError(response.status, body.error ?? 'request_failed')
    }
    return { blob: await response.blob(), truncated: response.headers.get('x-melyqra-truncated') === 'true' }
  },
}

export type TokenGetter = () => Promise<string | null>
