import { describe, expect, it } from "vitest";
import { buildIncidentReportHtml } from "./incident-report.js";

const incident = {
  id: "incident-123",
  severity: "critical",
  status: "open",
  event_type: "restricted_zone_entry",
  description: "Person entered <restricted> area & triggered alert",
  confidence: 0.97,
  detected_at: "2026-12-16T05:00:00.000Z",
  site_id: "site-1",
  camera_id: "camera-1",
  zone_id: "zone-1"
};

describe("incident report export", () => {
  it("includes the incident details and delivery history", () => {
    const html = buildIncidentReportHtml(incident, [{
      channel: "web_push",
      status: "sent",
      attempts: 1,
      delivered_at: "2026-12-16T05:01:00.000Z"
    }], new Date("2026-12-16T06:00:00.000Z"));
    expect(html).toContain("incident-123");
    expect(html).toContain("Print / Save as PDF");
    expect(html).toContain("restricted zone entry");
    expect(html).toContain("web push");
    expect(html).toContain("sent");
  });

  it("escapes untrusted incident and provider text before embedding it in HTML", () => {
    const html = buildIncidentReportHtml({
      ...incident,
      description: '<script>alert("x")</script>'
    }, [{ channel: "email", status: "failed", last_error: '<img src=x onerror="alert(1)">' }]);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('<img src=x');
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img");
  });

  it("handles missing optional metadata and empty delivery history", () => {
    const html = buildIncidentReportHtml({ id: "minimal" }, []);
    expect(html).toContain("minimal");
    expect(html).toContain("No notification delivery records");
    expect(html).toContain("Not assigned");
  });

  it("embeds only JPEG base64 data URLs as incident evidence", () => {
    const html = buildIncidentReportHtml(incident, [], new Date(), "data:image/jpeg;base64,/9j/2Q==");
    expect(html).toContain('<img alt="Incident evidence snapshot"');
    expect(html).toContain("data:image/jpeg;base64,/9j/2Q==");
  });

  it("rejects non-image and active-content data URLs", () => {
    const html = buildIncidentReportHtml(incident, [], new Date(), 'data:text/html,<script>alert(1)</script>');
    expect(html).not.toContain("<script>");
    expect(html).toContain("No snapshot was available");
  });
});
