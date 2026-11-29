const FALLBACK = "<main class=\"seo-fallback\" aria-label=\"Melyqra Pay product information\">\n      <header class=\"seo-fallback-head\"><a href=\"/\" aria-label=\"Melyqra Pay home\">Melyqra Pay</a><nav aria-label=\"Account\"><a href=\"/sign-in\">Sign in</a><a href=\"/sign-up\">Create account</a></nav></header>\n      <section class=\"seo-fallback-hero\">\n        <p class=\"seo-kicker\">M-PESA PAYMENT INFRASTRUCTURE · KENYA</p>\n        <h1>M-Pesa payments for Kenyan businesses, with a ledger you can trust.</h1>\n        <p>Melyqra Pay helps businesses connect their own Paybill or Buy Goods number, start STK Push collections, verify payment outcomes against Daraja and send signed webhook events to their systems.</p>\n        <p class=\"seo-preview\">Sandbox preview: explore the merchant workspace and test the Daraja sandbox. Live payments are not available yet.</p>\n        <p><a class=\"seo-primary\" href=\"/sign-up\">Create a merchant account</a> <a class=\"seo-secondary\" href=\"/sign-in\">Sign in</a></p>\n      </section>\n      <section class=\"seo-fallback-grid\" aria-label=\"Melyqra Pay capabilities\">\n        <article><h2>STK Push collections</h2><p>Start Lipa na M-Pesa Online prompts using the merchant's own Paybill or Buy Goods number.</p></article>\n        <article><h2>Verified payment status</h2><p>Match callbacks and re-query Daraja before a payment is treated as paid.</p></article>\n        <article><h2>Signed webhooks</h2><p>Deliver HMAC-SHA256 signed events with timestamps and retry handling for connected systems.</p></article>\n        <article><h2>Merchant controls</h2><p>Use server-enforced team roles, API keys and an audit trail for privileged actions.</p></article>\n      </section>\n      <section class=\"seo-fallback-faq\">\n        <h2>Frequently asked questions</h2>\n        <h3>Can I take live payments today?</h3><p>Not yet. Melyqra Pay is in sandbox preview. You can explore the workspace and integrate against the Daraja sandbox, but live collections are not enabled.</p>\n        <h3>Does Melyqra hold my money?</h3><p>No. Collections are made to the Paybill or Till number you connect. Melyqra starts the payment, verifies the result and keeps the records.</p>\n        <h3>Which M-Pesa products are supported?</h3><p>Lipa na M-Pesa Online (STK Push) to Paybill and Buy Goods numbers. M-Pesa reversal execution is not enabled yet.</p>\n      </section>\n    </main>";
const FALLBACK_CSS = "<style>\n      .seo-fallback{max-width:1120px;margin:0 auto;padding:28px 24px 64px;color:#17243a;font-family:Inter,system-ui,sans-serif;line-height:1.65}\n      .seo-fallback-head{display:flex;justify-content:space-between;align-items:center;gap:20px;padding:8px 0 32px}\n      .seo-fallback-head>a{font-weight:800;font-size:1.25rem;color:#10244c;text-decoration:none}\n      .seo-fallback-head nav{display:flex;gap:18px;flex-wrap:wrap}.seo-fallback a{color:#234f9a}\n      .seo-fallback-hero{max-width:820px;padding:34px 0 42px}.seo-kicker{font-size:.76rem;font-weight:800;letter-spacing:.12em;color:#a16b25}\n      .seo-fallback h1{font-size:clamp(2.4rem,6vw,4.3rem);line-height:1.06;letter-spacing:-.045em;margin:.7rem 0 1.2rem;color:#10244c}\n      .seo-fallback h2{font-size:1.25rem;color:#10244c}.seo-fallback-hero>p:not(.seo-kicker){font-size:1.08rem;max-width:740px}\n      .seo-preview{padding:12px 16px;border-left:3px solid #c58b3b;background:#fff8ec;font-size:.95rem!important}\n      .seo-primary,.seo-secondary{display:inline-block;margin:8px 10px 0 0;padding:11px 17px;border-radius:9px;text-decoration:none;font-weight:700}\n      .seo-primary{background:#153a77;color:#fff!important}.seo-secondary{border:1px solid #b8c5d8}\n      .seo-fallback-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;margin:24px 0 42px}\n      .seo-fallback-grid article{padding:20px;border:1px solid #dbe2ed;border-radius:14px;background:#fff}\n      .seo-fallback-grid p,.seo-fallback-faq p{color:#53627a}.seo-fallback-faq{max-width:820px;padding-top:14px}\n      .seo-fallback-faq h3{font-size:1rem;margin:22px 0 5px;color:#10244c}\n      @media(max-width:600px){.seo-fallback{padding:18px 18px 42px}.seo-fallback-head{align-items:flex-start}.seo-fallback-head nav{gap:10px;font-size:.9rem}}\n    </style>";
const STRUCTURED_DATA = "<script type=\"application/ld+json\">\n    {\n      \"@context\": \"https://schema.org\",\n      \"@graph\": [\n        {\n          \"@type\": \"SoftwareApplication\",\n          \"name\": \"Melyqra Pay\",\n          \"applicationCategory\": \"BusinessApplication\",\n          \"operatingSystem\": \"Web\",\n          \"url\": \"https://melyqra.melyqratech.site/\",\n          \"description\": \"M-Pesa payment infrastructure for Kenyan businesses, including STK Push collections, Daraja verification and signed webhooks. Currently available as a sandbox preview.\"\n        },\n        {\n          \"@type\": \"FAQPage\",\n          \"mainEntity\": [\n            {\"@type\":\"Question\",\"name\":\"Can I take live payments today?\",\"acceptedAnswer\":{\"@type\":\"Answer\",\"text\":\"Not yet. Melyqra Pay is in sandbox preview. You can explore the workspace and integrate against the Daraja sandbox, but live collections are not enabled.\"}},\n            {\"@type\":\"Question\",\"name\":\"Does Melyqra hold my money?\",\"acceptedAnswer\":{\"@type\":\"Answer\",\"text\":\"No. Collections are made to the Paybill or Till number you connect. Melyqra starts the payment, verifies the result and keeps the records.\"}},\n            {\"@type\":\"Question\",\"name\":\"Which M-Pesa products are supported?\",\"acceptedAnswer\":{\"@type\":\"Answer\",\"text\":\"Lipa na M-Pesa Online (STK Push) to Paybill and Buy Goods numbers. M-Pesa reversal execution is not enabled yet.\"}}\n          ]\n        }\n      ]\n    }\n    </script>";
const INDEXNOW_KEY = "b050eaf5099644ee98df14fa194bca04";
const ROBOTS = "User-agent: *\nAllow: /\n\nSitemap: https://melyqra.melyqratech.site/sitemap.xml\n";
const SITEMAP = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n  <url><loc>https://melyqra.melyqratech.site/</loc></url>\n</urlset>\n";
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
  "/auth/callback", "/app", "/checkout"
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
    if (url.pathname !== "/") return env.ASSETS.fetch(request);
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
    if (!html.includes('class="seo-fallback"')) html = html.replace(/<div id=["']root["']>\s*<\/div>/i, '<div id="root">' + FALLBACK + '</div>');
    if (!html.includes('.seo-fallback{')) html = html.replace("</head>", FALLBACK_CSS + "</head>");
    if (!html.includes('"@type": "FAQPage"')) html = html.replace("</head>", STRUCTURED_DATA + "</head>");
    return htmlResponse(response, html, request.method);
  }
};
