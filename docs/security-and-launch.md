# Security and launch gates

This is an engineering readiness record, not a legal opinion or a declaration that Melyqra is authorized to process payments.

## Current verified state

- Merchant portal: public landing page, branded Supabase Auth sign-in (email + password with confirmation, GitHub OAuth, password reset) and the full workspace over Edge Functions — transactions with immutable event history, team management, API keys, refunds (request → approve → execute), settlements/reconciliation, bounded CSV exports. Roles Owner/Admin/Developer/Finance/Operations/Analyst enforced server-side (shared matrix in `supabase/functions/_shared/merchant-permissions.mjs`); the UI only mirrors it.
- Database: the production schema contains merchant memberships, callback receipts, refunds, API-key lifecycle, provider-job outbox, and service_role-only RPCs. The twelve local migration filenames now match the twelve remote ledger entries. Two previously untracked migrations were checked against the live schema before their versions were recorded as applied. See `docs/remediation-2026-11.md`.
- End-to-end DB flow validated on the production ref inside a rolled-back transaction: payment intent → STK push job → verified callback outcome → signed webhook enqueue → refund with approvals → settlement reconciliation.
- Tenant-isolation and immutability suite `supabase/tests/db-isolation.test.sql` passes (9/9) on the production ref: cross-merchant destination/refund/key-revoke blocked, role escalation blocked, `payment_events` append-only (UPDATE + DELETE triggers), per-merchant idempotency scoping verified.
- Privilege hardening (`20261126220349_privilege_hardening.sql`, applied): Supabase's default grants had given `anon`/`authenticated` ALL privileges — including TRUNCATE, which bypasses RLS and row triggers — on every public table, and `service_role` UPDATE/DELETE on the evidence tables. Now `anon` has no table privileges, `authenticated` is SELECT-only (RLS-governed), and `payment_events`, `audit_logs`, `api_request_logs` are INSERT+SELECT only for `service_role`, with row-level append-only triggers on `audit_logs` (new) and `payment_events`. Default privileges were changed so new tables don't regain these grants. `supabase/tests/db-admin-hardening.test.sql` passes 21/21 (onboarding, destinations, audit, request logs, hardening, audited merchant secret rebind).
- Self-serve onboarding, destination management, webhook configuration/secret rotation, delivery monitor, audit trail, and API request logs are implemented (`merchant-admin`, `webhooks` functions). Membership, onboarding, destination, webhook, API-key, refund and settlement mutations now use transactional audit RPC wrappers (`atomic_membership_audit`, `atomic_privileged_audit`).
- Dashboard ↔ Edge Function contract bug fixed before first sign-in: five dashboard functions routed on a duplicated path segment (e.g. `/refunds/refunds/...`) while the client called `/refunds/...`, and CORS preflight omitted PUT/PATCH/DELETE — team, API-key, refund and settlement actions would all have 404'd or been blocked. Routing now goes through one helper (`routeSegments`) covered by `src/routes.test.mjs` using the exact client paths. CSV export now requires a ≤31-day range, masks phone numbers, and neutralises spreadsheet formula injection.
- Two silent DB bugs were found by the suite and fixed on the ref and on disk: `create_api_key` (undeclared variable; base64 line-wrap broke the `mly_<env>_<base64url>` format) and `check_api_rate_limit` (window math pushed window_start to 1970 so the cleanup deleted every row — rate limiting was a no-op; now verified `true,true,false,false` at limit 2).
- Edge Functions: fifteen entrypoints are ACTIVE in the live Supabase project. The remediation deployed updated versions of `merchant-members`, `merchant-admin`, `webhooks`, `webhook-delivery`, `api-keys`, `refunds`, and `settlements`. Runtime payment flags remain off; no live M-Pesa traffic is authorized. PR #7 is merged. Cloudflare Workers Build `6b642baa-e702-4e64-bf29-2691d9a21725` completed successfully and deployed Worker version `a8610fe3-773e-4b82-86cb-e35ff9d6f359`.
- Dependency scan: `npm audit --omit=dev` reports 0 vulnerabilities (2026-11-26).
- Identity: Supabase Auth (Clerk removed). Edge Functions verify each access token with `auth.getUser`, refuse unconfirmed/anonymous users, and resolve membership via `merchant_memberships.user_id` → `auth.users` (never a client-supplied `merchant_id`). Email invites bind only to a confirmed address. `supabase/tests/db-auth-memberships.test.sql` passes 22/22.
- PWA: `public/sw.js` caches only same-origin fingerprinted static files (`/assets/`, `/brand/`, `/icons/`) and an offline page. Navigations, Supabase/Edge Function traffic and non-GET requests bypass it, so no payment data, session or signed-in HTML is ever stored in Cache Storage. `/sw.js` is served `no-cache` and versioned per build. Rules are pinned by `src/service-worker.test.mjs`.
- Hosting: the portal auto-deploys from GitHub `main` to Cloudflare Workers at https://melyqra.melyqratech.site (fallback https://melyqra.melyqrapay.workers.dev; headers in `public/_headers`); the legacy Netlify site still builds from `main`. CI (`.github/workflows/ci.yml`) gates PRs on tests, Edge Function type-checks, build and dependency audit. Go-live steps: `docs/deployment.md`.

