# Melyqra

Melyqra is an independent payment gateway workspace. This checkout is wired to the **existing Melyqra Supabase project** (`wmtnqtyigmlcahjckpup`, `eu-west-1`). It does not create or use the separate Ihotel project.

## Current milestone

The merchant dashboard is now a live workspace over Clerk-authenticated Edge Functions: sign-in gates, overview and transaction views with immutable event history, refunds workflow with segregation of duties, settlements and reconciliation, API-key management (hash-only storage, one-time display), and team management with the server-enforced role matrix. All dashboard data flows through Edge Functions that verify the Clerk JWT against JWKS and resolve the trusted `merchant_memberships` row server-side; the merchant id never comes from the browser, and privileged RPCs remain `service_role`-only in Postgres.

The M-Pesa engine's database layer is applied and validated end-to-end on the production ref (payment intent → STK push job → verified callback outcome → signed webhook enqueue → refund with approvals → settlement reconciliation, all inside a rolled-back transaction). Shared Edge Function modules cover payment intents (API-key auth), Daraja sandbox OAuth/STK Push, callback reception with provider re-verification and replay protection, a requery worker, and signed webhook delivery with SSRF guards.

All fifteen Edge Functions are deployed to the production ref from verifiable bundles (each exposes `/__build` with an AST hash that matches `scripts/bundle-functions.mjs` output), and the pg_cron/pg_net worker schedules are installed but switched off. Still pending: the Clerk application, Daraja sandbox credentials, and the first real sandbox STK push — all payment feature flags remain off and no real payments are initiated.

## Hosting status

The portal is deployed from GitHub `main` to Netlify at https://melyqra-merchant-portal.netlify.app. The Edge Functions are deployed; until `VITE_SUPABASE_URL` and `VITE_CLERK_PUBLISHABLE_KEY` are set in Netlify (and `CLERK_DOMAIN` in Supabase), it shows the "Merchant access is being prepared" screen. It cannot accept or process payments. See [`docs/deployment.md`](docs/deployment.md) for the full go-live runbook.

## Run locally

