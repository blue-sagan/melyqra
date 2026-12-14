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
