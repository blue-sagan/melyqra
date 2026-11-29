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
- `429 rate_limited` — per-key limit reached; wait `Retry-After` seconds.
- `503 payment_intents_unavailable` — intake is switched off; see the error table.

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
`webhook-delivery` worker with automatic retries and exponential backoff
(up to 8 attempts). Configure the URL and rotate the signing secret per
merchant (Owner/Admin: `webhooks:manage`); the secret is shown once.

Every delivery is a `POST` with these headers:

| Header | Value |
| --- | --- |
| `x-melyqra-timestamp` | Unix seconds when the delivery was signed |
| `x-melyqra-signature` | `v1=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>` |
| `x-melyqra-event` | `payment.succeeded`, `payment.failed`, `payment.cancelled`, `payment.expired`, `payment.reversed` |
| `x-melyqra-delivery` | Unique delivery id — use it to deduplicate retries |

Verify the signature over the **raw** body (never a re-serialised parse) and
reject timestamps more than 5 minutes from your clock:

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

export function verifyMelyqraWebhook(rawBody, headers, signingSecret, nowSeconds = Math.floor(Date.now() / 1000)) {
  const header = (name) => String((typeof headers?.get === 'function' ? headers.get(name) : headers?.[name]) ?? '')
  const timestamp = header('x-melyqra-timestamp')
  const match = /^v1=([0-9a-f]{64})$/.exec(header('x-melyqra-signature'))
  if (!match || !/^\d{1,12}$/.test(timestamp)) return false
  if (Math.abs(nowSeconds - Number(timestamp)) > 300) return false
  const expected = createHmac('sha256', signingSecret).update(`${timestamp}.${rawBody}`, 'utf8').digest()
  return timingSafeEqual(expected, Buffer.from(match[1], 'hex'))
}
```

`headers` may be a Fetch `Headers` object or Node's lower-cased
`request.headers`. The body is a JSON object:

```json
{
  "payment_id": "6f1c…",
  "status": "succeeded",
  "amount": 1,
  "currency": "KES",
  "account_reference": "INV1042",
  "merchant_reference": "order-1042",
  "mpesa_receipt": "TKR1ABC2DE",
  "result_code": 0
}
```

Respond with any `2xx` within 10 seconds to acknowledge. Store
`x-melyqra-delivery` and ignore duplicates — deliveries may be retried after
a partial failure. After a secret rotation, in-flight deliveries signed with
the previous secret can fail verification for up to a minute.

## Hosted checkout (iframe, pop-over or redirect)

Use hosted checkout when you'd rather not build your own payment form. Your
server creates a **checkout session** for the order. The shopper then sees a
Melyqra-hosted page, embedded in your page as an iframe, opened as a pop-over,
or shown as a full page. They enter their M-Pesa number and approve the STK
prompt with their PIN, and you get the result in the browser and through the
signed webhook.

```
Shopper clicks "Pay"  ─▶  your server ── POST /checkout-sessions (secret key) ──▶ Melyqra
                          your page   ◀── { id, url } ─────────────────────────────┘
your page: MelyqraCheckout.mount(id) ──▶ iframe https://melyqra.melyqratech.site/checkout/<id>
                                          shopper enters phone ─▶ STK push ─▶ PIN on phone
your page ◀── postMessage "paid" (UX only)        your server ◀── signed webhook payment.succeeded
```

### 1. Create a session (server side)

```
POST https://<project-ref>.supabase.co/functions/v1/checkout-sessions
Authorization: Bearer mly_test_…            (scope payments:write)
Content-Type: application/json
Idempotency-Key: order-1001                 (optional, 8–128 chars [A-Za-z0-9._:-])
```

```json
{
  "destination_id": "dst_…",
  "amount": 120,
  "account_reference": "ORDER1001",
  "merchant_reference": "order-1001",
  "description": "Order #1001",
  "embed_origin": "https://shop.example.com",
  "return_url": "https://shop.example.com/orders/1001",
  "expires_in_minutes": 30
}
```

| Field | Rules |
| --- | --- |
| `destination_id` | One of your active destinations (Settings → Destinations) |
| `amount` | Whole KES, 1–250000. Fixed for the session; the shopper can't change it |
| `account_reference` | 1–12 chars `[A-Za-z0-9._-]`, shown on the M-Pesa prompt |
| `merchant_reference` | Optional, 1–64 chars. Your order id; returned in webhooks |
| `description` | Optional, 1–120 chars, shown on the checkout |
| `embed_origin` | Required to embed (iframe or pop-over). It's the exact origin of the page that shows the checkout: `https://host[:port]`, no path. `http://localhost` is accepted for test keys |
| `return_url` | Optional, https. Used by full-page checkout; the shopper is sent there with `?checkout_session=<id>&status=paid` |
| `expires_in_minutes` | Optional, 5–1440 (default 30) |

