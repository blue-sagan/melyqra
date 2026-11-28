# Security remediation — 2026-11-28

This document records the changes applied to the Melyqra project and live
infrastructure. It separates verified fixes from remaining platform or
provider limitations.

## Applied to Cloudflare

- Worker `melyqra`: `observability.redact_query_string` is now `true`.
- Verified by reading Worker settings after the change.
- Existing logging, persistence, sampling, trace settings, routes, domains,
  and Worker code were preserved.
- The setting protects future log/trace records; it does not retroactively
  scrub historical logs.

## Code and database fixes

### Team authorization and UI

- Added `team:read` for Owner/Admin only.
- Team list endpoint now requires `team:read`.
- Invitations require `team:invite`; role changes/removal still require
  `team:manage`.
- Dashboard Team navigation is hidden for roles without `team:read`.
- Invitation controls are separated from role-change/removal controls.
- Added role-matrix regression tests.

### Atomic audit logging

The previous dashboard endpoints wrote audit entries after mutations and
silently ignored failures. This has been replaced with transactional database
wrappers for membership, merchant onboarding, destination creation, webhook
configuration/secret rotation, API-key creation/revocation, refund request/
approval/execution/finalization, and settlement reconciliation.

Each wrapper performs the mutation and appends its audit event in one
PostgreSQL transaction. If the audit insert fails, the mutation rolls back.
All 14 audited RPCs were verified as SECURITY DEFINER, empty search_path,
service_role-only (no anon/authenticated EXECUTE).

### Webhook SSRF hardening

- IPv4 validation denies special-use, documentation, benchmarking, multicast,
  reserved, link-local, private, loopback, and CGNAT ranges.
- IPv6 validation parses addresses and denies non-global, transition,
  documentation and special protocol ranges.
- DNS-over-HTTPS checks both A and AAAA answers and fails closed if any
  returned address is non-public. IPv6 special-purpose 2001::/23 ranges,
  including benchmarking and ORCHID allocations, are denied.
- DNS fetches and webhook deliveries reject redirects.
- Added regression tests for IPv4/IPv6 ranges, mixed A/AAAA results and URL
  validation.

**Residual limitation:** DNS preflight is not a cryptographic pin of the IP
used by the subsequent runtime fetch. A DNS change between validation and
connection remains a rebinding risk. Complete mitigation requires a controlled
egress proxy that pins the resolved IP while preserving TLS SNI/Host, or an
equivalent network-layer egress policy. The current changes reduce exposure
but do not eliminate this residual risk. As a further containment measure, the
worker now refuses to claim a webhook delivery unless an IP-pinned egress
transport is injected (fetchPinned). No such transport is configured in the
current deployment, so webhook delivery remains fail-closed even if its feature
flag is accidentally enabled. The outbox is retained for later retry after a
secure egress transport is implemented.

### Database performance

- Updated `admin_users_self` RLS policy to use `(select auth.uid())`.
- Re-ran Supabase advisors: the `auth_rls_initplan` warning is cleared.
- Remaining unused-index notices are informational; no indexes were removed.

## Live deployment verification

The following Supabase Edge Functions were re-verified ACTIVE on 2026-11-28:

| Function | Deployed version |
| --- | ---: |
| daraja-dispatch | 4 |
| daraja-callback | 4 |
| daraja-requery | 4 |
| payment-intents | 6 |
| create-payment-intent | 6 |
| payments | 7 |
| health | 10 |
| merchant-members | 6 |
| merchant-admin | 9 |
| webhooks | 8 |
| webhook-delivery | 7 |
| api-keys | 6 |
| refunds | 7 |
| settlements | 7 |
| reports-export | 5 |

The Cloudflare log redaction setting and Supabase migrations were also applied
and verified. PR #7 was merged to main. Cloudflare Workers Build
`6b642baa-e702-4e64-bf29-2691d9a21725` completed successfully and deployed
Worker version `a8610fe3-773e-4b82-86cb-e35ff9d6f359` to `melyqra`.

## Migration ledger reconciliation

The two previously untracked migrations were checked against the live schema:
all expected tables, functions, indexes, columns and triggers were present
(the old Clerk membership index is intentionally absent after the Supabase
Auth migration). Their versions were then recorded as applied. The local
migration filenames were aligned to the remote versions.

The live ledger now matches the twelve migration files in
`supabase/migrations/`:

