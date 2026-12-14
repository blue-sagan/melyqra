const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

export function setApiKey(value) {
  sessionStorage.setItem("smartpremises.apiKey", value);
}

export function getApiKey() {
  return sessionStorage.getItem("smartpremises.apiKey") || "";
}

export function clearApiKey() {
  sessionStorage.removeItem("smartpremises.apiKey");
}

export async function api(path, options = {}) {
  const token = getApiKey();
  const headers = new Headers(options.headers || {});
  if (token) headers.set("Authorization", \`Bearer \${token}\`);
  if (options.body && !(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(\`\${API_BASE}\${path}\`, { ...options, headers });
  if (response.status === 204) return null;
  const type = response.headers.get("content-type") || "";
  const payload = type.includes("application/json")
    ? await response.json()
    : await response.text();
  if (!response.ok) {
    const message = typeof payload === "object" && payload?.error
      ? payload.error
      : typeof payload === "object" && payload?.detail
        ? payload.detail
        : \`Request failed (\${response.status})\`;
    throw new Error(message);
  }
  return payload;
}

export async function downloadAttendanceCsv(filters = {}) {
  const token = getApiKey();
  const query = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => value && query.set(key, value));
  const response = await fetch(\`\${API_BASE}/api/v1/attendance.csv?\${query}\`, {
    headers: { Authorization: \`Bearer \${token}\` }
  });
  if (!response.ok) throw new Error("Attendance export failed");
  return response.blob();
}

export async function apiBlob(path) {
  const token = getApiKey();
  const response = await fetch(`${API_BASE}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const payload = await response.json();
      message = payload?.error || payload?.detail || message;
    } catch {}
    throw new Error(message);
  }
  return response.blob();
}
