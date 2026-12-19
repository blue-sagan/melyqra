import { getAccessToken } from "./auth.js";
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
  const token = await getAccessToken() || getApiKey();
  const headers = new Headers(options.headers || {});
  if (token) headers.set("Authorization", "Bearer " + token);
  if (options.body && !(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(API_BASE + path, { ...options, headers });
  if (response.status === 204) return null;
  const type = response.headers.get("content-type") || "";
  if (!type.includes("application/json")) {
    throw new Error("The Melyqra Guard API is not connected to this deployment. Configure VITE_API_BASE_URL with the secure API endpoint.");
  }
  const payload = await response.json();
  if (!response.ok) {
    const message = payload?.error || payload?.detail || "Request failed (" + response.status + ")";
    throw new Error(message);
  }
  return payload;
}

export async function downloadAttendanceCsv(filters = {}) {
  const token = await getAccessToken() || getApiKey();
  const query = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => value && query.set(key, value));
  const response = await fetch(API_BASE + "/api/v1/attendance.csv?" + query, {
    headers: { Authorization: "Bearer " + token }
  });
  if (!response.ok) throw new Error("Attendance export failed");
  return response.blob();
}
export async function apiBlob(path) {
  const token = await getAccessToken() || getApiKey();
  const response = await fetch(API_BASE + path, { headers: token ? { Authorization: "Bearer " + token } : {} });
  if (!response.ok) {
    let message = "Request failed (" + response.status + ")";
    try { const payload = await response.json(); message = payload?.error || payload?.detail || message; } catch {}
    throw new Error(message);
  }
  return response.blob();
}
