# Deployment runbook

Production surfaces:

| Layer | Where | How it deploys |
| --- | --- | --- |
| Merchant portal (static SPA: landing, sign-in, dashboard) | Cloudflare Workers — **https://melyqra.melyqratech.site** (custom domain; https://melyqra.melyqrapay.workers.dev stays as a fallback) | Automatically from GitHub `main` (Workers Builds: `npm run build` → `dist`, headers from `public/_headers`) |
| Legacy portal | Netlify — https://melyqra-merchant-portal.netlify.app | Still builds from `main` via `netlify.toml`; retire once Cloudflare is confirmed |
| Sign-in | Supabase Auth on `wmtnqtyigmlcahjckpup` | Email + password (confirmation required) and GitHub OAuth |
| Database | Supabase project `wmtnqtyigmlcahjckpup` (eu-west-1) | Ten migration files now match ten remote ledger entries; two previously untracked migrations were verified against the live schema before their ledger versions were recorded. |
| Edge Functions (API + dashboard backend) | Supabase project `wmtnqtyigmlcahjckpup` | GitHub Actions `deploy-supabase.yml` on push to `main` (needs `SUPABASE_ACCESS_TOKEN` repo secret), or bundles (section 4b) |

## Current status (2026-11-27)

| Item | State |
| --- | --- |
| Cloudflare Workers deploy from `main` | ✅ Connected; needs the build variables in section 1 |
| Database migrations | ✅ Ten local migration versions match the live ledger; security-remediation migrations are applied. |
| Supabase Auth | ✅ Email sign-up with confirmation, site URL + redirect allow-list set. ⏳ GitHub provider, custom SMTP, min password length 10 (section 2) |
| Edge Function secrets | ✅ `API_ALLOWED_ORIGINS`, `WEBHOOK_SIGNING_KEYRING`, `DARAJA_DESTINATION_KEYRING`, `DARAJA_DISPATCH_SECRET`, `WEBHOOK_DELIVERY_SECRET`, `DARAJA_ENVIRONMENT=sandbox`, `DARAJA_CALLBACK_URL` |
| Edge Functions | ✅ 15 active. Remediation redeployed `merchant-members` v6, `merchant-admin` v8, `webhooks` v8, `webhook-delivery` v5, `api-keys` v6, `refunds` v7 and `settlements` v7. |
| Worker schedules (pg_cron + pg_net) | ✅ Installed, Vault configured; **schedules OFF** (section 6, step 5) |
| `DARAJA_CONSUMER_KEY` / `DARAJA_CONSUMER_SECRET` | ⏳ Needs a Daraja sandbox app (section 6) |
| Payment feature flags | 🔒 All unset (= off) |

The keyrings currently set were generated during setup for the **pre-production
sandbox phase**. Before real merchants or live money, generate fresh keyrings
yourself (command below), keep an offline backup, and set them in Supabase.

The portal is a static SPA: every data call goes to
`https://wmtnqtyigmlcahjckpup.supabase.co/functions/v1/<function>` with the
user's Supabase access token. Until the build variables are set, the landing
page works but sign-in shows "Merchant access is being prepared".

## 1. Cloudflare build variables

Workers & Pages → **melyqra** → Settings → Build → **Variables and secrets**.
They are read at build time, so trigger a new build after changing them
(Deployments → Retry, or push to `main`).

| Variable | Value |
| --- | --- |
| `VITE_SUPABASE_URL` | `https://wmtnqtyigmlcahjckpup.supabase.co` |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Supabase → Project Settings → API Keys → **Publishable key** (`sb_publishable_…`, public by design) |
| `NODE_VERSION` | `22` |

Never put a secret/service-role key, Daraja credential, passkey, or keyring in a
`VITE_*` variable — those are shipped to every browser. Deep links (`/sign-in`,
`/app`, …) must fall back to `index.html` (single-page-application mode).

## 2. Supabase Auth (merchant sign-in)

The portal has its own branded screens (`/sign-in`, `/sign-up`,
`/forgot-password`, `/reset-password`, `/auth/callback`) built on Supabase Auth
with the PKCE flow. Edge Functions verify every request with
`auth.getUser(token)`, so signed-out or deleted users are rejected immediately.
Unconfirmed and anonymous users are refused.

Dashboard settings (Authentication):

1. **URL Configuration** — Site URL `https://melyqra.melyqratech.site`;
   Redirect URLs `https://melyqra.melyqratech.site/**`,
   `https://melyqra.melyqrapay.workers.dev/**`,
   `https://melyqra-merchant-portal.netlify.app/**`, `http://localhost:5173/**`
   (already set).
2. **Sign In / Providers → Email** — enabled, *Confirm email* on, minimum
   password length **10**. Leaked-password protection is not available on the
   current Free plan; Supabase documents it as Pro and above.
