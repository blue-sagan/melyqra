# Launch checklist

Status of every launch item for **https://melyqra.melyqratech.site**. ✅ means done and verified, 🟡 means done in code but needs a check or setting from the account owner, and ⛔ means blocked on the account owner.

Payment-specific security gates are in [security-and-launch.md](security-and-launch.md).

## Security, data and payments

| Item | Status | Notes |
|---|---|---|
| Custom domain | ✅ | `melyqra.melyqratech.site` on Cloudflare Workers (`wrangler.jsonc`). Deploys run automatically from `main` via `.github/workflows/deploy-seo.yml`. |
| Privacy policy | ✅ | `/privacy` (`src/pages/InfoPages.tsx`). Written to match what the app really stores (see the table below). Linked from the footer, the sign-up form and the dashboard footer. |
| Terms of service | ✅ | `/terms`. States that the service is a sandbox preview, that Melyqra never holds funds, the merchant's duties, acceptable use, Kenyan law and Nairobi courts. Sign-up shows "By creating an account you agree…". |
| Keys off the frontend | ✅ | The browser only has the Supabase **publishable** key (`src/lib/public-config.ts`). Service-role keys, Daraja secrets, passkeys and webhook secrets exist only in Edge Function secrets and Vault. API keys are stored as hashes. |
| Rate limits | ✅ | Supabase Auth limits (per hour): 25 emails sent, 30 verifications, 30 OTPs, 150 token refreshes. Merchant API: per-key database bucket (`check_api_rate_limit`). Hosted checkout: max attempts per session. Telemetry: 120 events and 30 error reports per visitor per 10 minutes, keyed by a salted IP hash (the IP is never stored). |
| Password reset | 🟡 | `/forgot-password` sends the email to `/reset-password`, which sets the new password. The code is in place and uses the same neutral reply whether or not the account exists. **Owner:** do one real reset with your own inbox after each email-template change. |
| Delete account | ✅ | Dashboard → **Settings → Delete account**, which calls the `account` Edge Function and then `delete_account_data()`. Details below. |
| Database backups | 🟡 | Depends on the Supabase plan. **Free plan has no downloadable backups.** **Owner:** Supabase → Project → Database → Backups. On Pro you get daily backups for 7 days; add Point-in-Time Recovery before taking live payments. |
| API spend limits | 🟡 | **Owner:** Supabase → Organization → Billing: keep the **Spend cap** on. Resend: free tier (100 emails a day, 3,000 a month) blocks sending once used up; set a usage alert. Cloudflare Workers free tier: 100k requests a day. GitHub Actions: public repos are free. |
| Live payments | ⛔ | Blocked on valid Daraja production credentials and the gates in `security-and-launch.md`. **Do not** set `DARAJA_PRODUCTION_ENABLED` or `PAYMENTS_LIVE_ENABLED` until those are met. |

## UX, performance, search and support

| Item | Status | Notes |
|---|---|---|
| Email from the domain | 🟡 | Supabase Auth sends through Resend (`smtp.resend.com:465`) as **MELYQRA PAY &lt;noreplympay@melyqratech.site&gt;**. **Owner:** in Resend → Domains, `melyqratech.site` must show SPF, DKIM (and the optional MX for bounces) as *Verified*. Then add a DMARC TXT record at `_dmarc.melyqratech.site`: `v=DMARC1; p=quarantine; rua=mailto:noreplympay@melyqratech.site; adkim=s; aspf=s` (start with `p=none` for a week if unsure). |
| Support email | 🟡 | `noreplympay@melyqratech.site` is published on `/support`, in the footer and in the legal pages. **Owner:** make sure this address can **receive** mail. Resend only sends, so turn on **Cloudflare → Email → Email Routing** for `melyqratech.site` and forward `noreplympay@` to an inbox you read. Without this, support emails bounce. |
| Analytics | ✅ | First-party and cookie-free: `src/lib/telemetry.ts` sends to the `telemetry` Edge Function, which writes to `analytics_events`. Records page views, `sign_up`, `sign_in`, `workspace_created`, `app_download` and `account_deleted`. Respects Do Not Track and Global Privacy Control. No IPs and no user ids are stored. Kept for 13 months (`prune_telemetry` cron). View it with `select * from analytics_daily order by day desc;` in the Supabase SQL editor. |
| Error tracking | ✅ | `window.onerror`, `unhandledrejection` and a React `ErrorBoundary` report to the same function, which writes to `client_errors`. Emails, phone numbers, JWTs, keys and tokens are scrubbed on the server. Reports are grouped by fingerprint and tagged with the build commit. Kept for 90 days. View with `select * from client_error_summary order by last_seen desc;`. |
| 404 page | ✅ | Unknown URLs show a helpful page (home, dashboard or sign-in, password reset, support, API guide, report a broken link). `worker.js` returns a **real 404 status** plus `noindex`, so search engines do not index soft-404s. Deep links to real routes return 200. |
| Favicon | ✅ | `favicon.ico`, `icons/favicon-32.png`, `apple-touch-icon.png`, manifest icons. |
| OG image | ✅ | `og-image.jpg` (1200×630) with `og:*` and `twitter:*` tags in `index.html`. `/privacy`, `/terms` and `/support` get their own title, description, canonical and `og:url` from `worker.js`. |
| Mobile check | ✅ | Layouts checked at 390 px (iPhone) and 1280 px. Base text is 17 px, tap targets are 44 px or more, safe areas are respected. |
| Compressed images | ✅ | PNG and JPG assets re-encoded with sharp (palette PNG and mozjpeg), from about 348 KB down to about 125 KB in total, at the same dimensions and visually lossless (PSNR above 39 dB). |
| Search Console | 🟡 | **Owner:** go to https://search.google.com/search-console, add a **Domain** property for `melyqratech.site` and verify it with the DNS TXT record (in Cloudflare DNS). Then submit `https://melyqra.melyqratech.site/sitemap.xml`. Bing Webmaster Tools can import from Search Console; IndexNow is already served by `worker.js`. |