The response is `201` (or `200` when the `Idempotency-Key` is replayed):

```json
{
  "id": "cs_test_Q2x…",
  "object": "checkout_session",
  "url": "https://melyqra.melyqratech.site/checkout/cs_test_Q2x…",
  "status": "open",
  "amount": 120,
  "currency": "KES",
  "embed_origin": "https://shop.example.com",
  "expires_at": "2026-11-29T10:30:00Z"
}
```

Pass only `id` (or `url`) to the browser. **Never send your API key to the browser.**

### 2. Show the checkout (browser)

```html
<script src="https://melyqra.melyqratech.site/embed.js"></script>
<div id="melyqra-checkout"></div>
<script>
  // sessionId comes from your server (step 1)
  MelyqraCheckout.mount(sessionId, '#melyqra-checkout', {   // or MelyqraCheckout.open(sessionId, {...}) for a pop-over
    onStatus: (status) => console.log('checkout', status),  // open | processing | paid | failed | expired
    onPaid:   ({ mpesa_receipt }) => { window.location.href = '/orders/1001?paid=1' },
    onFailed: ({ result_code }) => console.log('attempt failed', result_code),
  })
  // Full page instead: MelyqraCheckout.redirect(sessionId)  (or just link to `url`)
</script>
```

- The iframe resizes itself to fit the content.
- `open()` shows a modal with a close button. Esc or clicking outside also
  closes it, and `onClose({ paid })` fires.
- Messages are accepted only from the Melyqra origin, from that exact iframe,
  for that exact session id.
- **`onPaid` is a UX signal, not proof of payment.** Fulfil the order only
  after your server confirms it, through the signed `payment.succeeded`
  webhook (its `merchant_reference` is your order id) or `GET
  /checkout-sessions/<id>`.

### 3. Confirm on your server

```
GET https://<project-ref>.supabase.co/functions/v1/checkout-sessions/<id>
Authorization: Bearer mly_test_…            (payments:read or payments:write)
```

Returns the session together with its latest payment:
`"status": "paid"`, `"payment": { "id", "status": "succeeded", "mpesa_receipt", "result_code" }`.

### Session lifecycle

| Status | Meaning |
| --- | --- |
| `open` | Waiting for the shopper's phone number, or for a retry after a cancelled or failed prompt |
| `processing` | STK prompt sent; waiting for the PIN or a timeout |
| `paid` | Payment verified with Safaricom (final) |
| `failed` | All 3 attempts failed (final) |
| `expired` | Not paid before `expires_at` (final) |

Each session allows up to **3 STK attempts**, and starting payments is rate
limited per session. Every attempt is an ordinary payment: it appears under
Transactions, follows the same verification, and triggers the same webhooks.

### Security model

- Only `/checkout/*` can be framed. The browser policy allows any https site to
  frame it, but the page renders only when the framing page matches the
  session's `embed_origin`, and it posts messages to that origin alone. If
  `embed_origin` isn't set, the checkout works only as a full page. The
  dashboard and sign-in pages can't be framed at all.
- The session id is a 256-bit random capability. Anyone who has it can see the
  amount and description and can send a prompt to a phone number they type
  in. Only the M-Pesa PIN on that phone can authorise the payment. Treat
  session ids like order-specific links.
- The shopper's browser can only supply a phone number. The amount,
  destination and references come from the session your server created.

### Checkout error codes

