const REQUIRED_TEXT = {
  business_name: { label: "Organisation name", min: 2, max: 120 },
  country: { label: "Country", min: 2, max: 100 },
  contact_name: { label: "Contact person", min: 2, max: 120 },
  site_name: { label: "Premises name", min: 2, max: 120 },
  site_address: { label: "Premises address", min: 3, max: 250 },
  timezone: { label: "Timezone", min: 3, max: 100 }
};

export function validateAccountSetup(form) {
  const errors = {};
  for (const [field, rule] of Object.entries(REQUIRED_TEXT)) {
    const value = String(form?.[field] ?? "").trim();
    if (!value) {
      errors[field] = field === "site_address"
        ? "Enter the physical premises address, including street or estate, town/city and county."
        : `${rule.label} is required.`;
    } else if (value.length < rule.min) {
      errors[field] = `${rule.label} must contain at least ${rule.min} characters.`;
    } else if (value.length > rule.max) {
      errors[field] = `${rule.label} must not exceed ${rule.max} characters.`;
    }
  }

  const email = String(form?.contact_email ?? "").trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.contact_email = "Enter a valid contact email address.";
  }

  const phone = String(form?.contact_phone ?? "").trim();
  if (phone && !/^\+[1-9]\d{7,14}$/.test(phone.replace(/[\s()-]/g, ""))) {
    errors.contact_phone = "Enter a valid phone number with country code, for example +254712345678, or leave it blank.";
  }

  const operationalDetails = String(form?.operational_details ?? "");
  if (operationalDetails.length > 2000) errors.operational_details = "Operational details must not exceed 2,000 characters.";

  const timezone = String(form?.timezone ?? "").trim();
  if (timezone && !isValidTimezone(timezone)) {
    errors.timezone = "Choose a valid timezone, for example Africa/Nairobi.";
  }
  return errors;
}

function isValidTimezone(value) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function describeSetupError(error) {
  const raw = String(error?.message || "We could not create your organisation.");
  const code = error?.code;
  if (code === "23505") return "An organisation or premises with these details already exists. Check the name and try again, or contact support@melyqratech.site.";
  if (code === "23503") return "A related account record is missing or no longer valid. Sign out, sign in again, and retry. If it continues, contact support@melyqratech.site.";
  if (code === "42501" || /permission denied|row-level security/i.test(raw)) return "Your Google session does not have permission to create this organisation. Sign out and sign in again; if it continues, contact support@melyqratech.site.";
  if (/JWT|token.*expired|session.*expired/i.test(raw)) return "Your Google sign-in session has expired. Sign out and sign in again.";
  if (/Failed to fetch|NetworkError|fetch failed/i.test(raw)) return "The server could not be reached. Check your internet connection and try again.";
  return raw;
}
