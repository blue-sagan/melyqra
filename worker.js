const FALLBACK = "<main class=\"seo-fallback\" aria-label=\"Melyqra Pay product information\">\n      <header class=\"seo-fallback-head\"><a href=\"/\" aria-label=\"Melyqra Pay home\">Melyqra Pay</a><nav aria-label=\"Account\"><a href=\"/sign-in\">Sign in</a><a href=\"/sign-up\">Create account</a></nav></header>\n      <section class=\"seo-fallback-hero\">\n        <p class=\"seo-kicker\">M-PESA PAYMENT INFRASTRUCTURE · KENYA</p>\n        <h1>M-Pesa payments for Kenyan businesses, with a ledger you can trust.</h1>\n        <p>Melyqra Pay helps businesses connect their own Paybill or Buy Goods number, start STK Push collections, verify payment outcomes against Daraja and send signed webhook events to their systems.</p>\n        <p class=\"seo-preview\">Sandbox preview: explore the merchant workspace and test the Daraja sandbox. Live payments are not available yet.</p>\n        <p><a class=\"seo-primary\" href=\"/sign-up\">Create a merchant account</a> <a class=\"seo-secondary\" href=\"/sign-in\">Sign in</a></p>\n      </section>\n      <section class=\"seo-fallback-grid\" aria-label=\"Melyqra Pay capabilities\">\n        <article><h2>STK Push collections</h2><p>Start Lipa na M-Pesa Online prompts using the merchant's own Paybill or Buy Goods number.</p></article>\n        <article><h2>Verified payment status</h2><p>Match callbacks and re-query Daraja before a payment is treated as paid.</p></article>\n        <article><h2>Signed webhooks</h2><p>Deliver HMAC-SHA256 signed events with timestamps and retry handling for connected systems.</p></article>\n        <article><h2>Merchant controls</h2><p>Use server-enforced team roles, API keys and an audit trail for privileged actions.</p></article>\n      </section>\n      <section class=\"seo-fallback-faq\">\n        <h2>Frequently asked questions</h2>\n        <h3>Can I take live payments today?</h3><p>Not yet. Melyqra Pay is in sandbox preview. You can explore the workspace and integrate against the Daraja sandbox, but live collections are not enabled.</p>\n        <h3>Does Melyqra hold my money?</h3><p>No. Collections are made to the Paybill or Till number you connect. Melyqra starts the payment, verifies the result and keeps the records.</p>\n        <h3>Which M-Pesa products are supported?</h3><p>Lipa na M-Pesa Online (STK Push) to Paybill and Buy Goods numbers. M-Pesa reversal execution is not enabled yet.</p>\n      </section>\n          <section class=\"seo-fallback-detail\">\n        <h2>How an M-Pesa STK Push payment moves through the system</h2>\n        <ol>\n          <li><strong>Connect your merchant number.</strong> Configure the Paybill or Buy Goods number your business already owns. Merchant settings stay scoped to the relevant workspace.</li>\n          <li><strong>Create a payment request.</strong> Your checkout asks Melyqra Pay to start an STK Push. The customer receives the M-Pesa prompt and approves it with their PIN.</li>\n          <li><strong>Verify the outcome.</strong> The callback is checked against the payment request. Pending results can be re-queried with Daraja before the payment is treated as successful.</li>\n          <li><strong>Update your system.</strong> The payment record and event history are updated, then a signed webhook can notify the application that initiated the payment.</li>\n        </ol>\n        <h2>Controls for developers and finance teams</h2>\n        <p>Melyqra Pay is designed around traceable payment events rather than treating a browser redirect or an unverified callback as proof of payment. The workspace includes scoped API keys, server-enforced team roles, an append-only event history, signed webhook delivery and retry handling. These controls help connected systems distinguish a pending request from a verified payment result.</p>\n        <ul>\n          <li>Idempotent payment-intent requests to help prevent duplicate checkout actions.</li>\n          <li>Callback validation and payment-status rechecks before success is recorded.</li>\n          <li>Signed webhook events for connected business applications.</li>\n          <li>Separate merchant workspaces, permissions and audit history.</li>\n        </ul>\n        <h2>Who can evaluate Melyqra Pay?</h2>\n        <p>Developers building online checkouts, booking systems, SaaS products and internal business applications can explore the sandbox workflow and assess how M-Pesa collections would connect to their systems. Melyqra Pay is currently a sandbox preview: live collections are not enabled, and Safaricom production access and credentials are required before a merchant can process real payments.</p>\n        <p>For a custom Safaricom Daraja implementation, see <a href=\"https://melyqratech.site/mpesa-integration-kenya\">M-Pesa integration services in Kenya</a>.</p>\n      </section>\n</main>";
const FALLBACK_CSS = "<style>\n      .seo-fallback{max-width:1120px;margin:0 auto;padding:28px 24px 64px;color:#17243a;font-family:Inter,system-ui,sans-serif;line-height:1.65}\n      .seo-fallback-head{display:flex;justify-content:space-between;align-items:center;gap:20px;padding:8px 0 32px}\n      .seo-fallback-head>a{font-weight:800;font-size:1.25rem;color:#10244c;text-decoration:none}\n      .seo-fallback-head nav{display:flex;gap:18px;flex-wrap:wrap}.seo-fallback a{color:#234f9a}\n      .seo-fallback-hero{max-width:820px;padding:34px 0 42px}.seo-kicker{font-size:.76rem;font-weight:800;letter-spacing:.12em;color:#a16b25}\n      .seo-fallback h1{font-size:clamp(2.4rem,6vw,4.3rem);line-height:1.06;letter-spacing:-.045em;margin:.7rem 0 1.2rem;color:#10244c}\n      .seo-fallback h2{font-size:1.25rem;color:#10244c}.seo-fallback-hero>p:not(.seo-kicker){font-size:1.08rem;max-width:740px}\n      .seo-preview{padding:12px 16px;border-left:3px solid #c58b3b;background:#fff8ec;font-size:.95rem!important}\n      .seo-primary,.seo-secondary{display:inline-block;margin:8px 10px 0 0;padding:11px 17px;border-radius:9px;text-decoration:none;font-weight:700}\n      .seo-primary{background:#153a77;color:#fff!important}.seo-secondary{border:1px solid #b8c5d8}\n      .seo-fallback-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;margin:24px 0 42px}\n      .seo-fallback-grid article{padding:20px;border:1px solid #dbe2ed;border-radius:14px;background:#fff}\n      .seo-fallback-grid p,.seo-fallback-faq p{color:#53627a}.seo-fallback-faq{max-width:820px;padding-top:14px}\n      .seo-fallback-faq h3{font-size:1rem;margin:22px 0 5px;color:#10244c}\n      @media(max-width:600px){.seo-fallback{padding:18px 18px 42px}.seo-fallback-head{align-items:flex-start}.seo-fallback-head nav{gap:10px;font-size:.9rem}}\n    </style>";
const STRUCTURED_DATA = "<script type=\"application/ld+json\">\n{\n  \"@context\": \"https://schema.org\",\n  \"@graph\": [\n    {\n      \"@type\": \"Organization\",\n      \"@id\": \"https://melyqratech.site/#organization\",\n      \"name\": \"Melyqra Tech\",\n      \"url\": \"https://melyqratech.site/\",\n      \"brand\": {\n        \"@type\": \"Brand\",\n        \"name\": \"Melyqra Pay\"\n      },\n      \"logo\": {\n        \"@type\": \"ImageObject\",\n        \"url\": \"https://melyqra.melyqratech.site/icons/icon-512.png\"\n      },\n      \"areaServed\": {\n        \"@type\": \"Country\",\n        \"name\": \"Kenya\"\n      }\n    },\n    {\n      \"@type\": \"WebSite\",\n      \"@id\": \"https://melyqra.melyqratech.site/#website\",\n      \"url\": \"https://melyqra.melyqratech.site/\",\n      \"name\": \"Melyqra Pay\",\n      \"inLanguage\": \"en-KE\",\n      \"publisher\": {\n        \"@id\": \"https://melyqratech.site/#organization\"\n      }\n    },\n    {\n      \"@type\": \"SoftwareApplication\",\n      \"name\": \"Melyqra Pay\",\n      \"applicationCategory\": \"BusinessApplication\",\n      \"operatingSystem\": \"Web\",\n      \"url\": \"https://melyqra.melyqratech.site/\",\n      \"description\": \"M-Pesa payment infrastructure for Kenyan businesses, including STK Push collections, Daraja verification and signed webhooks. Currently available as a sandbox preview.\",\n      \"publisher\": {\n        \"@id\": \"https://melyqratech.site/#organization\"\n      },\n      \"featureList\": [\n        \"M-Pesa STK Push collections in sandbox\",\n        \"Daraja payment callback verification\",\n        \"Payment-status rechecks\",\n        \"Signed webhook delivery\",\n        \"Merchant API keys and role-based access\",\n        \"Payment event history and reconciliation\"\n      ]\n    },\n    {\n      \"@type\": \"FAQPage\",\n      \"mainEntity\": [\n        {\n          \"@type\": \"Question\",\n          \"name\": \"Can I take live payments today?\",\n          \"acceptedAnswer\": {\n            \"@type\": \"Answer\",\n            \"text\": \"Not yet. Melyqra Pay is in sandbox preview. You can explore the workspace and integrate against the Daraja sandbox, but live collections are not enabled.\"\n          }\n        },\n        {\n          \"@type\": \"Question\",\n          \"name\": \"Does Melyqra hold my money?\",\n          \"acceptedAnswer\": {\n            \"@type\": \"Answer\",\n            \"text\": \"No. Collections are made to the Paybill or Till number you connect. Melyqra starts the payment, verifies the result and keeps the records.\"\n          }\n        },\n        {\n          \"@type\": \"Question\",\n          \"name\": \"Which M-Pesa products are supported?\",\n          \"acceptedAnswer\": {\n            \"@type\": \"Answer\",\n            \"text\": \"Lipa na M-Pesa Online (STK Push) to Paybill and Buy Goods numbers. M-Pesa reversal execution is not enabled yet.\"\n          }\n        }\n      ]\n    }\n  ]\n}\n    </script>";
const INDEXNOW_KEY = "b050eaf5099644ee98df14fa194bca04";
const ROBOTS = "User-agent: *\nAllow: /\n\nSitemap: https://melyqra.melyqratech.site/sitemap.xml\n";
const SITE = "https://melyqra.melyqratech.site";
// Public, indexable SPA pages with their own title/description/canonical.
// Keep in sync with src/App.tsx and public/sitemap.xml.
const PRIVACY_FALLBACK = `<main class="seo-fallback seo-document" aria-label="Melyqra Pay privacy policy">
  <header class="seo-fallback-head"><a href="/" aria-label="Melyqra Pay home">Melyqra Pay</a><nav aria-label="Account"><a href="/sign-in">Sign in</a><a href="/support">Support</a></nav></header>
  <section class="seo-fallback-hero"><p class="seo-kicker">LEGAL · DATA PROTECTION · KENYA</p><h1>Privacy policy</h1><p>Last updated: November 2026. This policy explains what personal data Melyqra Pay collects, why it is used, who it is shared with and the choices available to you. It describes the merchant dashboard and API as they operate today.</p></section>
  <section><h2>Who we are and our role</h2><p>Melyqra Pay is a product of Melyqra Tech, based in Nairobi, Kenya. It helps businesses start M-Pesa STK Push payments to their own Paybill or Till number, verify payment outcomes and keep transaction records. For merchant account holders and team members, Melyqra Tech acts as a data controller. For customer payment details processed on behalf of a merchant, the merchant is the controller and Melyqra Pay acts as a data processor.</p><p>If you paid a business using Melyqra Pay, contact that business first about your payment information. We will assist the merchant with a data request where appropriate.</p></section>
  <section><h2>Information we collect</h2><p>Account information includes your email address, authentication details, sign-in times and session information. If you choose GitHub sign-in, we receive the profile details GitHub shares with us. Workspace information includes business names, team members, roles, invitations, API-key metadata, merchant shortcodes, account references and encrypted Daraja or webhook credentials. API keys are stored as one-way hashes; sensitive credentials are encrypted before storage.</p><p>Payment records can include a customer's phone number, amount, merchant reference, receipt number, result codes and callback data returned by Safaricom. We do not collect M-Pesa PINs and do not process card details. Support emails and technical error reports may also be retained so we can resolve issues. Error reports are filtered to remove credentials and tokens.</p><p>Cookie-free analytics may record page paths without query strings, referring sites, campaign tags, device type and a random identifier limited to the current browser tab. Analytics are not linked to your account. We do not use advertising trackers or sell personal data. Where your browser sends Do Not Track or Global Privacy Control, analytics are not recorded.</p></section>
  <section><h2>How information is used</h2><p>We use information to provide sign-in, merchant workspaces, payment initiation and verification, webhook delivery, refunds, settlements, customer support and account emails. We also use relevant technical information to secure the service, prevent abuse, maintain audit records, diagnose errors and meet legal record-keeping duties. Our legal bases include performance of a contract, legitimate interests and compliance with legal obligations under applicable law.</p></section>
  <section><h2>Service providers and international transfers</h2><p>We use Supabase for database, authentication and server functions; Cloudflare for hosting, delivery and security; Resend for account and invitation email; Safaricom Daraja to initiate and confirm M-Pesa payments; and GitHub where you choose GitHub sign-in or use published developer documentation. These providers process information for the purposes described in this policy. Our primary database is hosted in Ireland and some providers operate in the United States or across a global network. We use appropriate safeguards for international transfers as required by the Kenya Data Protection Act, 2019.</p><p>Payment events may also be sent to the webhook destination you configure. We may disclose information where required by Kenyan law or a valid legal order.</p></section>
  <section><h2>Retention and security</h2><p>Account data is kept while the account exists. Payment records may be retained for at least five years to support applicable tax and transaction-record obligations. Analytics are retained for up to 13 months and error reports for up to 90 days. Backups are overwritten on a rolling schedule, so deleted information may remain in a backup for a limited period.</p><p>Traffic uses HTTPS. Secrets are encrypted at rest, API keys are hashed, server-side permissions are checked for each request, and team roles restrict access. No system is perfectly secure; where a personal-data breach requires notification, we will follow the applicable legal process.</p></section>
  <section><h2>Your rights under Kenyan data protection law</h2><p>Subject to applicable law, you may request access to, correction of or deletion of personal data, object to processing, or request a portable copy. Account holders can delete their account from Settings. For other requests, email <a href="mailto:noreplympay@melyqratech.site?subject=Data%20protection%20request">noreplympay@melyqratech.site</a> from the email address associated with the account. You may also contact the Office of the Data Protection Commissioner at <a href="https://www.odpc.go.ke" target="_blank" rel="noopener noreferrer">odpc.go.ke</a>.</p><p>Melyqra Pay is a business service and is not intended for people under 18. We may update this policy when our service or legal requirements change. Material updates will be reflected on this page and, where appropriate, communicated to account holders.</p></section>
  <p><a href="/terms">Read the terms of service</a> or <a href="/support">contact support</a>.</p>
</main>`;
const TERMS_FALLBACK = `<main class="seo-fallback seo-document" aria-label="Melyqra Pay terms of service">
  <header class="seo-fallback-head"><a href="/" aria-label="Melyqra Pay home">Melyqra Pay</a><nav aria-label="Account"><a href="/sign-in">Sign in</a><a href="/support">Support</a></nav></header>
  <section class="seo-fallback-hero"><p class="seo-kicker">LEGAL · MERCHANT SERVICE · KENYA</p><h1>Terms of service</h1><p>Last updated: November 2026. These terms govern your use of Melyqra Pay, a merchant dashboard and API provided by Melyqra Tech. If you use the service for a business, you confirm that you are authorised to accept these terms for that business.</p></section>
  <section><h2>1. Sandbox preview</h2><p>Melyqra Pay is currently a sandbox preview. Live M-Pesa collections are not enabled. Features may change during the preview and the service is provided without an uptime commitment. We will update these terms before live payment processing is offered.</p></section>
  <section><h2>2. What the service does</h2><p>Melyqra Pay starts M-Pesa STK Push requests to the Paybill or Till number you connect, verifies payment outcomes with Safaricom and records the results. Customer payments are sent by M-Pesa directly to your shortcode. Melyqra Tech does not hold, receive or move your money and is not a bank or payment institution. Safaricom PLC operates M-Pesa and its own terms apply to your M-Pesa and Daraja accounts.</p></section>
  <section><h2>3. Your account and merchant responsibilities</h2><p>You must be at least 18, provide accurate information and keep your password, API keys, Daraja credentials and webhook secrets confidential. You are responsible for activity in your workspace, including actions by team members you invite. Connect only shortcodes and credentials you own or are authorised to use. Follow the laws that apply to your business, including consumer protection, tax and anti-money-laundering requirements.</p><p>You are responsible for having a lawful basis to use customer phone numbers, explaining your data practices to customers, displaying clear prices, maintaining your own refund policy and providing customers with a way to contact you. Treat a payment as complete only after the dashboard or a verified payment event confirms its status.</p></section>
  <section><h2>4. Acceptable use</h2><p>You must not use Melyqra Pay to commit fraud, launder money, sell illegal goods or services, send payment prompts to people who have not asked to pay you, test against phone numbers without the owner's consent, bypass rate limits, attack the service, access another merchant's data or resell or white-label the service without written permission. We may investigate misuse and restrict access where necessary to protect users or comply with law.</p></section>
  <section><h2>5. Fees and Safaricom charges</h2><p>Melyqra Pay is free during the sandbox preview. We will give at least 30 days' notice by email before introducing Melyqra service fees, and you may close your account before they apply. Safaricom's own M-Pesa charges are separate and are not set by Melyqra Tech.</p></section>
  <section><h2>6. Suspension, termination and data</h2><p>You may stop using the service and delete your account from Settings. We may suspend or close a workspace that breaches these terms, creates a security or legal risk, or must be restricted by law. Where reasonable, we will notify you and explain the reason. After closure, information is retained or deleted as described in the <a href="/privacy">privacy policy</a>; payment records may be retained where legal record-keeping duties apply.</p></section>
  <section><h2>7. Software, availability and liability</h2><p>You retain ownership of the business data you submit. You grant us permission to process it only to provide and secure the service. Melyqra Tech owns the Melyqra Pay software, brand and documentation. M-Pesa is a trademark of Safaricom PLC; Melyqra Pay is not affiliated with Safaricom.</p><p>We work to keep the service reliable but do not guarantee uninterrupted or error-free availability during the preview. To the extent permitted by law, the service is provided as available and we are not responsible for indirect or consequential loss arising from preview use. Nothing in these terms limits rights or liabilities that cannot lawfully be excluded.</p></section>
  <section><h2>8. Changes and contact</h2><p>We may update these terms as the product changes. Material updates will be posted here and, where appropriate, sent to account holders. Questions about these terms can be sent to <a href="mailto:noreplympay@melyqratech.site?subject=Terms%20question">noreplympay@melyqratech.site</a>. Please include your workspace name and a clear description of the issue, but never send passwords, API keys, Daraja passkeys, webhook secrets or M-Pesa PINs.</p></section>
  <p><a href="/privacy">Read the privacy policy</a> or <a href="/support">contact support</a>.</p>
</main>`;
const SUPPORT_FALLBACK = `<main class="seo-fallback seo-document" aria-label="Melyqra Pay support">
  <header class="seo-fallback-head"><a href="/" aria-label="Melyqra Pay home">Melyqra Pay</a><nav aria-label="Account"><a href="/sign-in">Sign in</a><a href="/sign-up">Create account</a></nav></header>
  <section class="seo-fallback-hero"><p class="seo-kicker">HELP · MERCHANT SUPPORT · NAIROBI, KENYA</p><h1>Melyqra Pay support</h1><p>Need help with your Melyqra Pay merchant workspace, M-Pesa sandbox payments, account access or API integration? Our support team is based in Nairobi. Email us at <a href="mailto:noreplympay@melyqratech.site?subject=Support%20request">noreplympay@melyqratech.site</a>. We aim to reply within two working days, Monday to Friday, East Africa Time.</p></section>
  <section><h2>What to include in a support request</h2><p>To help us investigate quickly, include the email address on your account, your workspace name, the payment ID shown in Transactions or the approximate time of the event, and a screenshot of any error message. Do not include confidential credentials or customer information that is not needed to resolve the issue.</p></section>
  <section><h2>Keep your payment credentials safe</h2><p>Never email your password, API keys, Daraja passkey, webhook signing secret or M-Pesa PIN. Our team will never ask you to send these details. If you believe a credential has been exposed, revoke or rotate it from the relevant provider or workspace settings and contact support with the time and context of the incident.</p></section>
  <section><h2>Common Melyqra Pay questions</h2><h3>Can I process live M-Pesa payments?</h3><p>Melyqra Pay is currently a sandbox preview. Live collections are not enabled. You can explore the merchant workspace and test eligible flows against the Daraja sandbox.</p><h3>Why is a payment still pending?</h3><p>A payment may remain pending while the STK Push request is awaiting a customer response or a final callback. Check the payment record and verified status before treating it as paid. Do not rely only on a browser redirect or an unverified message.</p><h3>Where does the money settle?</h3><p>In the intended merchant flow, the M-Pesa collection is directed to the Paybill or Till number configured by the merchant. Melyqra Pay does not hold merchant funds.</p></section>
  <section><h2>Self-service and developer resources</h2><ul><li><a href="/forgot-password">Reset your password</a> if you cannot sign in.</li><li><a href="/sign-in">Sign in to your merchant dashboard</a>.</li><li><a href="https://github.com/blue-sagan/melyqra/blob/main/docs/api.md" target="_blank" rel="noopener noreferrer">Read the API and hosted checkout guide</a>.</li><li>Review the <a href="/privacy">privacy policy</a> and <a href="/terms">terms of service</a>.</li></ul></section>
  <section><h2>Report a security issue</h2><p>Email <a href="mailto:noreplympay@melyqratech.site?subject=Security%20report">noreplympay@melyqratech.site</a> with “Security report” in the subject and include steps to reproduce. Please allow us a reasonable time to investigate and fix the issue before sharing it publicly. Do not access another user's data while testing.</p></section>
</main>`;
const PUBLIC_PAGES = {
  "/privacy": { title: "Privacy policy | Melyqra Pay", description: "How Melyqra Pay collects, uses, shares and protects personal data, and how to exercise your rights under the Kenya Data Protection Act, 2019.", fallback: PRIVACY_FALLBACK },
  "/terms": { title: "Terms of service | Melyqra Pay", description: "The terms that apply when you use Melyqra Pay, the M-Pesa merchant dashboard and API for Kenyan businesses.", fallback: TERMS_FALLBACK },
  "/support": { title: "Support | Melyqra Pay", description: "Get help with Melyqra Pay: contact support, reset your password, fix sign-in problems and find the API and checkout guide.", fallback: SUPPORT_FALLBACK },
};
const SITEMAP = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n  <url><loc>" + SITE + "/</loc></url>\n" +
  Object.keys(PUBLIC_PAGES).map((path) => "  <url><loc>" + SITE + path + "</loc></url>\n").join("") + "</urlset>\n";