| Status | `error` | Meaning |
| --- | --- | --- |
| 401 | `invalid_api_key` | Missing, malformed, revoked or unknown key |
| 403 | `insufficient_scope` / `origin_not_allowed` / `live_payments_disabled` | Key can't do this, request came from a browser, or live mode is off |
| 409 | `idempotency_key_conflict` | Same `Idempotency-Key`, different body |
| 422 | `invalid_checkout_session` | Body failed validation (`message` explains) |
| 422 | `destination_unavailable` | Unknown or inactive destination |
| 429 | `rate_limited` | Slow down |
| 503 | `checkout_unavailable` | Payment intake is switched off |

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
| 400 | `valid_idempotency_key_required` | Missing/invalid `Idempotency-Key` (8–128 chars `[A-Za-z0-9._:-]`) |
| 400 | `invalid_json` | Body is not valid UTF-8 JSON |
| 401 | `invalid_api_key` | Missing, malformed, unknown, or revoked bearer key |
| 403 | `insufficient_scope` | Key lacks `payments:write` |
| 403 | `live_payments_disabled` | A `mly_live_` key was used while live payments are off |
| 403 | `merchant_unavailable` | The key's merchant is suspended |
| 403 | `origin_not_allowed` | Browser call from an origin not in the allowlist |
| 405 | `method_not_allowed` | Only `POST` (and CORS `OPTIONS`) |
| 409 | `idempotency_key_conflict` | Key reused with a different body |
| 413 | `request_too_large` | Body over 8 KiB |
| 415 | `content_type_must_be_json` | `Content-Type` must be `application/json` |
| 422 | `invalid_payment_request` | Field validation failed |
| 429 | `rate_limited` | Per-key limit (`rate_limit_per_minute`, default 120) hit for this 60 s window; wait `Retry-After` seconds |
| 503 | `payment_intents_unavailable` | Payment intake is switched off (feature flags) — not retryable until enabled |
| 503 | `rate_limit_unavailable` / `payment_intent_unavailable` | Transient backend failure — safe to retry with the same idempotency key |

## Dashboard API (Supabase Auth)

The merchant dashboard consumes sibling Edge Functions (`payments`,
`merchant-members`, `api-keys`, `refunds`, `settlements`, `reports-export`,
`create-payment-intent`, `merchant-admin`, `webhooks`) authenticated by the signed-in user's Supabase Auth
access token (verified server-side with `auth.getUser`). Roles — Owner, Admin, Developer, Finance, Operations, Analyst — are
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

### Dashboard routes

All under `https://wmtnqtyigmlcahjckpup.supabase.co/functions/v1/`, with
`Authorization: Bearer <Supabase access token>`. Missing or invalid sessions get
`401 unauthorized` / `401 invalid_token`; a valid user without a membership (and
no pending invite for their confirmed email) gets `403 no_membership`; a role
without the route's permission gets `403 insufficient_permission`.

| Function | Route | Permission |
| --- | --- | --- |
| `payments` | `GET /` (`?status=&limit≤200`), `GET /<id>` (UUID or `pay_<24 hex>`, includes events) | `payments:read` |
| `create-payment-intent` | `POST /` + `Idempotency-Key` — dashboard “request payment”. `503 payment_intents_unavailable` unless `PAYMENT_INTENTS_ENABLED` **and** `DARAJA_STK_WORKER_ENABLED` are `true` | `payments:write` |
| `merchant-members` | `GET /`, `POST /invite` `{email, role}`, `PATCH /<membership id>/role`, `DELETE /<membership id>` | read: any member; writes: `team:manage`. `409 already_a_member`, `404 member_not_found` |
| `api-keys` | `GET /`, `GET /logs`, `POST /create`, `DELETE /<id>` | live keys: `api_keys:manage` (Owner/Admin); test keys: also `api_keys:manage_test` (Developer). Revoking follows the same rule as creating — a Developer gets `403 live_keys_require_owner_admin` on a live key |
| `refunds` | `GET /`, `POST /request`, `POST /<id>/approve`, `POST /<id>/execute` | `refunds:request` / `refunds:approve` (not the requester) / `refunds:execute`. `execute` returns `501 refund_execution_unavailable` unless sandbox simulated execution is enabled (`REFUNDS_SIMULATED_EXECUTION_ENABLED=true`, sandbox only) |
| `settlements` | `GET /`, `POST /reconcile` | `settlements:read` / `settlements:manage` |
| `reports-export` | `GET /export?from=YYYY-MM-DD&to=YYYY-MM-DD` → CSV; ≤31 days, ≤5000 rows, `x-melyqra-truncated: true\|false`; phones masked | `reports:export` |
| `merchant-admin` | `POST /merchant` (onboarding, no membership needed), `GET`/`POST /destinations`, `GET /audit` | `destinations:manage`, `audit:read` |
| `webhooks` | `GET /deliveries`, `GET`/`PUT /config`, `POST /rotate-secret` | `payments:read` / `webhooks:manage` |

Worker endpoints (`daraja-dispatch`, `daraja-requery`, `webhook-delivery`)
accept only `POST` with `x-melyqra-worker-secret` and no `Origin`;
`daraja-callback` accepts only Safaricom's `POST` and verifies every result
with an STK query before applying it. `health` is public.
