import { describe, expect, it } from "vitest";
import { LEGAL_POLICY_VERSIONS, isLegalAcceptanceCurrent, legalAcceptancePayload } from "./legal-acceptance.js";

describe("Melyqra Guard legal acceptance", () => {
  it("requires an affirmative record for both current policy versions", () => {
    expect(isLegalAcceptanceCurrent({ accepted: true, terms_version: LEGAL_POLICY_VERSIONS.terms, privacy_version: LEGAL_POLICY_VERSIONS.privacy })).toBe(true);
    expect(isLegalAcceptanceCurrent({ accepted: false, terms_version: LEGAL_POLICY_VERSIONS.terms, privacy_version: LEGAL_POLICY_VERSIONS.privacy })).toBe(false);
  });

  it("requires renewed acceptance when either policy version changes", () => {
    expect(isLegalAcceptanceCurrent({ accepted: true, terms_version: "old", privacy_version: LEGAL_POLICY_VERSIONS.privacy })).toBe(false);
    expect(isLegalAcceptanceCurrent({ accepted: true, terms_version: LEGAL_POLICY_VERSIONS.terms, privacy_version: "old" })).toBe(false);
    expect(isLegalAcceptanceCurrent(null)).toBe(false);
  });

  it("sends explicit acceptance flags and the exact policy versions", () => {
    expect(legalAcceptancePayload(true, false)).toEqual({
      terms_version: LEGAL_POLICY_VERSIONS.terms,
      privacy_version: LEGAL_POLICY_VERSIONS.privacy,
      accept_terms: true,
      acknowledge_privacy: false
    });
  });
});