3. **GitHub** — sign-in with GitHub needs a GitHub OAuth App (GitHub has no
   API for creating these, so it is a one-time manual step):
   1. GitHub → Settings → Developer settings → **OAuth Apps → New OAuth App**
      (for an organisation: Organization settings → Developer settings):
      - Application name `Melyqra Pay`
      - Homepage URL `https://melyqra.melyqratech.site`
      - Authorization callback URL
        `https://wmtnqtyigmlcahjckpup.supabase.co/auth/v1/callback`
      - Leave *Enable Device Flow* off. Register, then **Generate a new client
        secret** and copy it (shown once).
   2. Supabase → Authentication → **Sign In / Providers → GitHub** → enable,
      paste the Client ID and Client Secret, Save.
   Verify: `curl -sI "https://wmtnqtyigmlcahjckpup.supabase.co/auth/v1/authorize?provider=github" -H "apikey: <publishable key>"`
   returns `302` to `github.com/login/oauth/authorize` (before: `400 provider is
   not enabled`). Then click *Continue with GitHub* on `/sign-in`.
   While the provider is off the button stays on the page and says "GitHub
   sign-in is not switched on yet" (it checks `/auth/v1/settings` first).
   A GitHub account whose verified email matches an existing Melyqra account is
   linked to it automatically by Supabase Auth.
4. **SMTP via Resend** — the built-in mailer allows only a couple of emails per
   hour, so auth email goes through Resend:
   1. Resend → **Domains** → add `melyqratech.site` and create the DNS records
      it lists (SPF/DKIM `TXT`/`MX` on `send.melyqratech.site`, plus the
      recommended `_dmarc` `TXT`) in Cloudflare DNS, set to **DNS only**
      (grey cloud). Wait until Resend shows *Verified*.
   2. Resend → **API Keys** → create a key with *Sending access* restricted to
      `melyqratech.site`.
   3. Supabase → Authentication → **Emails → SMTP Settings** → enable custom
      SMTP: sender email `no-reply@melyqratech.site`, sender name
      `Melyqra Pay`, host `smtp.resend.com`, port `465`, username `resend`,
      password = the Resend API key. Save.
   4. Authentication → **Rate Limits**: raise *emails sent per hour* (e.g. 100);
      it only becomes editable once custom SMTP is on.
   5. Authentication → **Emails → Templates**: paste each file from
      `supabase/templates/` with the subject from `supabase/config.toml`
      (Confirm signup, Invite, Magic link, Change email, Reset password,
      Reauthentication).
   Verify: Sign in → *Forgot password* to your own address; the email should
   arrive from `no-reply@melyqratech.site` with the Melyqra Pay logo, and the
   Resend → Emails log should show it *Delivered*.

### Team membership

- Memberships live in `merchant_memberships` keyed by `auth.users.id`.
- Creating a workspace (`POST merchant-admin/merchant`) needs a confirmed
  email and makes the caller Owner.
- Invites are by email (`POST merchant-members/invite`). Melyqra does not send
  the email yet; the inviter shares the sign-up link. When the invitee signs in
  with that **confirmed** address, the first dashboard request accepts the
  invite (`accept_member_invite`).
- Members are addressed by membership id: `PATCH merchant-members/<id>/role`,
  `DELETE merchant-members/<id>`. The last Owner cannot be removed.

Verify: open the portal → Create account → confirm the email → you land on
**Create your merchant workspace** → create it → Overview loads, and Settings →
Audit trail shows `merchant.created`.

## 3. Supabase Edge Function secrets

`SUPABASE_URL` and `SUPABASE_SECRET_KEYS` are injected by the platform. Set the
rest with `supabase secrets set --project-ref wmtnqtyigmlcahjckpup ...`:

| Secret | Required for | Value |
| --- | --- | --- |
| `API_ALLOWED_ORIGINS` | CORS | `https://melyqra.melyqratech.site,https://melyqra.melyqrapay.workers.dev,https://melyqra-merchant-portal.netlify.app` (comma-separated; already set) |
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
The `SUPABASE_ACCESS_TOKEN` repository secret is still required for future
workflow-driven deployments; remediation functions were deployed directly.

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
authenticates itself: Supabase Auth session, merchant API key, worker secret, or Daraja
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

1. Open the portal, create an account, confirm the email and sign in → onboarding screen appears (no membership yet).
2. Create the workspace → Overview loads; Settings → Audit trail shows `merchant.created`.
3. Webhooks → set an HTTPS URL, rotate the secret (shown once).
4. API keys → create a **test** key; `GET api-keys/logs` stays empty until the API is called.
5. Run `supabase/tests/db-isolation.test.sql`, `db-admin-hardening.test.sql` and
   `db-auth-memberships.test.sql` in the SQL editor; all must report all PASS.
6. Team → invite a second email address, sign up with it in a private window,
   confirm, sign in → that user lands in the workspace with the invited role.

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
   export MELYQRA_ACCESS_TOKEN='…'              # optional, enables polling
   node scripts/e2e-sandbox.mjs pay
   ```

   The script checks `health`, refuses `mly_live_` keys, sends KES 1 through
   `POST /payment-intents`, and prints actionable hints for 503/401/422/429.
   Within ~15 s the dispatch worker sends the STK push — approve it on the
   handset. With `MELYQRA_ACCESS_TOKEN` it polls `GET /payments/:id` until a
   terminal status and prints the immutable event trail; exit code 0 means
   `succeeded`. Access tokens live 1 hour; copy one from the signed-in
   portal's browser console with
   `JSON.parse(localStorage['sb-wmtnqtyigmlcahjckpup-auth-token']).access_token`.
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
