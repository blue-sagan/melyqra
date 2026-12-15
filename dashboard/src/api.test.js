import { afterEach, describe, expect, it, vi } from "vitest";
import { api, clearApiKey, getApiKey, setApiKey } from "./api.js";

describe("dashboard API key session handling", () => {
  afterEach(() => { clearApiKey(); vi.unstubAllGlobals(); });
  it("stores and reads the key for the current browser session", () => {
    setApiKey("sp_live_test_key");
    expect(getApiKey()).toBe("sp_live_test_key");
  });
  it("clears the key on sign out", () => {
    setApiKey("sp_live_test_key"); clearApiKey();
    expect(getApiKey()).toBe("");
  });
  it("sends the session API key as a bearer token", async () => {
    setApiKey("sp_live_test_key");
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200, ok: true,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({ ok: true })
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(api("/api/v1/sites")).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].headers.get("Authorization")).toBe("Bearer sp_live_test_key");
  });
  it("rejects an HTML fallback instead of treating it as a successful API login", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200, ok: true,
      headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
      text: async () => "<!doctype html>"
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(api("/api/v1/sites")).rejects.toThrow("API is not connected");
  });
});
