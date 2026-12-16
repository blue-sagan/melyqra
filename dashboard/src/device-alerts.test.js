import { describe, expect, it } from "vitest";
import { decodeVapidPublicKey, findNewIncidents, formatIncidentNotification, shouldUseForegroundPolling } from "./device-alerts.js";

describe("mobile device incident alerts", () => {
  it("decodes an unpadded URL-safe VAPID public key", () => {
    expect(Array.from(decodeVapidPublicKey("AQID"))).toEqual([1, 2, 3]);
  });

  it("rejects a missing VAPID public key", () => {
    expect(() => decodeVapidPublicKey("")).toThrow("not configured");
  });

  it("only returns newly observed open incidents", () => {
    const incidents = [
      { id: "known", status: "open", severity: "high", event_type: "restricted_zone" },
      { id: "new", status: "open", severity: "critical", event_type: "tripwire" },
      { id: "closed", status: "resolved", severity: "critical", event_type: "tripwire" }
    ];
    expect(findNewIncidents(incidents, new Set(["known"])).map((item) => item.id)).toEqual(["new"]);
  });

  it("does not alert for incidents already acknowledged", () => {
    expect(findNewIncidents([{ id: "ack", status: "acknowledged" }], new Set())).toEqual([]);
  });

  it("formats a useful notification without exposing sensitive evidence", () => {
    expect(formatIncidentNotification({
      id: "12345678-1234-1234-1234-123456789abc",
      severity: "critical",
      event_type: "restricted_zone",
      description: "Person detected at north gate",
      site_name: "Main site"
    })).toEqual({
      title: "CRITICAL security incident",
      body: "restricted zone · Main site · Open the app to review.",
      tag: "incident-12345678-1234-1234-1234-123456789abc"
    });
  });
});

  it("uses foreground polling only when no background push subscription exists", () => {
    expect(shouldUseForegroundPolling(null)).toBe(true);
    expect(shouldUseForegroundPolling("")).toBe(true);
    expect(shouldUseForegroundPolling("   ")).toBe(true);
    expect(shouldUseForegroundPolling("subscription-123")).toBe(false);
  });
