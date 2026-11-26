# Melyqra

Melyqra is an independent payment gateway workspace. This checkout is wired to the **existing Melyqra Supabase project** (`wmtnqtyigmlcahjckpup`, `eu-west-1`). It does not create or use the separate Ihotel project.

## Current milestone

The first implementation milestone provides a responsive merchant dashboard shell, Clerk sign-in entry points, a typed Supabase client that forwards the Clerk session token, and a read-only transactions overview sourced from the existing `public.payments` table. All requests rely on Supabase Row Level Security. Metric cards describe only the latest 100 visible records, rather than implying they are complete account totals. Empty and error states explain the access/configuration requirement; the interface does not invent balances or payment activity.

Provider processing, merchant management, transaction writes, refunds, settlements, webhook delivery, and administration are not implemented in this milestone. No real payments are initiated.

## Hosting status

A Netlify project exists, but it has no published deployment yet. Clerk has not been configured, so merchant sign-in is unavailable. No live URL is currently available and this project cannot accept or process payments.

## Run locally

1. Copy `.env.example` to `.env.local`.
2. Set `VITE_CLERK_PUBLISHABLE_KEY` from the Melyqra Clerk application. The Supabase URL is already set to the existing project; use its publishable key from the project’s API settings.
3. Configure Clerk as a [Supabase third-party authentication provider](https://supabase.com/docs/guides/auth/third-party/clerk) and add an appropriately trusted `merchant_id` claim to Clerk session tokens. Do not derive authorization claims from user-editable metadata.
4. Run `npm install` and `npm run dev`.

The browser uses only the Supabase publishable key. Never put a Supabase service-role key, Clerk secret key, Daraja credential, passkey, encryption key, or webhook secret in a `VITE_*` variable.

## Existing database contract and integration gate

The project already has `merchants`, `payments`, `payment_events`, `settlements`, `collections`, `destinations`, `api_keys`, and `webhook_deliveries` tables. The browser dashboard reads the payment table and leaves all tenant filtering to its RLS policy, which calls `public.current_merchant_id()` and reads the `merchant_id` JWT claim. `payments.amount` is a positive `bigint` and `payments.currency` is constrained to `KES`.

Before enabling Clerk-backed data access, resolve the identity mapping with a migration plan. The existing `admin_users.id` is a UUID foreign key to Supabase `auth.users`, while Clerk’s default subject is a Clerk user ID. Do not cast Clerk IDs to UUID or use service-role credentials in the browser to work around this mismatch. The `merchant_id` claim must come from trusted server-side membership/authorization data and must agree with the internal user mapping.

The current database has no deployed Supabase Edge Functions. Local payment-intent and Daraja-dispatch source is under development, but its migration and callback path are not verified; do not expose it until these are tested in staging.

## Supabase audit snapshot

- Target project: Melyqra, Postgres 17, healthy, `eu-west-1`.
- Existing public tables had RLS enabled; the merchant-facing policies currently provide scoped reads.
- Applied migration `20261126132938_harden_merchant_rls_and_function_paths`: all nine client-facing read policies now target `authenticated`, and `public.current_merchant_id()` execution is unavailable to `anon`/`PUBLIC`. `current_merchant_id`, `payment_events_immutable`, and `set_updated_at` now use an empty `search_path`.
- Supabase Security Advisor now reports only three informational notices for RLS-enabled backend tables without client policies (`audit_logs`, `auth_nonces`, `schema_migrations`). These remain deny-by-default.
- Supabase Performance Advisor reported four unindexed foreign keys. A follow-up index migration is tracked locally but not applied; validate it in staging first.
- The existing schema predates the migration history available to this checkout; the new hardening migration is tracked locally at `supabase/migrations/20261126132938_harden_merchant_rls_and_function_paths.sql`.
- No Edge Functions were deployed during this milestone.

## Feature state

- **Implemented:** typed Supabase connection layer, Clerk token forwarding, responsive overview and transaction list; payment input validation and payment state transition primitives with automated unit tests.
- **Local only / not deployed:** API-key-authenticated payment-intent and Daraja dispatch Edge Functions, sandbox adapter, and transactional outbox migration draft. They have not been integrated with verified callbacks or staged database migrations. Runtime flags remain disabled; no real payments are initiated.
- **Planned / awaiting Clerk configuration:** authenticated tenant data access and identity mapping.
- **Planned / awaiting approved provider credentials and backend:** Daraja STK Push, callback verification, payment API, API keys, webhooks, refunds, settlements, and all other privileged operations.

## Local payment-core checks

Run `npm test` to exercise Kenyan phone normalization, safe KES request validation, payment state transition rules, API key generation/digest comparison, and payment-intent request authentication. These checks use mocked database dependencies; they do not contact Daraja or write to Supabase. With Deno installed, `npm run check:edge` type-checks the Edge Function.

See [security and launch gates](docs/security-and-launch.md) for verified status, the target authorization matrix, and regulatory/production blockers.

## References

- [Supabase and Clerk third-party auth guide](https://supabase.com/docs/guides/auth/third-party/clerk)
- [Supabase Row Level Security guide](https://supabase.com/docs/guides/database/postgres/row-level-security)