## Trust boundaries

1. **Browser:** public Supabase publishable key and the user's own Supabase session only. No service-role key, provider secret, encryption key, or signing secret.
2. **Merchant API:** server verifies a Supabase Auth session or a hashed, scoped, revocable merchant API key. Merchant identity is resolved from trusted membership records, never request JSON or editable profile metadata. Every write validates bounds and includes an idempotency key.
3. **Payment engine:** only trusted server code can create/update payments. Provider state must be verified server-to-server; callback payloads alone are not proof of payment. Append an immutable event for each accepted transition.
4. **Provider callback:** public route with strict payload-size/rate limits and correlation to a known checkout request. Treat it as untrusted input, verify/requery with Daraja before recording a terminal status, and make processing replay-safe.
5. **Merchant webhooks:** durable outbox, signed canonical payload, bounded retries with backoff, redirect rejection, IPv4 and IPv6 DNS checks, and no secret/full-phone logging. DNS preflight is not IP pinning. The worker now refuses to claim deliveries unless a pinned egress transport is configured; webhook delivery remains fail-closed until that proxy is implemented and tested.

## Minimum authorization matrix

| Capability | Owner | Admin | Developer | Finance | Operations | Analyst | Platform support |
|---|---:|---:|---:|---:|---:|---:|---:|
| Read merchant payments | yes | yes | scoped | yes | yes | yes | no by default |
| Create/revoke merchant API keys | yes | yes | scoped | no | no | no | no |
| Configure provider destination | yes | yes | no | no | no | no | no |
| Refund or reverse | yes, step-up | yes, step-up | no | approve | initiate, step-up | no | no |
| View settlements/reports | yes | yes | no | yes | yes | read-only | no by default |
| Manage team membership | yes | delegated | no | no | no | no | no |
| Platform-wide administration | no | no | no | no | no | no | explicit separate privileged role |

This matrix is now implemented server-side in `supabase/functions/_shared/merchant-permissions.mjs` and enforced on every dashboard Edge Function call; database RPCs additionally enforce service_role-only execution and parameterized tenant scoping (`supabase/tests/db-isolation.test.sql` proves the cross-tenant paths fail closed). The UI mirrors the same matrix for display purposes only.

## Required work before a sandbox payment test

- Done: Supabase Auth with trusted server-side user-to-merchant mapping; unit tests for invalid/unconfirmed sessions and SQL tests for cross-tenant reads and role escalation. Remaining: GitHub provider credentials, custom SMTP, and minimum password length 10 in the Supabase dashboard.
- Establish an isolated Supabase staging branch/environment and verify schema migration drift before applying any additional DDL. Do not copy production personal data into staging.
- Validate the local transactional idempotent payment-intent RPC/outbox migration and provider dispatcher in staging, with secrets supplied only to the backend.
- Implement Daraja sandbox OAuth, STK push, callback correlation, server-to-server status verification, timeouts, retries, replay protection, and redaction. Test duplicate, delayed, malformed, and out-of-order callbacks.
- Run the new webhook IPv4/IPv6 regression suite and complete an egress-proxy design review for DNS-rebinding resistance. API-key hashing/scoping/rate limits and webhook outbox already exist.
- Run security, dependency, RLS, abuse, integration, and accessibility checks; review logs and incident response.

## Required work before any production payment enablement

- Have Kenyan payments counsel determine Melyqra's exact regulatory position. The National Payment System Act requires authorization to conduct payment service provider business in Kenya, and the [National Payment System Regulations, 2014](https://www.centralbank.go.ke/images/docs/legislation/NPSRegulations2014.pdf) set out application and operating requirements. The product's actual funds flow, merchant-of-record role, settlement model, and agreements determine how these apply. Obtain the required CBK authorization or a documented legal basis to operate through an authorized provider before processing public transactions.
- Determine and complete ODPC controller/processor registration obligations, privacy notices, data-subject workflows, retention/deletion rules, breach response, processor agreements, and any required impact assessment. See the [Data Protection Act, 2019](https://odpc.go.ke/wp-content/uploads/2024/02/TheDataProtectionAct__No24of2019.pdf) and [ODPC registration guidance](https://www.odpc.go.ke/wp-content/uploads/2024/02/ODPC-Guidance-Note-on-Registration-of-Data-Controllers-and-Data-Processors.pdf).
- Obtain production Daraja credentials and complete provider approval. Keep sandbox/prod credentials and callback URLs separate.
- Complete independent penetration testing, operational monitoring/alerting, key rotation and backup/restore drills, reconciliation controls, support escalation, and production readiness review.
- Require an explicit production deployment/enablement approval after those artifacts are reviewable.

## Completion assessment

A single completion percentage would be misleading. Core merchant UI, authentication middleware, multi-tenant database model, API-key handling, payment-intent/Daraja code, callbacks, reconciliation, and worker infrastructure exist. The complete payment path has not been proven against Daraja sandbox, and external setup remains for SMTP, GitHub OAuth credentials, DNS-pinned webhook egress, and regulatory approval. Migration history is reconciled. Leaked-password protection is a Supabase Pro-and-above feature; if the project is on Free, it cannot be enabled without a plan change. The production payment flags must remain off until an approved sandbox test and launch review.
