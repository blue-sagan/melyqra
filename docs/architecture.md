# Melyqra architecture (first milestone)

## Authentication and authorization flow

```mermaid
sequenceDiagram
  participant Browser
  participant Auth as Supabase Auth
  participant Fn as Dashboard Edge Function
  participant Postgres as Melyqra Postgres
  Browser->>Auth: Sign up / sign in (email + password or GitHub, PKCE)
  Auth-->>Browser: Session (access + refresh token)
  Browser->>Fn: Request + Authorization: Bearer <access token>
  Fn->>Auth: auth.getUser(token) (rejects revoked/expired/unconfirmed)
  Fn->>Postgres: merchant_memberships where user_id = auth user and status = active
  Postgres-->>Fn: merchant_id + role (or accept a pending e-mail invite)
  Fn->>Fn: Check role permission for the route
  Fn->>Postgres: service_role RPC scoped to that merchant_id
  Postgres-->>Browser: Authorized merchant data only
```

The browser holds only the Supabase publishable key and the user's own session. It never chooses a merchant or a role: both come from the `merchant_memberships` row resolved on the server. Privileged RPCs are executable by `service_role` only, and each re-checks the acting user's membership.

## Identity model

`merchant_memberships.user_id` references `auth.users(id)` (cascade on delete). A user has at most one active membership. Invites are stored by canonical (lower-case) email with `user_id = null` and `status = 'invited'`. `accept_member_invite` binds them only to a user whose email is confirmed. Members are addressed by membership id in the API. The RLS `merchant_id`-claim path (`current_merchant_id()`) remains reserved for future direct reads and is not used by the dashboard.

## Privileged payment flow (planned)

```mermaid
flowchart LR
  MerchantClient[Merchant client] -->|authenticated, idempotent request| API[Trusted Melyqra API / Edge Function]
  API -->|verify Supabase Auth session or scoped API key| AuthZ[Authentication and merchant authorization]
  AuthZ --> Engine[Payment engine]
  Engine --> DB[(Melyqra Postgres)]
  Engine --> Daraja[Daraja adapter]
  Daraja --> Callback[Verified provider callback]
  Callback --> Engine
  Engine --> Outbox[Durable event and webhook outbox]
  Outbox --> MerchantHook[Merchant webhook endpoint]
```

No Edge Functions are deployed yet. Payment writes, provider credentials, callbacks, state transitions, refunds, key management, and webhook delivery must be implemented in a trusted backend. The browser must never mark payments successful or hold provider/service-role secrets.

## Existing database surface observed

The existing public schema includes `merchants`, `admin_users`, `api_keys`, `destinations`, `payments`, `payment_events`, `collections`, `settlements`, `webhook_deliveries`, `audit_logs`, `auth_nonces`, and `schema_migrations`. `payments` references merchants, destinations, and settlements; `payment_events` is append-only by trigger. Existing RLS policies currently expose scoped merchant reads for payment, settlement, event, API key, destination, merchant, collection, and delivery rows.

This frontend milestone performs only `SELECT` against `payments`. It does not apply migrations, alter RLS, or write payment data. The Supabase dashboard is the source of truth for schema until a migration baseline is established.
