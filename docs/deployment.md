# Deployment runbook

Production surfaces:

| Layer | Where | How it deploys |
| --- | --- | --- |
| Merchant portal (static SPA) | Netlify — https://melyqra-merchant-portal.netlify.app | Automatically from GitHub `main` (`netlify.toml`: `npm run build` → `dist`) |
| Database | Supabase project `wmtnqtyigmlcahjckpup` (eu-west-1) | Migrations in `supabase/migrations/` (all applied as of 2026-11-26) |
| Edge Functions (API + dashboard backend) | Supabase project `wmtnqtyigmlcahjckpup` | **Manual** — `supabase functions deploy` (none deployed yet) |

The portal is only a shell: every data call goes to
`https://wmtnqtyigmlcahjckpup.supabase.co/functions/v1/<function>`. Until the
Edge Functions are deployed and Clerk is configured, the live site shows the
"Merchant access is being prepared" screen.

## 1. Netlify environment variables

Site settings → Environment variables (scope: Builds). Changing these needs a
redeploy (Deploys → Trigger deploy).

| Variable | Value |
| --- | --- |
| `VITE_SUPABASE_URL` | `https://wmtnqtyigmlcahjckpup.supabase.co` |
| `VITE_CLERK_PUBLISHABLE_KEY` | Clerk Dashboard → API keys → Publishable key (`pk_live_…` for production, `pk_test_…` for a staging instance) |

Never put a service-role key, Daraja credential, passkey, or keyring in a
`VITE_*` variable — those are shipped to every browser.

If the Clerk instance uses a custom domain (e.g. `clerk.melyqra.com`), add it to
`script-src`, `connect-src`, `frame-src` and `form-action` in `netlify.toml`'s
CSP; the current policy allows `*.clerk.accounts.dev` and `*.clerk.com` only.

## 2. Clerk

1. Create (or reuse) the Melyqra Clerk application.
2. Domains / allowed origins: add `https://melyqra-merchant-portal.netlify.app`.
3. Note the **Frontend API domain** (e.g. `your-app.clerk.accounts.dev`); it is
   the `CLERK_DOMAIN` secret below. Edge Functions verify session JWTs against
   `https://<CLERK_DOMAIN>/.well-known/jwks.json`.

## 3. Supabase Edge Function secrets

`SUPABASE_URL` and `SUPABASE_SECRET_KEYS` are injected by the platform. Set the
rest with `supabase secrets set --project-ref wmtnqtyigmlcahjckpup ...`:

| Secret | Required for | Value |
| --- | --- | --- |
| `CLERK_DOMAIN` | all dashboard functions | Clerk Frontend API domain (no scheme) |
| `API_ALLOWED_ORIGINS` | CORS | `https://melyqra-merchant-portal.netlify.app` (comma-separate extra origins, e.g. deploy previews) |
| `WEBHOOK_SIGNING_KEYRING` | onboarding, rotation, delivery | `{"activeKeyId":"k1","keys":{"k1":"<32 random bytes, base64url>"}}` |
| `DARAJA_DESTINATION_KEYRING` | destinations, dispatch | same shape, a **different** 32-byte key |
| `DARAJA_DISPATCH_SECRET` | dispatch/requery workers | random ≥32-char string |
| `WEBHOOK_DELIVERY_SECRET` | delivery worker | random ≥32-char string |
| `DARAJA_ENVIRONMENT` | Daraja | `sandbox` |
| `DARAJA_CONSUMER_KEY` / `DARAJA_CONSUMER_SECRET` | Daraja | from the Safaricom developer portal app |
| `DARAJA_CALLBACK_URL` | Daraja | `https://wmtnqtyigmlcahjckpup.supabase.co/functions/v1/daraja-callback` |

Generate a 32-byte base64url key:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Keyrings are rotated by adding a new key id, switching `activeKeyId`, and
keeping the old key until every envelope has been re-encrypted. Losing a
keyring makes stored passkeys and webhook signing secrets unrecoverable — keep
an offline backup.

### Feature flags (leave OFF until sandbox validation passes)

`PAYMENT_INTENTS_ENABLED`, `PAYMENTS_LIVE_ENABLED`, `DARAJA_STK_WORKER_ENABLED`,
`DARAJA_CALLBACK_ENABLED`, `DARAJA_REQUERY_ENABLED`, `WEBHOOK_DELIVERY_ENABLED`,
`DARAJA_PRODUCTION_ENABLED`. Unset = disabled. The dashboard (team, keys,
destinations, webhooks config, audit) works with all flags off.

## 4. Deploy the Edge Functions

```bash
npx supabase login
npx supabase functions deploy --project-ref wmtnqtyigmlcahjckpup
```

This deploys every function under `supabase/functions/` with the
`verify_jwt = false` settings from `supabase/config.toml` (each function
authenticates itself: Clerk JWT, merchant API key, worker secret, or Daraja
callback validation). Verify:

```bash
curl -s https://wmtnqtyigmlcahjckpup.supabase.co/functions/v1/health
```

## 5. Smoke test after deploy

1. Open the portal, sign in with Clerk → onboarding screen appears (no membership yet).
2. Create the workspace → Overview loads; Settings → Audit trail shows `merchant.created`.
3. Webhooks → set an HTTPS URL, rotate the secret (shown once).
4. API keys → create a **test** key; `GET api-keys/logs` stays empty until the API is called.
5. Run `supabase/tests/db-isolation.test.sql` and `supabase/tests/db-admin-hardening.test.sql`
   in the SQL editor; both must report all PASS.

## CI

`.github/workflows/ci.yml` runs unit tests, lint, Edge Function type-checks,
the production build, and a runtime dependency audit on every pull request and
on pushes to `main`. Netlify only publishes what reaches `main`, so keep
branch protection requiring this check.
