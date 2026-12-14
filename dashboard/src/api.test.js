import { afterEach, describe, expect, it } from "vitest";
import { clearApiKey, getApiKey, setApiKey } from "./api.js";

describe("dashboard API key session handling", () => {
  afterEach(() => {
    clearApiKey();
  });

  it("stores and reads the key for the current browser session", () => {
    setApiKey("sp_live_test_key");
    expect(getApiKey()).toBe("sp_live_test_key");
  });

  it("clears the key on sign out", () => {
    setApiKey("sp_live_test_key");
    clearApiKey();
    expect(getApiKey()).toBe("");
  });
});
