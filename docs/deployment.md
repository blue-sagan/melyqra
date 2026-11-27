# Deployment runbook

Production surfaces:

| Layer | Where | How it deploys |
| --- | --- | --- |
| Merchant portal (static SPA) | Netlify — https://melyqra-merchant-portal.netlify.app | Automatically from GitHub `main` (`netlify.toml`: `npm run build` → `dist`) |
| Database | Supabase project `wmtnqtyigmlcahjckpup` (eu-west-1) | Migrations in `supabase/migrations/` (all applied as of 2026-11-27, incl. `worker_schedules`) |
| Edge Functions (API + dashboard backend) | Supabase project `wmtnqtyigmlcahjckpup` | GitHub Actions `deploy-supabase.yml` on push to `main` (needs `SUPABASE_ACCESS_TOKEN` repo secret), or `supabase functions deploy` |

## Current status (2026-11-27)

| Item | State |
| --- | --- |
| Netlify production deploy from `main` | ✅ Working — merge `d85d8ee` is live |
| Netlify Deploy Previews (PRs) | ❌ Fail before building — check Site configuration → Build & deploy → Deploy Previews, and whether the commit author is recognised by the Netlify team |
| Database migrations | ✅ All applied |
| Edge Function secrets | ✅ `API_ALLOWED_ORIGINS`, `WEBHOOK_SIGNING_KEYRING`, `DARAJA_DESTINATION_KEYRING`, `DARAJA_DISPATCH_SECRET`, `WEBHOOK_DELIVERY_SECRET`, `DARAJA_ENVIRONMENT=sandbox`, `DARAJA_CALLBACK_URL` |
| Edge Functions | ✅ All 15 deployed from bundles; every `/__build` `astSha256` matches the manifest of `3617b6c` (section 4b). Unauthenticated probe: 9× 401, 5× 405 (workers + `payment-intents` on GET), `health` 200 |
| Worker schedules (pg_cron + pg_net) | ✅ Installed, Vault configured, round-trip verified; **schedules OFF** (section 6, step 5) |
| `deploy-probe` scratch function | ✅ Deleted |
| `CLERK_DOMAIN` secret + Netlify Clerk key | ⏳ Needs a Clerk application (section 2) |
| `DARAJA_CONSUMER_KEY` / `DARAJA_CONSUMER_SECRET` | ⏳ Needs a Daraja sandbox app (section 6) |
| Payment feature flags | 🔒 All unset (= off) |

The keyrings currently set were generated during setup for the **pre-production
sandbox phase**. Before real merchants or live money, generate fresh keyrings
yourself (command below), keep an offline backup, and set them in Supabase.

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

## 2. Clerk (merchant sign-in)

1. Sign up at https://dashboard.clerk.com and **Create application** named
   `Melyqra`. Enable **Email** (and optionally Google). Leave it in
   **Development** mode for the sandbox phase.
2. **Configure → Restrictions**: set sign-up to the mode you want (e.g.
   allowlist your own email while testing).
3. **API keys**: copy the **Publishable key** (`pk_test_…`). It is public.
   - Netlify → Site configuration → Environment variables →
     `VITE_CLERK_PUBLISHABLE_KEY` = that value, then **Deploys → Trigger deploy**.
4. The **Frontend API URL** on the same page (e.g.
   `https://helpful-cat-12.clerk.accounts.dev`) without `https://` is the
   `CLERK_DOMAIN` Supabase secret. (It is also the base64 payload of the
   publishable key, so sharing the key is enough to derive it.)
5. **Domains / allowed origins**: add `https://melyqra-merchant-portal.netlify.app`.
6. Edge Functions verify session JWTs against
   `https://<CLERK_DOMAIN>/.well-known/jwks.json`; no Clerk secret key is needed
   on the server.

Verify: open the portal → Sign in → you land on **Create your merchant
workspace** (no membership yet) → create it → Overview loads, and Settings →
Audit trail shows `merchant.created`.

## 3. Supabase Edge Function secrets

`SUPABASE_URL` and `SUPABASE_SECRET_KEYS` are injected by the platform. Set the
rest with `supabase secrets set --project-ref wmtnqtyigmlcahjckpup ...`:

