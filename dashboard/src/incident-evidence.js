const VALID_EVIDENCE_KINDS = new Set(["snapshot", "clip"]);
const SAFE_INCIDENT_ID = /^[a-zA-Z0-9_-]{1,128}$/;

export function incidentEvidencePath(incidentId, kind = "snapshot") {
  if (typeof incidentId !== "string" || !SAFE_INCIDENT_ID.test(incidentId)) {
    throw new Error("Invalid incident id");
  }
  if (!VALID_EVIDENCE_KINDS.has(kind)) {
    throw new Error("Unsupported evidence kind");
  }
  return `/api/v1/incidents/${encodeURIComponent(incidentId)}/evidence?kind=${kind}`;
}
