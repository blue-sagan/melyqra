# Security remediation — 2026-11-28

This document records changes made in branch `security/remediation-2026-11`.
It deliberately separates code changes from production actions that require
external credentials, a Supabase plan feature, or migration-history repair.

## Applied directly to Cloudflare

- Worker `melyqra`: `observability.redact_query_string` changed from
  `false` to `true`.
- Verified with a fresh Worker settings read. Existing logging, persistence,
  sampling, traces, domains, and Worker code were preserved.
- This redacts request query strings in Cloudflare logs/traces going forward;
  it does not retroactively scrub previously retained logs. Review prior
  retained logs and access controls separately.

## Code changes in this branch

1. Team permissions:
   - Added `team:read` to Owner and Admin only.
   - Team list endpoint now requires `team:read`.
   - Invitation endpoint requires `team:invite`; role changes/removal still
     require `team:manage`.
   - Dashboard hides Team from roles without `team:read`, and separates
     invitation controls from member-management controls.
   - Added regression coverage for the role matrix.

2. Membership audit atomicity:
   - Added `invite_member_audited`, `update_member_role_audited`, and
     `remove_member_audited` SQL wrappers.
   - Each wrapper invokes the existing tenant-scoped RPC and writes its
     append-only audit record in the same database transaction. A failed audit
     insert rolls back the membership mutation.
   - The Edge Function now calls those wrappers and no longer performs a
     best-effort second audit write.
   - The migration must be applied before deploying the updated
     `merchant-members` Edge Function.

3. Webhook SSRF hardening:
   - IPv4 validation now denies special-use, documentation, benchmarking,
     multicast, reserved, link-local, private, loopback, and CGNAT ranges.
   - IPv6 validation parses addresses and permits only global unicast after
     excluding Teredo, ORCHID, documentation, 6to4, mapped/translation and
     non-global ranges.
   - DNS-over-HTTPS now checks both A and AAAA answers and fails closed if
     either address family returns a non-public address.
   - DNS fetches reject redirects; delivery already rejects redirects.
   - Added regression tests for reserved IPv4/IPv6 ranges, mixed A/AAAA answers,
     and URL validation.

## Known limits — not safe to claim fixed yet

- DNS A/AAAA preflight is not a cryptographic pin of the address used by the
  subsequent runtime `fetch`. A DNS change between validation and connection
  remains a residual rebinding risk. Complete mitigation requires a controlled
  egress proxy that pins the resolved IP while preserving TLS SNI/Host, or an
  equivalent network-layer egress policy. Do not describe this as fully
  eliminated until that architecture is deployed and tested.
- Supabase leaked-password protection is a Pro-and-above feature according to
  Supabase documentation. It cannot be enabled from SQL or application code
  if the project plan does not include it.
- Custom SMTP and GitHub OAuth cannot be completed without the operator's
  provider credentials and verified DNS. Do not paste secrets into GitHub
  source or this repository.
- No Daraja sandbox payment was initiated by this remediation. Consumer
  credentials and a controlled test handset are still required.
- No live payment flags, worker schedules, refunds, payouts, or production
  payment routes were enabled.

## Migration history drift — stop before migration push

Live Supabase migration ledger currently reports:

| Remote version | Remote name |
| --- | --- |
| 20261126132938 | harden_merchant_rls_and_function_paths |
| 20261126215155 | api_request_logs |
| 20261126220349 | privilege_hardening |
| 20261127072004 | worker_schedules |
| 20261127175313 | supabase_auth_memberships |

The repository has local migration files with different timestamps for several
of those names, plus `20261126194400_index_payment_foreign_keys.sql` and
`20261126212000_melyqra_platform.sql` without matching remote ledger entries.
Do not run `supabase db push`, `migration repair`, or rename migration files
until the contents of every local migration have been compared against the
live schema and the exact SQL already applied has been established. The new
migration `20261128150000_atomic_membership_audit.sql` is additive, but must
also be included in the reconciled migration plan.

## Required verification after CI

- Run all Node tests, Edge Function type-checks, Vite production build, and
  runtime dependency audit on the PR.
- Apply the additive membership-audit migration only after validating the
  SQL in a transaction and confirming its target RPC signatures.
- Deploy only `merchant-members` after the migration is confirmed present.
- Verify Owner/Admin read, Admin invite, Developer/Finance/Operations/Analyst
  deny, Owner manage, and audit row creation in an isolated test workspace.
- Keep `PAYMENTS_LIVE_ENABLED`, `DARAJA_PRODUCTION_ENABLED`, and all worker
  schedules off. A sandbox test requires separate operator approval.
