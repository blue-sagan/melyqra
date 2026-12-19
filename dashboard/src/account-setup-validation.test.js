import { describe, expect, it } from "vitest";
import { validateAccountSetup } from "./account-setup-validation.js";

const validForm = {
  business_name: "Melyqra Tech",
  business_type: "Property management",
  country: "Kenya",
  contact_name: "Arnold Munyi",
  contact_email: "arnoldmunyi@gmail.com",
  contact_phone: "+254119052855",
  site_name: "Melyqra Tech – Main Office",
  site_address: "Embu Town, Embu County, Kenya",
  operational_details: "Open 08:00–16:00",
  timezone: "Africa/Nairobi"
};

describe("validateAccountSetup", () => {
  it("accepts complete, valid organisation and premises details", () => {
    expect(validateAccountSetup(validForm)).toEqual({});
  });

  it("identifies the exact missing premises address", () => {
    expect(validateAccountSetup({ ...validForm, site_address: "  " })).toEqual({
      site_address: "Enter the physical premises address, including street or estate, town/city and county."
    });
  });

  it("identifies invalid organisation, contact and premises fields independently", () => {
    expect(validateAccountSetup({
      ...validForm,
      business_name: "A",
      contact_email: "not-an-email",
      site_name: "",
      timezone: "Not/A_Timezone"
    })).toEqual({
      business_name: "Organisation name must contain at least 2 characters.",
      contact_email: "Enter a valid contact email address.",
      site_name: "Premises name must contain at least 2 characters.",
      timezone: "Choose a valid timezone, for example Africa/Nairobi."
    });
  });

  it("rejects malformed optional phone numbers when supplied", () => {
    expect(validateAccountSetup({ ...validForm, contact_phone: "call me" })).toEqual({
      contact_phone: "Enter a valid phone number with country code, for example +254712345678, or leave it blank."
    });
  });
});
