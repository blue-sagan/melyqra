# Melyqra Pay

> Accept M-Pesa payments with STK Push, verified payment status, signed webhooks, refunds and settlements: one secure dashboard for Kenyan businesses.

Melyqra is an independent payment gateway workspace. This checkout is wired to the **existing Melyqra Supabase project** (`wmtnqtyigmlcahjckpup`, `eu-west-1`). It does not create or use the separate Ihotel project.

## Current milestone

The portal has a public landing page, its own branded sign-in (email + password with email confirmation, GitHub OAuth, password reset) on **Supabase Auth**, and the merchant workspace: overview and transactions with immutable event history, refunds with segregation of duties, settlements and reconciliation, API-key management (hash-only storage, one-time display), webhooks, and team management with email invites and the server-enforced role matrix. All dashboard data flows through Edge Functions that verify the Supabase session with `auth.getUser` and resolve the trusted `merchant_memberships` row server-side; the merchant id never comes from the browser, and privileged RPCs remain `service_role`-only in Postgres.

The M-Pesa engine's database layer is applied and validated end-to-end on the production ref (payment intent → STK push job → verified callback outcome → signed webhook enqueue → refund with approvals → settlement reconciliation, all inside a rolled-back transaction). Shared Edge Function modules cover payment intents (API-key auth), Daraja sandbox OAuth/STK Push, callback reception with provider re-verification and replay protection, a requery worker, and signed webhook delivery with SSRF guards.

All fifteen Edge Functions are deployed to the production ref from verifiable bundles (each exposes `/__build` with an AST hash that matches `scripts/bundle-functions.mjs` output), and the pg_cron/pg_net worker schedules are installed but switched off. Still pending: Daraja sandbox credentials and the first real sandbox STK push. All payment feature flags remain off and no real payments are initiated.

## Launch checklist

Privacy policy (`/privacy`), terms (`/terms`), support (`/support`), account deletion, first-party analytics and error tracking, the 404 page and the remaining owner steps are tracked in [docs/launch-checklist.md](docs/launch-checklist.md).

## Hosting status

The portal deploys from GitHub `main` to Cloudflare Workers. Production domain: **https://melyqra.melyqratech.site** (custom domain on the `melyqra` Worker; https://melyqra.melyqrapay.workers.dev keeps working). It needs the `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` build variables; without them the landing page works but sign-in shows "Merchant access is being prepared". It cannot accept or process payments yet. See [`docs/deployment.md`](docs/deployment.md) for the full go-live runbook.

## Brand and PWA

- Logo assets live in `public/brand/` (full stacked logo and square mark, each with a `-light` variant for navy backgrounds); app icons in `public/icons/`, plus `favicon.ico`, `apple-touch-icon.png` and the 1200×630 social card `og-image.jpg`. In React use `BrandLockup` / `BrandLogo` from `src/lib/brand.tsx`, never a raw `<img>`.
- The portal is installable: `public/manifest.webmanifest` + `public/sw.js`. The service worker caches only fingerprinted static files and shows `offline.html` when offline. It never caches HTML, API calls, Supabase traffic or any non-GET request, so payment data and sessions never reach Cache Storage. `vite.config.ts` stamps `dist/sw.js` with a bundle hash on every build; `src/service-worker.test.mjs` pins the caching rules.
- Auth emails are branded templates in `supabase/templates/`, sent through Resend SMTP (see `docs/deployment.md` §2).

## Apps

Android and iOS (Capacitor, `apps/mobile`) and Windows (Tauri, `apps/desktop`) shells around the live dashboard. GitHub Actions (`.github/workflows/apps.yml`) builds them and publishes the installers to GitHub Releases; the landing page's "Get the app" section links to the latest release. Signing setup and the security model are in [`docs/apps.md`](docs/apps.md).

## Run locally

1. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_PUBLISHABLE_KEY` (Supabase → Project Settings → API Keys → Publishable key).
2. Make sure `http://localhost:5173/**` is in Supabase → Authentication → URL Configuration → Redirect URLs (it is for this project).
3. Run `npm install` and `npm run dev`, open http://localhost:5173, create an account, confirm the email and create a workspace.

The browser uses only the Supabase publishable key. Never put a Supabase secret/service-role key, Daraja credential, passkey, encryption key, or webhook secret in a `VITE_*` variable.

## Existing database contract and integration gate

