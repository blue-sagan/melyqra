import { describe, expect, it } from "vitest";
import { COOKIE_CONSENT_KEY, createConsent, hasConsent, normalizeConsent, readConsent, writeConsent } from "./cookie-consent.js";

describe("cookie consent", () => {
  it("keeps essential authentication storage enabled and optional categories off by default", () => {
    expect(normalizeConsent({})).toEqual({
      essential: true,
      rememberDevice: false,
      preferences: false,
      analytics: false,
    });
  });

  it("never allows essential authentication storage to be disabled", () => {
    expect(normalizeConsent({ essential: false, analytics: true })).toEqual({
      essential: true,
      rememberDevice: false,
      preferences: false,
      analytics: true,
    });
  });

  it("records an explicit consent decision with a timestamp and policy version", () => {
    const consent = createConsent({ rememberDevice: true, preferences: true }, 123456);
    expect(consent).toEqual({
      essential: true,
      rememberDevice: true,
      preferences: true,
      analytics: false,
      decidedAt: 123456,
      version: 1,
    });
  });

  it("recognises only a current, explicit consent record", () => {
    expect(hasConsent(null)).toBe(false);
    expect(hasConsent({ version: 1, decidedAt: 123456, essential: true })).toBe(true);
    expect(hasConsent({ version: 0, decidedAt: 123456, essential: true })).toBe(false);
    expect(hasConsent({ version: 1, essential: true })).toBe(false);
  });
  it("persists optional choices locally and reads them back", () => {
    const values = new Map();
    const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
    writeConsent({ preferences: true }, storage);
    expect(values.has(COOKIE_CONSENT_KEY)).toBe(true);
    expect(readConsent(storage)).toMatchObject({ essential: true, preferences: true, analytics: false });
  });

  it("ignores malformed or outdated stored consent", () => {
    const storage = { getItem: () => "{not-json}" };
    expect(readConsent(storage)).toBe(null);
  });
});
