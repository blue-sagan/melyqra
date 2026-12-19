import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("./auth.js", () => ({ getAccessToken: vi.fn() }));
import { getAccessToken } from "./auth.js";
import { api, clearApiKey } from "./api.js";

describe("dashboard API session handling", () => {
  afterEach(() => {
    clearApiKey();
    vi.mocked(getAccessToken).mockReset();
    vi.unstubAllGlobals();
  });

  it("sends the verified Supabase access token as a bearer token", async () => {
    vi.mocked(getAccessToken).mockResolvedValue("supabase-user-access-token");
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200, ok: true,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({ ok: true })
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(api("/api/v1/sites")).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].headers.get("Authorization")).toBe("Bearer supabase-user-access-token");
  });

  it("does not fall back to a legacy administrator key when the Google session is absent", async () => {
    sessionStorage.setItem("smartpremises.apiKey", "legacy-admin-key");
    vi.mocked(getAccessToken).mockResolvedValue(null);
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200, ok: true,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({ ok: true })
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(api("/api/v1/sites")).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[0][1].headers.has("Authorization")).toBe(false);
  });

  it("rejects an HTML fallback instead of treating it as a successful API login", async () => {
    vi.mocked(getAccessToken).mockResolvedValue("supabase-user-access-token");
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200, ok: true,
      headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
      text: async () => "<!doctype html>"
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(api("/api/v1/sites")).rejects.toThrow("API is not connected");
  });
});
