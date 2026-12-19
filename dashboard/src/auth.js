const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL || "https://eoxwfqzildmtqfnkchwl.supabase.co").replace(/\/$/, "");
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || "sb_publishable_k4mpWLFtIzuJIgyVO3KVrA_WMqNWIi-";
const SESSION_KEY = "melyqra.guard.supabase.session";
const VERIFIER_KEY = "melyqra.guard.pkce.verifier";

function base64Url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
async function pkceChallenge(verifier) {
  return base64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
}
function readSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch { return null; }
}
function saveSession(session) {
  if (session?.access_token) {
    const normalized = { ...session, expires_at: session.expires_at || Math.floor(Date.now() / 1000) + Number(session.expires_in || 3600) };
    localStorage.setItem(SESSION_KEY, JSON.stringify(normalized));
  } else localStorage.removeItem(SESSION_KEY);
}
async function authRequest(path, options = {}) {
  const response = await fetch(SUPABASE_URL + path, {
    ...options,
    headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = [payload.msg, payload.message, payload.error_description, payload.error, payload.details, payload.hint]
      .filter((part, index, all) => part && all.indexOf(part) === index)
      .join(" — ") || "Authentication request failed.";
    const error = new Error(message + " (HTTP " + response.status + ")");
    error.code = payload.code;
    error.status = response.status;
    throw error;
  }
  return payload;
}
export async function startGoogleSignIn() {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(48)));
  sessionStorage.setItem(VERIFIER_KEY, verifier);
  const challenge = await pkceChallenge(verifier);
  const redirect = window.location.origin + "/app";
  const url = new URL(SUPABASE_URL + "/auth/v1/authorize");
  url.searchParams.set("provider", "google");
  url.searchParams.set("redirect_to", redirect);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "s256");
  window.location.assign(url.toString());
}
export async function finishGoogleRedirect() {
  const params = new URLSearchParams(window.location.search);
  const callbackError = params.get("error_description") || params.get("error");
  if (callbackError) throw new Error(callbackError);
  const code = params.get("code");
  if (!code) return readSession();
  const verifier = sessionStorage.getItem(VERIFIER_KEY);
  if (!verifier) throw new Error("Your sign-in session expired. Please try Google sign-in again.");
  const session = await authRequest("/auth/v1/token?grant_type=pkce", {
    method: "POST",
    body: JSON.stringify({ auth_code: code, code_verifier: verifier })
  });
  saveSession(session);
  sessionStorage.removeItem(VERIFIER_KEY);
  window.history.replaceState({}, document.title, "/app");
  return session;
}
export async function getAccessToken() {
  let session = readSession();
  if (!session?.access_token) return null;
  if (Number(session.expires_at || 0) * 1000 > Date.now() + 60_000) return session.access_token;
  if (!session.refresh_token) { saveSession(null); return null; }
  try {
    session = await authRequest("/auth/v1/token?grant_type=refresh_token", {
      method: "POST",
      body: JSON.stringify({ refresh_token: session.refresh_token })
    });
    saveSession(session);
    return session.access_token;
  } catch (error) {
    if ([400, 401].includes(Number(error?.status)) || String(error?.message || "").includes("(400)") || String(error?.message || "").includes("(401)")) {
      saveSession(null);
    }
    return null;
  }
}
export async function getCurrentUser() {
  const token = await getAccessToken();
  if (!token) return null;
  return authRequest("/auth/v1/user", { headers: { Authorization: "Bearer " + token } });
}
export async function getMemberships() {
  const token = await getAccessToken();
  if (!token) return [];
  const response = await fetch(SUPABASE_URL + "/rest/v1/tenant_members?select=tenant_id,role,status&status=eq.active", {
    headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + token }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = [payload.message, payload.details, payload.hint]
      .filter((part, index, all) => part && all.indexOf(part) === index)
      .join(" — ") || "The signed-in account could not load its organisation membership.";
    throw new Error(message + " (HTTP " + response.status + ")");
  }
  return payload;
}
export async function setupInitialAccount(form) {
  const token = await getAccessToken();
  if (!token) throw new Error("Please sign in with Google first.");
  const response = await fetch(SUPABASE_URL + "/rest/v1/rpc/setup_initial_account", {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({
      p_business_name: form.business_name,
      p_business_type: form.business_type,
      p_country: form.country,
      p_contact_name: form.contact_name,
      p_contact_email: form.contact_email,
      p_contact_phone: form.contact_phone,
      p_site_name: form.site_name,
      p_site_address: form.site_address,
      p_operational_details: form.operational_details,
      p_timezone: form.timezone
    })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = [payload.message, payload.details, payload.hint]
      .filter((part, index, all) => part && all.indexOf(part) === index)
      .join(" — ") || "The server rejected the organisation setup without giving a reason.";
    const error = new Error(message);
    error.code = payload.code;
    error.details = payload.details;
    error.hint = payload.hint;
    error.status = response.status;
    throw error;
  }
  return Array.isArray(payload) ? payload[0] : payload;
}
export async function signOutGoogle() {
  const token = await getAccessToken();
  if (token) await authRequest("/auth/v1/logout", { method: "POST", headers: { Authorization: "Bearer " + token }, body: "{}" }).catch(() => {});
  saveSession(null);
  sessionStorage.removeItem(VERIFIER_KEY);
}
export function getStoredSession() { return readSession(); }
