const FALLBACK = "<main class=\"seo-fallback\" aria-label=\"Melyqra Pay product information\">\n      <header class=\"seo-fallback-head\"><a href=\"/\" aria-label=\"Melyqra Pay home\">Melyqra Pay</a><nav aria-label=\"Account\"><a href=\"/sign-in\">Sign in</a><a href=\"/sign-up\">Create account</a></nav></header>\n      <section class=\"seo-fallback-hero\">\n        <p class=\"seo-kicker\">M-PESA PAYMENT INFRASTRUCTURE · KENYA</p>\n        <h1>M-Pesa payments for Kenyan businesses, with a ledger you can trust.</h1>\n        <p>Melyqra Pay helps businesses connect their own Paybill or Buy Goods number, start STK Push collections, verify payment outcomes against Daraja and send signed webhook events to their systems.</p>\n        <p class=\"seo-preview\">Sandbox preview: explore the merchant workspace and test the Daraja sandbox. Live payments are not available yet.</p>\n        <p><a class=\"seo-primary\" href=\"/sign-up\">Create a merchant account</a> <a class=\"seo-secondary\" href=\"/sign-in\">Sign in</a></p>\n      </section>\n      <section class=\"seo-fallback-grid\" aria-label=\"Melyqra Pay capabilities\">\n        <article><h2>STK Push collections</h2><p>Start Lipa na M-Pesa Online prompts using the merchant's own Paybill or Buy Goods number.</p></article>\n        <article><h2>Verified payment status</h2><p>Match callbacks and re-query Daraja before a payment is treated as paid.</p></article>\n        <article><h2>Signed webhooks</h2><p>Deliver HMAC-SHA256 signed events with timestamps and retry handling for connected systems.</p></article>\n        <article><h2>Merchant controls</h2><p>Use server-enforced team roles, API keys and an audit trail for privileged actions.</p></article>\n      </section>\n      <section class=\"seo-fallback-faq\">\n        <h2>Frequently asked questions</h2>\n        <h3>Can I take live payments today?</h3><p>Not yet. Melyqra Pay is in sandbox preview. You can explore the workspace and integrate against the Daraja sandbox, but live collections are not enabled.</p>\n        <h3>Does Melyqra hold my money?</h3><p>No. Collections are made to the Paybill or Till number you connect. Melyqra starts the payment, verifies the result and keeps the records.</p>\n        <h3>Which M-Pesa products are supported?</h3><p>Lipa na M-Pesa Online (STK Push) to Paybill and Buy Goods numbers. M-Pesa reversal execution is not enabled yet.</p>\n      </section>\n          <section class=\"seo-fallback-detail\">\n        <h2>How an M-Pesa STK Push payment moves through the system</h2>\n        <ol>\n          <li><strong>Connect your merchant number.</strong> Configure the Paybill or Buy Goods number your business already owns. Merchant settings stay scoped to the relevant workspace.</li>\n          <li><strong>Create a payment request.</strong> Your checkout asks Melyqra Pay to start an STK Push. The customer receives the M-Pesa prompt and approves it with their PIN.</li>\n          <li><strong>Verify the outcome.</strong> The callback is checked against the payment request. Pending results can be re-queried with Daraja before the payment is treated as successful.</li>\n          <li><strong>Update your system.</strong> The payment record and event history are updated, then a signed webhook can notify the application that initiated the payment.</li>\n        </ol>\n        <h2>Controls for developers and finance teams</h2>\n        <p>Melyqra Pay is designed around traceable payment events rather than treating a browser redirect or an unverified callback as proof of payment. The workspace includes scoped API keys, server-enforced team roles, an append-only event history, signed webhook delivery and retry handling. These controls help connected systems distinguish a pending request from a verified payment result.</p>\n        <ul>\n          <li>Idempotent payment-intent requests to help prevent duplicate checkout actions.</li>\n          <li>Callback validation and payment-status rechecks before success is recorded.</li>\n          <li>Signed webhook events for connected business applications.</li>\n          <li>Separate merchant workspaces, permissions and audit history.</li>\n        </ul>\n        <h2>Who can evaluate Melyqra Pay?</h2>\n        <p>Developers building online checkouts, booking systems, SaaS products and internal business applications can explore the sandbox workflow and assess how M-Pesa collections would connect to their systems. Melyqra Pay is currently a sandbox preview: live collections are not enabled, and Safaricom production access and credentials are required before a merchant can process real payments.</p>\n        <p>For a custom Safaricom Daraja implementation, see <a href=\"https://melyqratech.site/mpesa-integration-kenya\">M-Pesa integration services in Kenya</a>.</p>\n      </section>\n</main>";
const FALLBACK_CSS = "<style>\n      .seo-fallback{max-width:1120px;margin:0 auto;padding:28px 24px 64px;color:#17243a;font-family:Inter,system-ui,sans-serif;line-height:1.65}\n      .seo-fallback-head{display:flex;justify-content:space-between;align-items:center;gap:20px;padding:8px 0 32px}\n      .seo-fallback-head>a{font-weight:800;font-size:1.25rem;color:#10244c;text-decoration:none}\n      .seo-fallback-head nav{display:flex;gap:18px;flex-wrap:wrap}.seo-fallback a{color:#234f9a}\n      .seo-fallback-hero{max-width:820px;padding:34px 0 42px}.seo-kicker{font-size:.76rem;font-weight:800;letter-spacing:.12em;color:#a16b25}\n      .seo-fallback h1{font-size:clamp(2.4rem,6vw,4.3rem);line-height:1.06;letter-spacing:-.045em;margin:.7rem 0 1.2rem;color:#10244c}\n      .seo-fallback h2{font-size:1.25rem;color:#10244c}.seo-fallback-hero>p:not(.seo-kicker){font-size:1.08rem;max-width:740px}\n      .seo-preview{padding:12px 16px;border-left:3px solid #c58b3b;background:#fff8ec;font-size:.95rem!important}\n      .seo-primary,.seo-secondary{display:inline-block;margin:8px 10px 0 0;padding:11px 17px;border-radius:9px;text-decoration:none;font-weight:700}\n      .seo-primary{background:#153a77;color:#fff!important}.seo-secondary{border:1px solid #b8c5d8}\n      .seo-fallback-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;margin:24px 0 42px}\n      .seo-fallback-grid article{padding:20px;border:1px solid #dbe2ed;border-radius:14px;background:#fff}\n      .seo-fallback-grid p,.seo-fallback-faq p{color:#53627a}.seo-fallback-faq{max-width:820px;padding-top:14px}\n      .seo-fallback-faq h3{font-size:1rem;margin:22px 0 5px;color:#10244c}\n      @media(max-width:600px){.seo-fallback{padding:18px 18px 42px}.seo-fallback-head{align-items:flex-start}.seo-fallback-head nav{gap:10px;font-size:.9rem}}\n    </style>";
const STRUCTURED_DATA = "<script type=\"application/ld+json\">\n{\n  \"@context\": \"https://schema.org\",\n  \"@graph\": [\n    {\n      \"@type\": \"Organization\",\n      \"@id\": \"https://melyqratech.site/#organization\",\n      \"name\": \"Melyqra Tech\",\n      \"url\": \"https://melyqratech.site/\",\n      \"brand\": {\n        \"@type\": \"Brand\",\n        \"name\": \"Melyqra Pay\"\n      },\n      \"logo\": {\n        \"@type\": \"ImageObject\",\n        \"url\": \"https://melyqra.melyqratech.site/icons/icon-512.png\"\n      },\n      \"areaServed\": {\n        \"@type\": \"Country\",\n        \"name\": \"Kenya\"\n      }\n    },\n    {\n      \"@type\": \"WebSite\",\n      \"@id\": \"https://melyqra.melyqratech.site/#website\",\n      \"url\": \"https://melyqra.melyqratech.site/\",\n      \"name\": \"Melyqra Pay\",\n      \"inLanguage\": \"en-KE\",\n      \"publisher\": {\n        \"@id\": \"https://melyqratech.site/#organization\"\n      }\n    },\n    {\n      \"@type\": \"SoftwareApplication\",\n      \"name\": \"Melyqra Pay\",\n      \"applicationCategory\": \"BusinessApplication\",\n      \"operatingSystem\": \"Web\",\n      \"url\": \"https://melyqra.melyqratech.site/\",\n      \"description\": \"M-Pesa payment infrastructure for Kenyan businesses, including STK Push collections, Daraja verification and signed webhooks. Currently available as a sandbox preview.\",\n      \"publisher\": {\n        \"@id\": \"https://melyqratech.site/#organization\"\n      },\n      \"featureList\": [\n        \"M-Pesa STK Push collections in sandbox\",\n        \"Daraja payment callback verification\",\n        \"Payment-status rechecks\",\n        \"Signed webhook delivery\",\n        \"Merchant API keys and role-based access\",\n        \"Payment event history and reconciliation\"\n      ]\n    },\n    {\n      \"@type\": \"FAQPage\",\n      \"mainEntity\": [\n        {\n          \"@type\": \"Question\",\n          \"name\": \"Can I take live payments today?\",\n          \"acceptedAnswer\": {\n            \"@type\": \"Answer\",\n            \"text\": \"Not yet. Melyqra Pay is in sandbox preview. You can explore the workspace and integrate against the Daraja sandbox, but live collections are not enabled.\"\n          }\n        },\n        {\n          \"@type\": \"Question\",\n          \"name\": \"Does Melyqra hold my money?\",\n          \"acceptedAnswer\": {\n            \"@type\": \"Answer\",\n            \"text\": \"No. Collections are made to the Paybill or Till number you connect. Melyqra starts the payment, verifies the result and keeps the records.\"\n          }\n        },\n        {\n          \"@type\": \"Question\",\n          \"name\": \"Which M-Pesa products are supported?\",\n          \"acceptedAnswer\": {\n            \"@type\": \"Answer\",\n            \"text\": \"Lipa na M-Pesa Online (STK Push) to Paybill and Buy Goods numbers. M-Pesa reversal execution is not enabled yet.\"\n          }\n        }\n      ]\n    }\n  ]\n}\n    </script>";
const INDEXNOW_KEY = "b050eaf5099644ee98df14fa194bca04";
const ROBOTS = "User-agent: *\nAllow: /\n\nSitemap: https://melyqra.melyqratech.site/sitemap.xml\n";
const SITE = "https://melyqra.melyqratech.site";
// Public, indexable SPA pages with their own title/description/canonical.
// Keep in sync with src/App.tsx and public/sitemap.xml.
const PUBLIC_PAGES = {
  "/privacy": { title: "Privacy policy | Melyqra Pay", description: "How Melyqra Pay collects, uses, shares and protects personal data, and how to exercise your rights under the Kenya Data Protection Act, 2019." },
  "/terms": { title: "Terms of service | Melyqra Pay", description: "The terms that apply when you use Melyqra Pay, the M-Pesa merchant dashboard and API for Kenyan businesses." },
  "/support": { title: "Support | Melyqra Pay", description: "Get help with Melyqra Pay: contact support, reset your password, fix sign-in problems and find the API and checkout guide." },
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
  // The landing-page fallback content and FAQ schema belong to "/" only.
  html = html.replace(/<main class="seo-fallback"[\s\S]*?<\/main>/i, "");
  html = html.replace(/<script type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/i, "");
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