## Checking that M-Pesa works

Two dashboard tools exist for this, both built on the same code paths that real payments use.

**Settings → M-Pesa connection → Test connection** (owners and admins). Moves no money. It checks:

1. Gateway settings: the consumer key, secret, callback URL, passkey encryption key and environment are all set.
2. Payment sender: `DARAJA_STK_WORKER_ENABLED`.
3. Safaricom login: fetches a fresh Daraja OAuth token. This is the one call that proves the consumer key and secret are right.
4. Each active shortcode: the stored passkey can be decrypted. Safaricom only confirms the passkey itself on the first STK Push.

Failures are shown in plain English with the fix (for example, `DARAJA_AUTH_HTTP_400_BODY_EMPTY` reads "Safaricom rejected the consumer key or secret"). Rate limit: 10 runs per 10 minutes per workspace. Server: `POST /merchant-admin/daraja-check` (`_shared/daraja-check.mjs`).

**Test payment** (anyone with `payments:write`). Sends an STK Push to a phone (sandbox: `254708374149`) and follows it live: Payment created, Prompt sent to phone, Customer enters PIN, Payment confirmed. It shows the M-Pesa receipt or the reason it failed. The same live tracker appears when you open a created or pending payment in Transactions. Server: `GET /payments/<id>/status`. Messages: `_shared/daraja-explain.mjs`.

## Account deletion: what happens

`DELETE /functions/v1/account` with `{"confirm": "<your email>"}`. The user is identified from the **verified session**, never from the request body.

| Situation | Result |
|---|---|
| Not in any workspace | Login deleted. |
| Member, or one of several owners | Membership removed and login deleted. The workspace is untouched. |
| Sole owner, other members exist | **Refused** (`409 workspace_has_members`) until another owner is chosen or the members are removed, so a team is never left without an owner. |
| Sole member, no payment history | The workspace, its keys, destinations and settings are deleted, then the login. |
| Sole member, with payment history | Workspace **closed**: API keys revoked, passkeys and webhook secret erased, other memberships removed, no new payments (`status = 'closed'`). Payments, refunds and settlements are **kept for at least 5 years** (Kenya Tax Procedures Act), then the login is deleted. |

Sessions, identities and MFA factors cascade when the login is deleted. Every case writes an `account.deleted` entry to the append-only `audit_logs`.

## Data inventory (source for the privacy policy)

| Data | Where | Retention |
|---|---|---|
| Email, password hash, GitHub profile, MFA | Supabase Auth (`auth.*`) | Until account deletion |
| Team emails, roles, invitations | `merchant_memberships` | Until removal or deletion |
| Shortcodes, passkeys (encrypted), webhook URL and secret (encrypted) | `destinations`, `merchants` | Erased when a workspace is closed |
| API keys (hashes only) | `api_keys` | Revoked when a workspace is closed |
| Customer phone, amount, references, M-Pesa receipt, callback data | `payments`, `payment_events`, `callback_receipts` | At least 5 years |
| API request metadata (no IPs) | `api_request_logs` | Not pruned yet: add a retention job before live launch |
| Analytics | `analytics_events` | 13 months |
| Error reports | `client_errors` | 90 days |

Sub-processors: Supabase (AWS eu-west-1, Ireland), Cloudflare, Resend, Safaricom Daraja, GitHub.

## Owner to-do before announcing the launch

1. Turn on Cloudflare Email Routing for `noreplympay@melyqratech.site`, and send a test email to it.
2. Check SPF and DKIM in Resend, then add DMARC.
3. Verify the site in Google Search Console and submit the sitemap.
4. Check the Supabase plan, backups and spend cap.
5. In the Supabase dashboard (Authentication → Policies), set the **minimum password length to 10** to match the UI, and turn on **leaked password protection** (Pro plan).
6. Do an end-to-end password reset and a test account deletion with a throwaway account.
7. Put your registered business name in the privacy policy and terms if it differs from "Melyqra Tech". If you process personal data at scale, register with the ODPC (https://www.odpc.go.ke). Have a Kenyan lawyer review both documents before live payments.
8. Payments: enter valid Daraja credentials and complete the gates in `security-and-launch.md`.