// Every client-side route the app knows. Anything else (without a file
// extension) is served the app shell with a real 404 status.
const SPA_EXACT_ROUTES = new Set(["/", "/sign-in", "/sign-up", "/forgot-password", "/reset-password", "/auth/callback", "/app", "/contact", "/account-deleted", ...Object.keys(PUBLIC_PAGES)]);
function isKnownRoute(path) {
  return SPA_EXACT_ROUTES.has(path) || path.startsWith("/app/") || path.startsWith("/checkout/");
}
function upsertHead(html, pattern, tag) {
  return pattern.test(html) ? html.replace(pattern, tag) : html.replace("</head>", tag + "</head>");
}
function escapeAttr(value) {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
async function publicPageResponse(response, page, path, method) {
  if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) return response;
  let html = await response.text();
  const url = SITE + path;
  html = upsertHead(html, /<title>[\s\S]*?<\/title>/i, "<title>" + escapeAttr(page.title) + "</title>");
  html = upsertHead(html, /<meta\s+name=["']description["'][^>]*>/i, '<meta name="description" content="' + escapeAttr(page.description) + '" />');
  html = upsertHead(html, /<link\b(?=[^>]*rel=["']canonical["'])[^>]*>/i, '<link rel="canonical" href="' + url + '" />');
  html = html.replace(/<meta\s+property=["']og:url["'][^>]*>/i, '<meta property="og:url" content="' + url + '" />');
  html = html.replace(/<meta\s+property=["']og:title["'][^>]*>/i, '<meta property="og:title" content="' + escapeAttr(page.title) + '" />');
  html = html.replace(/<meta\s+property=["']og:description["'][^>]*>/i, '<meta property="og:description" content="' + escapeAttr(page.description) + '" />');
  // Replace the homepage's fallback with route-specific crawlable content.
  html = html.replace(/<main class="seo-fallback"[\s\S]*?<\/main>/i, "");
  html = html.replace(/<script type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/i, "");
  if (page.fallback) {
    html = html.replace(/<div id=["']root["']>\s*<\/div>/i, '<div id="root">' + page.fallback + '</div>');
  }
  const schema = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    "name": page.title,
    "description": page.description,
    "url": url,
    "inLanguage": "en-KE",
    "isPartOf": { "@id": SITE + "/#website" }
  };
  const schemaTag = '<script type="application/ld+json">' + JSON.stringify(schema).replace(/</g, "\\u003c") + '</script>';
  html = html.replace("</head>", schemaTag + "</head>");
  return htmlResponse(response, html, method);
}
async function notFoundResponse(response, method) {
  const marked = await noindexResponse(response, method);
  const body = method === "HEAD" ? null : (await marked.text()).replace(/<main class="seo-fallback"[\s\S]*?<\/main>/i, "");
  return new Response(body, { status: 404, statusText: "Not Found", headers: marked.headers });
}
function plain(body, type, method) {
  return new Response(method === "HEAD" ? null : body, {status:200,headers:{"Content-Type":type,"Cache-Control":"public, max-age=600","X-Content-Type-Options":"nosniff"}});
}
function htmlResponse(response, html, method) {
  const headers = new Headers(response.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=300");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.delete("Content-Length");
  headers.delete("ETag");
  return new Response(method === "HEAD" ? null : html, {status:response.status,statusText:response.statusText,headers});
}
const NOINDEX_EXACT_PATHS = new Set([
  "/sign-in", "/sign-up", "/forgot-password", "/reset-password",
  "/auth/callback", "/app", "/checkout", "/account-deleted", "/contact"
]);
function isNoindexPath(pathname) {
  const path = pathname.replace(/\/+$/, "") || "/";
  return NOINDEX_EXACT_PATHS.has(path) || path.startsWith("/app/") || path.startsWith("/checkout/");
}
async function noindexResponse(response, method) {
  const headers = new Headers(response.headers);
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("Cache-Control", "private, no-store");
  headers.delete("Content-Length");
  headers.delete("ETag");
  if (method === "HEAD" || !headers.get("Content-Type")?.includes("text/html")) {
    return new Response(method === "HEAD" ? null : response.body, {
      status: response.status, statusText: response.statusText, headers
    });
  }
  let html = await response.text();
  const robots = '<meta name="robots" content="noindex, nofollow" />';
  if (/<meta\s+name=["']robots["'][^>]*>/i.test(html)) {
    html = html.replace(/<meta\s+name=["']robots["'][^>]*>/i, robots);
  } else {
    html = html.replace("</head>", robots + "</head>");
  }
  html = html.replace(/<link\b(?=[^>]*rel=["']canonical["'])[^>]*>/i, "");
  return new Response(html, {
    status: response.status, statusText: response.statusText, headers
  });
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== "GET" && request.method !== "HEAD") return env.ASSETS.fetch(request);
    if (url.pathname === `/${INDEXNOW_KEY}.txt`) return plain(INDEXNOW_KEY, "text/plain; charset=utf-8", request.method);
    if (url.pathname === "/robots.txt") return plain(ROBOTS, "text/plain; charset=utf-8", request.method);
    if (url.pathname === "/sitemap.xml") return plain(SITEMAP, "application/xml; charset=utf-8", request.method);
    if (isNoindexPath(url.pathname)) {
      const response = await env.ASSETS.fetch(request);
      return noindexResponse(response, request.method);
    }
    const routePath = url.pathname.replace(/\/+$/, "") || "/";
    if (Object.prototype.hasOwnProperty.call(PUBLIC_PAGES, routePath)) {
      const response = await env.ASSETS.fetch(request);
      return publicPageResponse(response, PUBLIC_PAGES[routePath], routePath, request.method);
    }
    if (url.pathname !== "/") {
      const response = await env.ASSETS.fetch(request);
      // Unknown app routes get the SPA shell (which renders the helpful 404
      // page) with a real 404 status, so search engines drop them. Real files
      // (anything with an extension, e.g. /offline.html) pass through.
      const isHtml = response.headers.get("content-type")?.includes("text/html");
      if (isHtml && response.ok && !isKnownRoute(routePath) && !/\.[a-z0-9]+$/i.test(routePath)) return notFoundResponse(response, request.method);
      return response;
    }
    const response = await env.ASSETS.fetch(request);
    if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) return response;
    let html = await response.text();
    html = html.replace(/<title>[\s\S]*?<\/title>/i, "<title>Melyqra Pay | M-Pesa Payment Gateway for Kenya</title>");
    html = html.replace(/<meta\s+name=["']description["'][^>]*>/i, '<meta name="description" content="Melyqra Pay helps Kenyan businesses integrate M-Pesa STK Push, Daraja payment verification and signed webhooks in one merchant workspace." />');
    if (/name=["']robots["']/i.test(html)) html = html.replace(/<meta\s+name=["']robots["'][^>]*>/i, '<meta name="robots" content="index, follow" />');
    else html = html.replace("</head>", '<meta name="robots" content="index, follow" /></head>');
    html = html.replace(/<meta\s+property=["']og:title["'][^>]*>/i, '<meta property="og:title" content="Melyqra Pay | M-Pesa payments for Kenyan businesses" />');
    html = html.replace(/<meta\s+property=["']og:description["'][^>]*>/i, '<meta property="og:description" content="STK Push collections, Daraja-verified payment status and signed webhooks for Kenyan businesses. Explore the sandbox preview." />');
    html = html.replace(/<meta\s+name=["']twitter:title["'][^>]*>/i, '<meta name="twitter:title" content="Melyqra Pay | M-Pesa payments for Kenyan businesses" />');
    html = html.replace(/<meta\s+name=["']twitter:description["'][^>]*>/i, '<meta name="twitter:description" content="STK Push collections, Daraja-verified payment status and signed webhooks for Kenyan businesses. Explore the sandbox preview." />');
    if (html.includes('class="seo-fallback"')) {
      html = html.replace(/<main class="seo-fallback"[\s\S]*?<\/main>/i, FALLBACK);
    } else {
      html = html.replace(/<div id=["']root["']>\s*<\/div>/i, '<div id="root">' + FALLBACK + '</div>');
    }
    if (!html.includes('.seo-fallback{')) html = html.replace("</head>", FALLBACK_CSS + "</head>");
    if (html.includes('<script type="application/ld+json">')) {
      html = html.replace(/<script type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/i, STRUCTURED_DATA);
    } else {
      html = html.replace("</head>", STRUCTURED_DATA + "</head>");
    }
    return htmlResponse(response, html, request.method);
  }
};