| Secret | Required for | Value |
| --- | --- | --- |
| `CLERK_DOMAIN` | all dashboard functions | Clerk Frontend API domain (no scheme) |
| `API_ALLOWED_ORIGINS` | CORS | `https://melyqra-merchant-portal.netlify.app` (comma-separate extra origins, e.g. deploy previews) |
| `WEBHOOK_SIGNING_KEYRING` | onboarding, rotation, delivery | `k1:<32 random bytes, base64url>` |
| `DARAJA_DESTINATION_KEYRING` | destinations, dispatch | same shape, a **different** 32-byte key |
| `DARAJA_DISPATCH_SECRET` | dispatch/requery workers | random ≥32-char string |
| `WEBHOOK_DELIVERY_SECRET` | delivery worker | random ≥32-char string |
| `REFUNDS_SIMULATED_EXECUTION_ENABLED` | refunds `/execute` | optional, sandbox only: `true` lets an approved refund complete with reference `SANDBOX-REVERSAL`. Ignored unless `DARAJA_ENVIRONMENT=sandbox` and production is off. Unset ⇒ `/execute` returns 501 |
| `DARAJA_ENVIRONMENT` | Daraja | `sandbox` |
| `DARAJA_CONSUMER_KEY` / `DARAJA_CONSUMER_SECRET` | Daraja | from the Safaricom developer portal app |
| `DARAJA_CALLBACK_URL` | Daraja | `https://wmtnqtyigmlcahjckpup.supabase.co/functions/v1/daraja-callback` |

The two worker secrets are **mirrored in Supabase Vault** (`melyqra_dispatch_secret`,
`melyqra_webhook_delivery_secret`) so pg_cron can call the workers. When you
rotate one, update both places:

```sql
select vault.update_secret(id, '<new value>') from vault.secrets where name = 'melyqra_dispatch_secret';
```

Generate a 32-byte base64url key:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Keyring format is `activeId:key[,olderId:olderKey...]` — the **first** entry
encrypts new data; later entries only decrypt old envelopes. (The legacy JSON
form `{"activeKeyId":…,"keys":{…}}` is still accepted, but the Supabase secret
API rejects JSON values, so prefer the compact form.) Rotate by prepending a
new entry and keeping the old one until every envelope has been re-encrypted. Losing a
keyring makes stored passkeys and webhook signing secrets unrecoverable — keep
an offline backup.

### Feature flags (leave OFF until sandbox validation passes)

`PAYMENT_INTENTS_ENABLED`, `PAYMENTS_LIVE_ENABLED`, `DARAJA_STK_WORKER_ENABLED`,
`DARAJA_CALLBACK_ENABLED`, `DARAJA_REQUERY_ENABLED`, `WEBHOOK_DELIVERY_ENABLED`,
`DARAJA_PRODUCTION_ENABLED`. Unset = disabled. The dashboard (team, keys,
destinations, webhooks config, audit) works with all flags off.

## 4. Deploy the Edge Functions

**Automated (recommended):** create a personal access token at
https://supabase.com/dashboard/account/tokens and add it to GitHub →
repository Settings → Secrets and variables → Actions as
`SUPABASE_ACCESS_TOKEN`. Then run **Actions → Deploy Supabase Edge Functions →
Run workflow** (it also runs automatically when `supabase/functions/**`
changes on `main`). The job gates on tests + type-checks, deploys, and
smoke-tests that `health` is up and unauthenticated dashboard calls get 401.

**Manual:**

```bash
npx supabase login
npx supabase functions deploy --project-ref wmtnqtyigmlcahjckpup --use-api
```

`supabase/functions/deno.check.json` is used only by `npm run check:edge`
(it maps the `jsr:` edge-runtime types to a vendored shim for offline
checking); deploys resolve the real `jsr:`/`npm:` packages.

This deploys every function under `supabase/functions/` with the
`verify_jwt = false` settings from `supabase/config.toml` (each function
authenticates itself: Clerk JWT, merchant API key, worker secret, or Daraja
callback validation). Verify:

```bash
curl -s https://wmtnqtyigmlcahjckpup.supabase.co/functions/v1/health
```

### 4b. Bundle deploy (what production currently runs)

The Supabase connector/API deploy path cannot resolve relative `../_shared`
imports or remote `https://` imports, so production was deployed from
self-contained bundles:

```bash
node scripts/bundle-functions.mjs /tmp/mb            # all 15, or list names
# -> /tmp/mb/<fn>.js (deploy body), <fn>.raw.js, manifest.json
```

Each bundle keeps `npm:` imports external, wraps the code in
`__melyqra_main`, and adds `GET /functions/v1/<fn>/__build` returning
`{fn, commit, astSha256}`. The AST hash is computed in the deployed isolate
from the code it actually runs, so it proves what is live:

```bash
curl -s https://wmtnqtyigmlcahjckpup.supabase.co/functions/v1/payments/__build
jq -r '.functions.payments.astSha256' /tmp/mb/manifest.json   # must match

# or check all 15 at once (exit 1 if any differ):
MELYQRA_FUNCTIONS_URL=https://wmtnqtyigmlcahjckpup.supabase.co/functions/v1 \
  node scripts/e2e-sandbox.mjs builds /tmp/mb/manifest.json
```

Notes: a build from a dirty `supabase/functions` tree is labelled
`<sha>-dirty`. Changing exports of a shared `_shared/*.mjs` module can shift
minified identifiers in *other* bundles, changing their hash without a
behavioural change — redeploy those too so every hash matches. A CLI deploy
(`supabase functions deploy`) is equivalent but has no `/__build` route.

## 5. Smoke test after deploy