1. Copy `.env.example` to `.env.local`.
2. Set `VITE_CLERK_PUBLISHABLE_KEY` from the Melyqra Clerk application. The Supabase URL is already set to the existing project; use its publishable key from the project’s API settings.
3. Configure Clerk as a [Supabase third-party authentication provider](https://supabase.com/docs/guides/auth/third-party/clerk) and add an appropriately trusted `merchant_id` claim to Clerk session tokens. Do not derive authorization claims from user-editable metadata.
4. Run `npm install` and `npm run dev`.

The browser uses only the Supabase publishable key. Never put a Supabase service-role key, Clerk secret key, Daraja credential, passkey, encryption key, or webhook secret in a `VITE_*` variable.

## Existing database contract and integration gate

The project already has `merchants`, `payments`, `payment_events`, `settlements`, `collections`, `destinations`, `api_keys`, and `webhook_deliveries` tables, extended by `merchant_memberships`, `callback_receipts`, `refunds`, `api_rate_limits`, `payment_provider_jobs`, and `audit_logs`. `payments.amount` is a positive `bigint` and `payments.currency` is constrained to `KES`. The dashboard no longer reads tables directly with the RLS `merchant_id` JWT claim; it calls Edge Functions that resolve membership from `merchant_memberships` keyed by the Clerk `sub`, so the identity-mapping mismatch (`admin_users.id` UUID vs Clerk user id) is handled in one trusted place instead of per-query.

Before enabling Clerk-backed data access, resolve the identity mapping with a migration plan. The existing `admin_users.id` is a UUID foreign key to Supabase `auth.users`, while Clerk’s default subject is a Clerk user ID. Do not cast Clerk IDs to UUID or use service-role credentials in the browser to work around this mismatch. The `merchant_id` claim must come from trusted server-side membership/authorization data and must agree with the internal user mapping.

The Supabase project has no deployed Edge Functions yet (deploy steps: `docs/deployment.md`). Local payment-intent and Daraja-dispatch source is under development, but its migration and callback path are not verified; do not expose it until these are tested in staging.

## Edge Function surface (deployed to Supabase, payment flags off)

All functions validate their own credentials (`verify_jwt = false` in `supabase/config.toml`):

| Function | Auth | Purpose |
| --- | --- | --- |
| `payment-intents` | Merchant API key (`mly_<env>_…`) | Public payment-intent API with idempotency |
| `create-payment-intent` | Clerk JWT | Dashboard path to the same `create_payment_intent` RPC, with rate limiting |
| `payments` | Clerk JWT | Payment list + per-payment immutable event history |
| `merchant-members` | Clerk JWT | Team list/invite/role change/remove (`team:manage`) |
| `api-keys` | Clerk JWT | Key create/list/revoke; live keys need owner/admin |
| `refunds` | Clerk JWT | Request → approve → execute workflow with segregation of duties |
| `settlements` | Clerk JWT | Settlement list + reconciliation (`settlements:manage`) |
| `reports-export` | Clerk JWT | Bounded CSV exports (31-day window, 5,000 rows) |
| `merchant-admin` | Clerk JWT | Self-serve merchant onboarding, M-Pesa destinations (encrypted passkeys), audit trail |
| `webhooks` | Clerk JWT | Delivery monitor, SSRF-checked webhook URL, signing-secret rotation (shown once) |
| `daraja-callback` | Daraja origin + payload validation | STK callback reception, replay protection, provider re-verification |
| `daraja-requery` | Worker secret | Requery worker for stale pending payments |
| `webhook-delivery` | Worker secret | Signed webhook delivery worker |
| `daraja-dispatch` | Worker secret | STK push job outbox worker |
| `health` | none | Liveness probe |

Run `npm run check:edge` to type-check all fifteen entrypoints (JSR imports are remapped to a vendored shim for offline type-checking; see `supabase/functions/_vendor/`).

## Supabase audit snapshot

- Target project: Melyqra, Postgres 17, healthy, `eu-west-1`.
- Existing public tables had RLS enabled; the merchant-facing policies currently provide scoped reads.
- Applied migration `20261126132938_harden_merchant_rls_and_function_paths`: all nine client-facing read policies now target `authenticated`, and `public.current_merchant_id()` execution is unavailable to `anon`/`PUBLIC`. `current_merchant_id`, `payment_events_immutable`, and `set_updated_at` now use an empty `search_path`.
- Supabase Security Advisor now reports only three informational notices for RLS-enabled backend tables without client policies (`audit_logs`, `auth_nonces`, `schema_migrations`). These remain deny-by-default.
- Supabase Performance Advisor reported four unindexed foreign keys; `20261126194400_index_payment_foreign_keys.sql` adds them and is applied.
- The existing schema predates the migration history available to this checkout; the new hardening migration is tracked locally at `supabase/migrations/20261126132938_harden_merchant_rls_and_function_paths.sql`.
- All later migrations (platform, API request logs, privilege hardening, worker schedules) are applied; see `docs/deployment.md` for the current status table.

## Feature state

- **Implemented:** Clerk-authenticated dashboard over Edge Functions (transactions + event history, team, API keys, refunds, settlements); server-enforced role matrix shared between UI and backend; migration `20261126212000_melyqra_platform.sql` applied and validated on the production ref (memberships, payment hardening, callback receipts, refunds, API-key lifecycle, provider-job outbox, ~30 service-role RPCs); end-to-end DB flow validated in a rolled-back transaction (payment → verified outcome → signed webhook enqueue → refund → settlement).
- **Deployed, gated off:** the fifteen Edge Functions above, including the Daraja sandbox adapter, callback verification, requery and webhook-delivery workers, plus per-key API rate limiting. Runtime flags and worker schedules remain disabled; no real payments are initiated.
- **Planned / awaiting provider credentials:** real sandbox STK Push end-to-end (driver ready: `node scripts/e2e-sandbox.mjs pay`, runbook in `docs/deployment.md` §6), live Daraja traffic, and monitoring/alerting.
- **Launch gates (non-software):** CBK authorization or a legal operating arrangement with an authorized payment provider, and ODPC registration/data-protection compliance, before processing public transactions.

## Local payment-core checks

Run `npm test` to exercise Kenyan phone normalization, safe KES request validation, payment state transition rules, API key generation/digest comparison, and payment-intent request authentication. These checks use mocked database dependencies; they do not contact Daraja or write to Supabase. `npm run check:edge` type-checks every Edge Function (fetches Deno via npx). `scripts/e2e-sandbox.mjs` verifies deployed builds (`builds <manifest>`), drives a sandbox payment (`pay`) and receives signed webhooks (`listen`).

See [security and launch gates](docs/security-and-launch.md) for verified status, the target authorization matrix, and regulatory/production blockers.

## References

- [Supabase and Clerk third-party auth guide](https://supabase.com/docs/guides/auth/third-party/clerk)
- [Supabase Row Level Security guide](https://supabase.com/docs/guides/database/postgres/row-level-security)
