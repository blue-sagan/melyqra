# Melyqra architecture (first milestone)

## Authentication and authorization flow

```mermaid
sequenceDiagram
  participant Browser
  participant Clerk
  participant SupabaseAPI as Supabase Data API
  participant Postgres as Melyqra Postgres / RLS
  Browser->>Clerk: Sign in or create account
  Clerk-->>Browser: Signed session
  Browser->>Clerk: Request session JWT
  Clerk-->>Browser: JWT signed by Clerk
  Browser->>SupabaseAPI: Read-only request + publishable key + Clerk bearer JWT
  SupabaseAPI->>SupabaseAPI: Verify JWT using configured Clerk third-party issuer
  SupabaseAPI->>Postgres: Execute as authenticated role
  Postgres->>Postgres: RLS checks trusted merchant_id claim
  Postgres-->>Browser: Authorized merchant rows only
```

The browser uses the Supabase publishable key and Clerk session JWT. The key identifies the project; it does not grant privileged database access. Postgres RLS remains the tenant boundary. Client-side role or merchant selection is never an authorization source.

## Identity mapping gate

The current schema has `admin_users.id uuid` referencing `auth.users(id)`. Clerk's default `sub` is a Clerk user identifier, not a UUID. Existing `public.current_merchant_id()` reads the `merchant_id` claim, while the `admin_users_self` policy compares `auth.uid()` to the UUID column. Before relying on Clerk sessions in this schema, create a reviewed migration and trusted mapping from Clerk subject to internal identity and merchant membership. Build the merchant claim from authoritative membership data; never accept it from editable user metadata or browser input.

Until that mapping and the Clerk third-party issuer are configured, authenticated reads are pending. Do not work around the mismatch with `service_role` in the browser or broaden RLS policies.

## Privileged payment flow (planned)

```mermaid
flowchart LR
  MerchantClient[Merchant client] -->|authenticated, idempotent request| API[Trusted Melyqra API / Edge Function]
  API -->|verify Clerk session or scoped API key| AuthZ[Authentication and merchant authorization]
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
