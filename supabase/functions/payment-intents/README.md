# Payment intent function (local draft)

This function authenticates high-entropy merchant API keys, validates requests, and calls the `create_payment_intent` Postgres RPC. The RPC creates a payment row and a `payment_provider_jobs` row in one transaction. Idempotent retries with identical input replay the original result; reusing a key with different input returns HTTP 409. The separate `daraja-dispatch` function and sandbox adapter can claim jobs and submit STK requests, but they remain local and await database and provider integration testing.

The function is **not deployed**. Its migration has not been applied. Both `PAYMENT_INTENTS_ENABLED` and `DARAJA_STK_WORKER_ENABLED` default to false, so requests fail closed. Do not enable either flag until the outbox worker, callback verification, staging migration, and integration tests exist.

## Request contract

`POST /functions/v1/payment-intents`

Headers:

- `Authorization: Bearer mly_test_<43-character-base64url-secret>`
- `Content-Type: application/json`
- `Idempotency-Key: <8–128 safe characters>`

JSON body:

```json
{
  "amount": 300,
  "phone": "0712345678",
  "destination_id": "merchant-destination-id",
  "account_reference": "INV-123",
  "merchant_reference": "order-123",
  "description": "Invoice 123"
}
```

The `merchant_id` is taken from the API key's server-side row. Any `merchant_id` supplied in JSON is ignored. Only integer KES amounts from 1 to 250,000 are accepted. The current response status is `created`, which means an intent row and queue entry were committed; it does not mean a payment prompt was sent or a payment succeeded.

## Server configuration

Supabase injects `SUPABASE_URL` and `SUPABASE_SECRET_KEYS`; the function reads the default server secret from the latter. Keep it in the Edge Function runtime only. Do not place it in `.env.local`, a `VITE_*` variable, source control, or merchant responses. Supabase's current [Edge Function secrets guide](https://supabase.com/docs/guides/functions/secrets) documents these injected keys.

`API_ALLOWED_ORIGINS` is a comma-separated exact-origin allowlist. Empty means browser origins are denied; server-to-server requests without an `Origin` header remain valid. The API-key generation helper creates 256-bit test/live keys and returns a prefix plus SHA-256 digest for storage. Raw keys should be displayed once and never persisted.

## Remaining before staging

- Finish callback/requery verification, API key creation/revocation with merchant-owner authorization, and rate limiting.
- Validate the SQL migration against a staging clone using synthetic data, including parallel idempotency requests and cross-tenant access attempts.
- Deploy with Supabase's function-level JWT verification disabled only because this handler validates its own scoped API key. Keep both feature flags disabled until the worker is deployed and verified.

Destination passkeys use AES-GCM envelopes bound to a destination ID and key ID. Retain old key IDs in the server-only `DARAJA_DESTINATION_KEYRING` while ciphertext is re-encrypted; remove an old key only after verifying no stored destination uses it.
