export const LEGAL_POLICY_VERSIONS = Object.freeze({
  terms: "2026-12-19",
  privacy: "2026-12-15"
});

export function isLegalAcceptanceCurrent(record) {
  return Boolean(
    record?.accepted === true &&
    record?.terms_version === LEGAL_POLICY_VERSIONS.terms &&
    record?.privacy_version === LEGAL_POLICY_VERSIONS.privacy
  );
}

export function legalAcceptancePayload(acceptTerms, acknowledgePrivacy) {
  return {
    terms_version: LEGAL_POLICY_VERSIONS.terms,
    privacy_version: LEGAL_POLICY_VERSIONS.privacy,
    accept_terms: acceptTerms === true,
    acknowledge_privacy: acknowledgePrivacy === true
  };
}
