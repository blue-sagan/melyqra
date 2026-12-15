export function decodeVapidPublicKey(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("The server has not configured background push notifications.");
  }
  const normalized = value.trim().replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = globalThis.atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export function findNewIncidents(incidents, previouslySeen) {
  return incidents.filter((incident) =>
    incident?.id &&
    incident.status === "open" &&
    !previouslySeen.has(incident.id)
  );
}

export function formatIncidentNotification(incident) {
  const severity = String(incident.severity || "security").toUpperCase();
  const event = String(incident.event_type || "security event").replaceAll("_", " ");
  const site = incident.site_name || "Monitored site";
  return {
    title: `${severity} security incident`,
    body: `${event} · ${site} · Open the app to review.`,
    tag: `incident-${incident.id}`
  };
}
