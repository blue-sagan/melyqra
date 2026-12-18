import { describe, expect, it } from "vitest";
import { incidentEvidencePath } from "./incident-evidence.js";

describe("incident evidence paths", () => {
  it("builds authenticated snapshot and clip routes for a valid incident id", () => {
    expect(incidentEvidencePath("incident-123", "snapshot")).toBe("/api/v1/incidents/incident-123/evidence?kind=snapshot");
    expect(incidentEvidencePath("incident-123", "clip")).toBe("/api/v1/incidents/incident-123/evidence?kind=clip");
  });

  it("rejects unsupported evidence kinds", () => {
    expect(() => incidentEvidencePath("incident-123", "html")).toThrow("Unsupported evidence kind");
  });

  it("rejects unsafe incident identifiers", () => {
    expect(() => incidentEvidencePath("../admin", "snapshot")).toThrow("Invalid incident id");
    expect(() => incidentEvidencePath("", "clip")).toThrow("Invalid incident id");
  });
});