The project already has `merchants`, `payments`, `payment_events`, `settlements`, `collections`, `destinations`, `api_keys`, and `webhook_deliveries` tables, extended by `merchant_memberships`, `callback_receipts`, `refunds`, `api_rate_limits`, `payment_provider_jobs`, and `audit_logs`. `payments.amount` is a positive `bigint` and `payments.currency` is constrained to `KES`. The dashboard no longer reads tables directly with the RLS `merchant_id` JWT claim; it calls Edge Functions that resolve membership from `merchant_memberships.user_id` (a foreign key to `auth.users`) in one trusted place instead of per-query.

## Edge Function surface (deployed to Supabase, payment flags off)

All functions validate their own credentials (`verify_jwt = false` in `supabase/config.toml`):

| Function | Auth | Purpose |
| --- | --- | --- |
| `payment-intents` | Merchant API key (`mly_<env>_…`) | Public payment-intent API with idempotency |
| `create-payment-intent` | Supabase Auth session | Dashboard path to the same `create_payment_intent` RPC, with rate limiting |
| `payments` | Supabase Auth session | Payment list + per-payment immutable event history |
| `merchant-members` | Supabase Auth session | Team list/invite/role change/remove (`team:manage`) |
| `api-keys` | Supabase Auth session | Key create/list/revoke; live keys need owner/admin |
| `refunds` | Supabase Auth session | Request → approve → execute workflow with segregation of duties |
| `settlements` | Supabase Auth session | Settlement list + reconciliation (`settlements:manage`) |
| `reports-export` | Supabase Auth session | Bounded CSV exports (31-day window, 5,000 rows) |
| `merchant-admin` | Supabase Auth session | Self-serve merchant onboarding, M-Pesa destinations (encrypted passkeys), audit trail |
| `webhooks` | Supabase Auth session | Delivery monitor, SSRF-checked webhook URL, signing-secret rotation (shown once) |
| `daraja-callback` | Daraja origin + payload validation | STK callback reception, replay protection, provider re-verification |
| `daraja-requery` | Worker secret | Requery worker for stale pending payments |
| `webhook-delivery` | Worker secret | Signed webhook delivery worker |
| `daraja-dispatch` | Worker secret | STK push job outbox worker |
| `account` | Supabase Auth session | Self-service account deletion (typed email confirmation; keeps legally required payment records) |
| `telemetry` | Own origins only + per-visitor rate limit | Cookie-free analytics and scrubbed browser error reports |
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

- **Implemented:** landing page and Supabase Auth sign-in; dashboard over Edge Functions (transactions + event history, team, API keys, refunds, settlements); server-enforced role matrix shared between UI and backend; migration `20261126212000_melyqra_platform.sql` applied and validated on the production ref (memberships, payment hardening, callback receipts, refunds, API-key lifecycle, provider-job outbox, ~30 service-role RPCs); end-to-end DB flow validated in a rolled-back transaction (payment → verified outcome → signed webhook enqueue → refund → settlement).
- **Deployed, gated off:** the fifteen Edge Functions above, including the Daraja sandbox adapter, callback verification, requery and webhook-delivery workers, plus per-key API rate limiting. Runtime flags and worker schedules remain disabled; no real payments are initiated.
- **Planned / awaiting provider credentials:** real sandbox STK Push end-to-end (driver ready: `node scripts/e2e-sandbox.mjs pay`, runbook in `docs/deployment.md` §6), live Daraja traffic, and monitoring/alerting.
- **Launch gates (non-software):** CBK authorization or a legal operating arrangement with an authorized payment provider, and ODPC registration/data-protection compliance, before processing public transactions.

## Local payment-core checks

Run `npm test` to exercise Kenyan phone normalization, safe KES request validation, payment state transition rules, API key generation/digest comparison, and payment-intent request authentication. These checks use mocked database dependencies; they do not contact Daraja or write to Supabase. `npm run check:edge` type-checks every Edge Function (fetches Deno via npx). `scripts/e2e-sandbox.mjs` verifies deployed builds (`builds <manifest>`), drives a sandbox payment (`pay`) and receives signed webhooks (`listen`).

See [security and launch gates](docs/security-and-launch.md) for verified status, the target authorization matrix, and regulatory/production blockers.

## References

- [Supabase Auth: password-based auth](https://supabase.com/docs/guides/auth/passwords)
- [Supabase Auth: GitHub login](https://supabase.com/docs/guides/auth/social-login/auth-github)
- [Supabase Row Level Security guide](https://supabase.com/docs/guides/database/postgres/row-level-security)
