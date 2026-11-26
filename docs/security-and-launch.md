# Security and launch gates

This is an engineering readiness record, not a legal opinion or a declaration that Melyqra is authorized to process payments.

## Current verified state

- Merchant portal: read-only overview and transaction table.
- Database: existing Melyqra Supabase project; RLS enabled on observed public tables. Nine merchant-facing read policies target `authenticated`; helper functions use an empty `search_path`.
- Security Advisor: no warning-level finding in the latest scan; three informational RLS/no-policy findings are for backend-only `audit_logs`, `auth_nonces`, and `schema_migrations`.
- Performance Advisor: four informational unindexed-foreign-key findings were observed. A local, unapplied migration adds the four covering indexes. Validate it in staging before using it in production.
- Payment core: validation, API-key, provider-dispatch, encryption, and timeout/idempotency paths have unit tests. They are not wired to a deployed API, database migration, or verified callbacks.
- Edge Functions: `payment-intents` and `daraja-dispatch` source, a sandbox Daraja adapter, and AES-GCM key-ID passkey encryption exist locally. The transactional RPC/outbox migration is unverified in a database; no function is deployed. No real M-Pesa calls, callbacks, webhook delivery, refunds, or settlements are operational.
- Identity: Clerk production credentials are unavailable. Do not accept a Clerk-provided `merchant_id` claim until the trusted membership mapping has been designed, configured, and verified. The current `admin_users.id` references Supabase `auth.users`, while Clerk subjects are not UUIDs.
- Hosting: Netlify site exists without a published deploy. The project is private on GitHub; local `main` is synchronized.

## Trust boundaries

1. **Browser:** public Supabase publishable key and Clerk session only. No service-role key, provider secret, encryption key, or signing secret.
2. **Merchant API:** server verifies a Clerk JWT or a hashed, scoped, revocable merchant API key. Merchant identity is resolved from trusted membership records, never request JSON or editable profile metadata. Every write validates bounds and includes an idempotency key.
3. **Payment engine:** only trusted server code can create/update payments. Provider state must be verified server-to-server; callback payloads alone are not proof of payment. Append an immutable event for each accepted transition.
4. **Provider callback:** public route with strict payload-size/rate limits and correlation to a known checkout request. Treat it as untrusted input, verify/requery with Daraja before recording a terminal status, and make processing replay-safe.
5. **Merchant webhooks:** durable outbox, signed canonical payload, bounded retries with backoff, strict redirect/IP protections against SSRF, and delivery logs that never contain secrets or full phone numbers.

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

This matrix is a target design, not an implemented permission system. Enforce it server-side and in database policies; the UI must not be the permission boundary.

## Required work before a sandbox payment test

- Configure Clerk's supported Supabase third-party integration and trusted server-side user-to-merchant mapping. Add tests for revoked/expired sessions, cross-tenant reads, and role escalation.
- Establish an isolated Supabase staging branch/environment and verify schema migration drift before applying any additional DDL. Do not copy production personal data into staging.
- Validate the local transactional idempotent payment-intent RPC/outbox migration and provider dispatcher in staging, with secrets supplied only to the backend.
- Implement Daraja sandbox OAuth, STK push, callback correlation, server-to-server status verification, timeouts, retries, replay protection, and redaction. Test duplicate, delayed, malformed, and out-of-order callbacks.
- Add merchant API key lifecycle, hash-only storage, scoped permissions, rate limiting, webhook outbox and SSRF defenses.
- Run security, dependency, RLS, abuse, integration, and accessibility checks; review logs and incident response.

## Required work before any production payment enablement

- Have Kenyan payments counsel determine Melyqra's exact regulatory position. The National Payment System Act requires authorization to conduct payment service provider business in Kenya, and the [National Payment System Regulations, 2014](https://www.centralbank.go.ke/images/docs/legislation/NPSRegulations2014.pdf) set out application and operating requirements. The product's actual funds flow, merchant-of-record role, settlement model, and agreements determine how these apply. Obtain the required CBK authorization or a documented legal basis to operate through an authorized provider before processing public transactions.
- Determine and complete ODPC controller/processor registration obligations, privacy notices, data-subject workflows, retention/deletion rules, breach response, processor agreements, and any required impact assessment. See the [Data Protection Act, 2019](https://odpc.go.ke/wp-content/uploads/2024/02/TheDataProtectionAct__No24of2019.pdf) and [ODPC registration guidance](https://www.odpc.go.ke/wp-content/uploads/2024/02/ODPC-Guidance-Note-on-Registration-of-Data-Controllers-and-Data-Processors.pdf).
- Obtain production Daraja credentials and complete provider approval. Keep sandbox/prod credentials and callback URLs separate.
- Complete independent penetration testing, operational monitoring/alerting, key rotation and backup/restore drills, reconciliation controls, support escalation, and production readiness review.
- Require an explicit production deployment/enablement approval after those artifacts are reviewable.

## Completion estimate

Engineering progress is currently approximately **14%** against the requested public payment platform. That estimate counts the responsive read-only dashboard, connection/configuration scaffolding, one live database hardening migration, tested payment primitives, and local-only intent/dispatch/adapter code plus an outbox migration draft. It does not count any un-deployed backend or planned feature as delivered. The product cannot currently sign merchants in, initiate payments, or be reached at a deployed URL.
