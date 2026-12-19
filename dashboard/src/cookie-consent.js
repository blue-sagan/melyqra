export const COOKIE_CONSENT_KEY = "melyqra_guard_cookie_consent";
export const COOKIE_CONSENT_VERSION = 1;

export function normalizeConsent(value = {}) {
  return {
    essential: true,
    rememberDevice: value.rememberDevice === true,
    preferences: value.preferences === true,
    analytics: value.analytics === true,
  };
}

export function createConsent(value = {}, decidedAt = Date.now()) {
  return {
    ...normalizeConsent(value),
    decidedAt,
    version: COOKIE_CONSENT_VERSION,
  };
}

export function hasConsent(value) {
  return Boolean(
    value &&
    value.version === COOKIE_CONSENT_VERSION &&
    value.essential === true &&
    Number.isFinite(value.decidedAt)
  );
}

export function readConsent(storage) {
  try {
    const target = storage ?? globalThis.localStorage;
    const raw = target?.getItem(COOKIE_CONSENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return hasConsent(parsed) ? createConsent(parsed, parsed.decidedAt) : null;
  } catch {
    return null;
  }
}

export function writeConsent(value, storage) {
  const consent = createConsent(value);
  try {
    const target = storage ?? globalThis.localStorage;
    target?.setItem(COOKIE_CONSENT_KEY, JSON.stringify(consent));
  } catch {
    // Consent UI remains usable when browser storage is unavailable.
  }
  return consent;
}
