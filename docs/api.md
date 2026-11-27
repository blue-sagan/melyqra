# Melyqra Merchant API

The Merchant API lets your backend initiate M-Pesa STK Push payments and
receive signed webhooks. It is served by the `payment-intents` Supabase Edge
Function and is currently **sandbox-only** — live keys exist but are disabled
until provider credentials and the CBK/ODPC gates clear.

## Base URL

```
https://<project-ref>.supabase.co/functions/v1/payment-intents
```

## Authentication

Every request carries a merchant API key as a bearer token:

```
Authorization: Bearer mly_test_xxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

- Keys are created in the dashboard (**API keys → Create key**) by Owner/Admin
  (live) or Developer and above (test).
- Melyqra stores only the SHA-256 hash of each key; the full key is shown once
  at creation. Copy it immediately.
- Keys carry scopes. Creating a payment intent requires the `payments:write`
  scope; read endpoints require `payments:read`.
- Requests are rate limited per merchant (fixed window). Exceeding the limit
  returns `429` with a `retry-after` header in seconds.

## Create a payment intent

```
POST /payment-intents
Content-Type: application/json
Idempotency-Key: <your-unique-key, 8–128 chars>
```

```json
{
  "destination_id": "dest_abc123",
  "amount": 1500,
  "phone": "0712345678",
  "account_reference": "INV-42",
  "description": "Invoice 42",
  "merchant_reference": "order-991"
}
```

Field rules:

| Field | Required | Rules |
| --- | --- | --- |
| `destination_id` | yes | 1–100 chars `[A-Za-z0-9._:-]`, must be an active destination of your merchant |
| `amount` | yes | whole KES, `1–250000` |
| `phone` | yes | Kenyan mobile, any of `07…`, `+2547/1…`, `7/1…` — normalized to `2547XXXXXXXX` |
| `account_reference` | yes | 1–12 chars `[A-Za-z0-9._-]` (Daraja AccountReference limit) |
| `description` | no | 1–120 chars |
| `merchant_reference` | no | 1–64 chars `[A-Za-z0-9._-]`, echoed in webhooks |

Responses:

- `202` — accepted: `{ "id": "<payment id>", "status": "created", "created_at": "…", "replayed": false }`
  An STK Push job has been queued. `replayed: true` means the same
  idempotency key + identical body was already accepted and the original
  payment is returned unchanged.
- `409 idempotency_key_conflict` — the key was reused with a **different**
  body. Never retry with the same key and changed fields; generate a new key.
- `422 invalid_payment_request` — a field failed validation.
- `429 rate_limited` — wait for `retry-after` seconds.

### Idempotency

Always send an `Idempotency-Key` header (a UUID per business attempt works
well). Retries with the same key and the same canonical body return the
original payment without creating a duplicate charge.

### Payment statuses

`created → pending → succeeded | failed | cancelled | expired` (and
`succeeded → reversed` after a refund). A payment only reaches `succeeded`
after Melyqra re-verifies the outcome with Safaricom — a callback alone is
never trusted as the terminal state.

## Webhooks

Webhooks are signed with HMAC-SHA256 and delivered from the
`webhook-delivery` worker with automatic retries and exponential backoff.
Configure destinations per merchant (Owner/Admin: `webhooks:manage`).

Verify the signature before trusting a payload:

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

export function verifyMelyqraWebhook(rawBody, signatureHeader, signingSecret) {
  const expected = createHmac('sha256', signingSecret).update(rawBody, 'utf8').digest('hex')
  const provided = String(signatureHeader ?? '').replace(/^sha256=/, '')
  const a = Buffer.from(expected, 'hex')
  const b = Buffer.from(provided, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}
```

Payloads are JSON envelopes containing the payment `id`, `status`,
`amount`, `currency`, your `merchant_reference`, and a delivery id for
deduplication. Store the delivery id and ignore duplicates — deliveries may
be retried after a partial failure.

## Minimal integration example

Node (no SDK required):

```js
const BASE = 'https://<project-ref>.supabase.co/functions/v1'
const API_KEY = process.env.MELYQRA_API_KEY // mly_test_…

async function collectPayment({ amount, phone, reference, description }) {
  const response = await fetch(`${BASE}/payment-intents`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${API_KEY}`,
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      destination_id: process.env.MELYQRA_DESTINATION_ID,
      amount,            // whole KES
      phone,             // 07…, +2547…, 7…
      account_reference: reference.slice(0, 12),
      description: description?.slice(0, 120),
    }),
  })
  if (response.status === 429) {
    const retryAfter = Number(response.headers.get('retry-after') ?? '1')
    await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000))
    return collectPayment({ amount, phone, reference, description })
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(`Melyqra rejected the request: ${response.status} ${body.error ?? ''}`)
  }
  return response.json() // { id, status, created_at, replayed }
}
```

Then poll or listen for the webhook; treat `succeeded` only as final when it
arrives from Melyqra (it implies Safaricom verification already happened).

## Error codes

| Status | `error` | Meaning |
| --- | --- | --- |
| 401 | `unauthorized` / `invalid_api_key` | Missing or malformed bearer token |
| 403 | `insufficient_scope` | Key lacks `payments:write` |
| 409 | `idempotency_key_conflict` | Key reused with a different body |
| 422 | `invalid_payment_request` | Field validation failed |
| 429 | `rate_limited` | Fixed-window rate limit exceeded |
| 503 | `payment_intent_unavailable` | Transient backend failure — safe to retry with the same key |

## Dashboard API (Clerk-authenticated)

The merchant dashboard consumes sibling Edge Functions (`payments`,
`merchant-members`, `api-keys`, `refunds`, `settlements`, `reports-export`,
`create-payment-intent`, `merchant-admin`, `webhooks`) authenticated by the signed-in user's Clerk session
JWT. Roles — Owner, Admin, Developer, Finance, Operations, Analyst — are
enforced server-side on every call; the UI only mirrors the matrix. Notable
rules:

- Refund requester cannot approve their own refund (segregation of duties).
- Only Owner/Admin can create **live** API keys; Developer may create test keys.
- CSV exports are limited to a 31-day window and 5,000 rows per request.
- First sign-in with no membership returns `403 no_membership`; the dashboard
  then offers onboarding (`POST merchant-admin/merchant`), which creates the
  merchant with the caller as Owner and a freshly generated, envelope-encrypted
  webhook signing secret.
- Destinations (`merchant-admin/destinations`): `type` is `paybill` or
  `buygoods`, `shortcode` 4–12 digits, passkey 8–64 chars, no control characters (encrypted at rest,
  never returned). Duplicate `(type, shortcode)` returns `409 destination_exists`.
- Webhook URL changes (`PUT webhooks/config`) are validated for HTTPS and the
  host is resolved via DNS-over-HTTPS; private/loopback/link-local targets are
  rejected. `POST webhooks/rotate-secret` returns the new 64-hex secret exactly
  once — store it immediately.
- Every privileged mutation writes an append-only audit event
  (`merchant-admin/audit`, Owner/Admin). Merchant-API calls are recorded in
  `api_request_logs` (endpoint, status, latency — never request bodies or phone
  numbers), viewable via `GET api-keys/logs`.