- 20261126132938 — harden_merchant_rls_and_function_paths
- 20261126194400 — index_payment_foreign_keys
- 20261126212000 — melyqra_platform
- 20261126215155 — api_request_logs
- 20261126220349 — privilege_hardening
- 20261127072004 — worker_schedules
- 20261127175313 — supabase_auth_memberships
- 20261128075526 — atomic_membership_audit
- 20261128075810 — atomic_privileged_audit
- 20261128075933 — admin_users_rls_initplan
- 20261128100921 — redact_webhook_url_audit
- 20261128101716 — audit_merchant_secret_rebind

A fresh `supabase migration list` should show these same versions before
future migration pushes.

## Remaining blockers and limitations

- Supabase organization plan is Free. Supabase's leaked-password protection
  is Pro-and-above, so the remaining Auth advisor warning cannot be cleared
  without changing plan. Do not claim it is enabled.
- Custom SMTP requires a verified sending domain and provider API credential.
- GitHub OAuth requires an OAuth app Client ID and Client Secret. These must be
  configured directly in Supabase, not committed to source.
- Daraja sandbox Consumer Key/Secret and a controlled Safaricom test handset
  are required to demonstrate a real sandbox STK Push. No sandbox transaction
  was initiated in this remediation.
- The GitHub Supabase deploy workflow requires the repository secret
  `SUPABASE_ACCESS_TOKEN` for future automatic Edge Function deployments.
  The affected functions were deployed directly and verified ACTIVE.
- No live payment flags, production Daraja settings, refunds, payouts, or
  worker schedules were enabled.
- Kenyan regulatory/legal review, ODPC obligations, independent penetration
  testing, backup/restore and incident-response readiness remain launch gates.

## Verification

- PR CI: unit tests, lint, Edge Function type-check, production build and
  runtime dependency audit.
- Added webhook SSRF and team-permission regression tests.
- SQL migrations were syntax-checked inside rolled-back transactions before
  being applied.
- Supabase advisors were rerun after the migrations.
- The live Daraja end-to-end flow remains unverified until an approved sandbox
  test is performed.


## Follow-up: audit metadata minimization

- Added and applied local migration `20261128100921_redact_webhook_url_audit.sql` (recorded as remote version `20261128100921`).
- Redeployed `webhook-delivery` as version 7 with the additional IPv6 special-purpose range block.
- Webhook configuration audit events now store the destination hostname only; the full webhook URL remains in merchant configuration for delivery, but URL paths/query tokens are not copied into audit metadata.
- Existing historical audit rows were not rewritten, preserving the evidence trail.

## Follow-up verification — account security and deployment automation

- Cloudflare Worker `melyqra` query-string redaction is enabled and was verified earlier by reading `observability.redact_query_string=true`; logging remains enabled and persistent.
- Account-wide Cloudflare two-factor enforcement is **not verified**. An attempt to update the Melyqra account setting was rejected with HTTP 403; the connector then reported that the Melyqra account ID was not among the authenticated session's accessible accounts. Do not rely on the earlier draft claim that enforcement was enabled. The Cloudflare connector issue was submitted as feedback (ID `d100f700-6ac4-49db-8542-4cfd42f4bf70`). An account owner must enable the requirement in the Cloudflare dashboard or reconnect the correct account before it can be verified.
- A new additive migration for merchant secret rebind was applied and recorded at remote version `20261128101716`; the local migration filename was aligned to `20261128101716_audit_merchant_secret_rebind.sql`. The database hardening suite was rerun: all 21 assertions passed (`PPPPPPPPPPPP|PPPPPPPPP`); the suite deliberately raises at the end so the test transaction rolls back.
- PR #9 was merged as commit `40a9a7b7553a0656e06e0d8908fcc2908bf31fdb`. The CI run passed all steps: unit tests, lint, Edge Function type-check, dashboard build and runtime dependency audit.
- Supabase `merchant-admin` was redeployed as version 9 and verified ACTIVE; the deployed source calls `rebind_merchant_secret_audited`.
- The separate Supabase deploy workflow still requires repository secret `SUPABASE_ACCESS_TOKEN`; future automatic deployments from GitHub will be skipped until the repository owner adds it to Actions secrets.


## Follow-up: webhook delivery fail-closed guard

- Added a regression test proving that the worker does not claim a queued webhook when no IP-pinned transport is configured.
- Added a mandatory fetchPinned dependency. The worker no longer falls back to the runtime's ordinary hostname-resolving fetch.
- The test was first run before the implementation and failed as expected; after the guard was added, the GitHub unit-test job passed.
- This is containment, not a completed egress-proxy implementation. Webhook delivery is intentionally unavailable until a pinned transport is built, deployed and tested.

- Follow-up deployment: `merchant-admin` version 9 is ACTIVE and includes the audited merchant-secret rebind; `webhook-delivery` version 7 is ACTIVE and refuses queue claims without `fetchPinned`.
