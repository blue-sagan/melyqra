# Daraja dispatch function (local draft)

This worker claims at most one queued job per call with `FOR UPDATE SKIP LOCKED`, loads payment and destination records under the same merchant ID, and submits an STK Push through the sandbox-first Daraja adapter. Safe OAuth transport errors use capped backoff. An ambiguous STK timeout or lost response is moved to `unknown` and must be reconciled manually; it is never blindly retried. Stale worker leases are also marked unknown after five minutes.

This function is not deployed. The callback verification/requery endpoint and scheduler are not implemented, and the migration has not been applied. A completed dispatch records `pending`, never `succeeded`. The worker must remain disabled until callbacks, status requery, staging integration, and operational monitoring have been verified.

## Authentication and environment

- Gateway JWT verification is disabled because the handler validates `x-melyqra-worker-secret` itself using SHA-256 digest comparison. Generate a random secret with at least 32 characters and keep it only in Supabase Function Secrets and the trusted scheduler.
- `DARAJA_STK_WORKER_ENABLED` must be exactly `true` before the function claims any work. It defaults to disabled.
- `DARAJA_ENVIRONMENT` is `sandbox` by default. Production requests are rejected unless `DARAJA_PRODUCTION_ENABLED=true`.
- `DARAJA_CONSUMER_KEY`, `DARAJA_CONSUMER_SECRET`, `DARAJA_CALLBACK_URL`, and `DARAJA_DESTINATION_KEYRING` are server-only. The keyring is JSON shaped as `{ "activeKeyId": "key-2026-01", "keys": { "key-2026-01": "<base64url-32-byte-key>" } }`.
- Keep old key IDs in the ring while rotating/re-encrypting existing destination passkeys. The ciphertext is AES-GCM and bound to the destination identifier.
- Do not enable production or accept real payments without the required regulatory authorization and explicit production approval.

The adapter currently uses Safaricom's OAuth and STK Push paths shown in the [official Safaricom M-Pesa Java SDK](https://github.com/safaricom/mpesa-java-sdk/blob/master/src/main/java/Mpesa.java). The SDK also shows the STK query path that must be implemented for callback verification. The callback is not yet implemented or verified.