1. Open the portal, sign in with Clerk → onboarding screen appears (no membership yet).
2. Create the workspace → Overview loads; Settings → Audit trail shows `merchant.created`.
3. Webhooks → set an HTTPS URL, rotate the secret (shown once).
4. API keys → create a **test** key; `GET api-keys/logs` stays empty until the API is called.
5. Run `supabase/tests/db-isolation.test.sql` and `supabase/tests/db-admin-hardening.test.sql`
   in the SQL editor; both must report all PASS.

## 6. Daraja sandbox (first STK Push)

1. Register at https://developer.safaricom.co.ke and **My Apps → Add a new
   app**; tick **Lipa Na M-Pesa Sandbox** (M-Pesa Express). Copy the app's
   **Consumer Key** and **Consumer Secret**.
2. Supabase dashboard → Edge Functions → **Secrets**: add
   `DARAJA_CONSUMER_KEY` and `DARAJA_CONSUMER_SECRET` (enter them there rather
   than in chat or the repo).
3. In the portal (signed in as Owner/Admin): Settings → **Add a destination**:
   type **Paybill**, shortcode `174379`, passkey = the sandbox **Lipa Na
   M-Pesa Online passkey** shown on the Daraja *APIs → M-Pesa Express →
   Simulate* page. The passkey is encrypted with `DARAJA_DESTINATION_KEYRING`.
4. Create a **test** API key (API keys view).
5. Enable only the sandbox flags: `PAYMENT_INTENTS_ENABLED=true`,
   `DARAJA_STK_WORKER_ENABLED=true`, `DARAJA_CALLBACK_ENABLED=true`,
   `DARAJA_REQUERY_ENABLED=true`, `WEBHOOK_DELIVERY_ENABLED=true`.
   Never set `DARAJA_PRODUCTION_ENABLED` or `PAYMENTS_LIVE_ENABLED` here.
   Then start the workers (SQL editor):
   `select public.melyqra_configure_worker_schedules(true);`
   — dispatch every 15 s, requery every minute, webhook delivery every 20 s.
   `…(false)` stops them; leave them off whenever the flags are off.
6. **Optional webhook receiver.** To watch signed deliveries arrive, run
   the bundled receiver and expose it over a public HTTPS tunnel (the worker
   refuses private/loopback hosts):

   ```bash
   export MELYQRA_WEBHOOK_SECRET='<secret shown once by Webhooks → Rotate>'
   node scripts/e2e-sandbox.mjs listen 8787
   # set the tunnel's https URL as the webhook URL in the portal
   ```

   It verifies `x-melyqra-signature` exactly as documented in `docs/api.md`,
   answers 401 to bad signatures, and flags duplicate delivery ids.
7. **Drive the payment.** From a terminal (secrets only via env vars):

   ```bash
   export MELYQRA_FUNCTIONS_URL=https://wmtnqtyigmlcahjckpup.supabase.co/functions/v1
   export MELYQRA_API_KEY='mly_test_…'          # step 4
   export MELYQRA_DESTINATION_ID='dst_…'        # step 3 (Settings → Destinations)
   export MELYQRA_TEST_PHONE='07XXXXXXXX'       # a Safaricom line you hold
   export MELYQRA_CLERK_TOKEN='…'               # optional, enables polling
   node scripts/e2e-sandbox.mjs pay
   ```

   The script checks `health`, refuses `mly_live_` keys, sends KES 1 through
   `POST /payment-intents`, and prints actionable hints for 503/401/422/429.
   Within ~15 s the dispatch worker sends the STK push — approve it on the
   handset. With `MELYQRA_CLERK_TOKEN` it polls `GET /payments/:id` until a
   terminal status and prints the immutable event trail; exit code 0 means
   `succeeded`. Clerk session tokens live 60 s, so for polling create a JWT
   template (Clerk → **JWT templates**, lifetime 600 s, no custom claims)
   and copy a token from the signed-in portal's browser console with
   `await Clerk.session.getToken({ template: '<name>' })`.
8. **Confirm each hop** (SQL editor):

   ```sql
   select status, verification_source, verified_at, result_code
     from payments where id = '<payment id>';
   select event_type, from_status, to_status, actor, created_at
     from payment_events where payment_id = '<payment id>' order by created_at;
   select event_type, status, attempts, last_status_code
     from webhook_deliveries where payment_id = '<payment id>';
   select id, status_code, left(content,120) from net._http_response order by id desc limit 10;
   ```

   `succeeded` is only applied after `daraja-callback` (or the requery
   worker, if the callback is lost — within ~1 min) re-verifies the result
   with an STK query. When done, run
   `select public.melyqra_configure_worker_schedules(false);` and turn the
   flags back off until the next test window.

## CI

`.github/workflows/ci.yml` runs unit tests, lint, Edge Function type-checks,
the production build, and a runtime dependency audit on every pull request and
on pushes to `main`. Netlify only publishes what reaches `main`, so keep
branch protection requiring this check.
