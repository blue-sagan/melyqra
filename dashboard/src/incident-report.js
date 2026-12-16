function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

export function buildIncidentReportHtml(incident, deliveries = [], generatedAt = new Date(), evidenceDataUrl = null) {
  const safeEvidence = typeof evidenceDataUrl === "string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(evidenceDataUrl)
    ? `<h2>Incident snapshot</h2><img alt="Incident evidence snapshot" src="${evidenceDataUrl}" style="max-width:100%;height:auto;border:1px solid #dce5df">`
    : '<h2>Incident snapshot</h2><p>No snapshot was available when this report was generated.</p>';
  const rows = deliveries.length
    ? deliveries.map((delivery) => `<tr>
        <td>${escapeHtml(delivery.channel?.replaceAll("_", " ") || "Unknown")}</td>
        <td>${escapeHtml(delivery.status || "unknown")}</td>
        <td>${escapeHtml(delivery.attempts ?? 0)}</td>
        <td>${escapeHtml(delivery.delivered_at ? new Date(delivery.delivered_at).toLocaleString() : "Not delivered")}</td>
        <td>${escapeHtml(delivery.last_error || "")}</td>
      </tr>`).join("")
    : '<tr><td colspan="5">No notification delivery records were available.</td></tr>';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Melyqra Guard incident report - ${escapeHtml(incident.id)}</title>
<style>
:root{color-scheme:light;font-family:Arial,sans-serif;color:#17221d;background:#f4f6f4}
body{margin:0;padding:36px}.sheet{max-width:900px;margin:auto;background:#fff;padding:40px;border:1px solid #dce5df}
header{display:flex;justify-content:space-between;gap:20px;border-bottom:2px solid #16734b;padding-bottom:20px}
h1{font-size:25px;margin:0 0 6px}.eyebrow{font-size:11px;letter-spacing:2px;color:#16734b;font-weight:bold}
h2{font-size:15px;margin:28px 0 12px}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.item{padding:12px;background:#f5f8f6;border:1px solid #e1e9e4}.label{display:block;font-size:11px;color:#66766d;text-transform:uppercase;margin-bottom:5px}
.value{font-size:14px;overflow-wrap:anywhere}p{line-height:1.6}table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;border-bottom:1px solid #e1e9e4;padding:10px 8px;vertical-align:top}
th{background:#f2f6f3}.foot{margin-top:32px;color:#64736a;font-size:11px}
@media print{body{padding:0;background:#fff}.sheet{border:0;padding:0;max-width:none}button{display:none}}
@media(max-width:600px){body{padding:10px}.sheet{padding:18px}.grid{grid-template-columns:1fr}header{display:block}}
</style>
</head>
<body><main class="sheet">
<header><div><div class="eyebrow">MELYQRA TECH · SECURITY OPERATIONS</div><h1>Incident report</h1><div>Generated ${escapeHtml(generatedAt.toLocaleString())}</div></div><div><strong>${escapeHtml(String(incident.severity || "unknown").toUpperCase())}</strong><br>${escapeHtml(incident.status || "unknown")}<p><button type="button" onclick="window.print()">Print / Save as PDF</button></p></div></header>
<h2>Incident details</h2>
<div class="grid">
<div class="item"><span class="label">Incident ID</span><div class="value">${escapeHtml(incident.id)}</div></div>
<div class="item"><span class="label">Event type</span><div class="value">${escapeHtml(String(incident.event_type || "unknown").replaceAll("_", " "))}</div></div>
<div class="item"><span class="label">Detected at</span><div class="value">${escapeHtml(incident.detected_at ? new Date(incident.detected_at).toLocaleString() : "Unknown")}</div></div>
<div class="item"><span class="label">Confidence</span><div class="value">${escapeHtml(Number.isFinite(Number(incident.confidence)) ? (Number(incident.confidence) * 100).toFixed(0) + "%" : "Unknown")}</div></div>
<div class="item"><span class="label">Site ID</span><div class="value">${escapeHtml(incident.site_id)}</div></div>
<div class="item"><span class="label">Camera ID</span><div class="value">${escapeHtml(incident.camera_id)}</div></div>
<div class="item"><span class="label">Zone ID</span><div class="value">${escapeHtml(incident.zone_id || "Not assigned")}</div></div>
</div>
<h2>Description</h2><p>${escapeHtml(incident.description || "No description supplied.")}</p>
${safeEvidence}
<h2>Notification delivery history</h2><table><thead><tr><th>Channel</th><th>Status</th><th>Attempts</th><th>Delivered</th><th>Last error</th></tr></thead><tbody>${rows}</tbody></table>
<div class="foot">This report was generated from the Melyqra Guard operator console. Preserve it according to your organization's incident-evidence retention policy.</div>
</main></body></html>`;
}
