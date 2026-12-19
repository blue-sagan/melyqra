import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAccessToken } from "./auth.js";

const sessionKey = "melyqra.guard.supabase.session";

describe("Supabase session handling", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    globalThis.fetch = vi.fn();
  });

  it("reuses an unexpired Google session without a network request", async () => {
    localStorage.setItem(sessionKey, JSON.stringify({
      access_token: "valid-access-token",
      refresh_token: "refresh-token",
      expires_at: Math.floor(Date.now() / 1000) + 900
    }));

    await expect(getAccessToken()).resolves.toBe("valid-access-token");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("refreshes an expired session and persists the new expiry", async () => {
    localStorage.setItem(sessionKey, JSON.stringify({
      access_token: "expired-access-token",
      refresh_token: "refresh-token",
      expires_at: 1
    }));
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: "new-access-token",
        refresh_token: "rotated-refresh-token",
        expires_in: 3600
      })
    });

    await expect(getAccessToken()).resolves.toBe("new-access-token");
    const saved = JSON.parse(localStorage.getItem(sessionKey));
    expect(saved.refresh_token).toBe("rotated-refresh-token");
    expect(saved.expires_at).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("keeps a refresh token when the network is temporarily unavailable", async () => {
    localStorage.setItem(sessionKey, JSON.stringify({
      access_token: "expired-access-token",
      refresh_token: "refresh-token",
      expires_at: 1
    }));
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("network offline"));

    await expect(getAccessToken()).resolves.toBeNull();
    expect(JSON.parse(localStorage.getItem(sessionKey)).refresh_token).toBe("refresh-token");
  });

  it("clears a session when refresh is rejected", async () => {
    localStorage.setItem(sessionKey, JSON.stringify({
      access_token: "expired-access-token",
      refresh_token: "revoked-refresh-token",
      expires_at: 1
    }));
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ message: "refresh token revoked" })
    });

    await expect(getAccessToken()).resolves.toBeNull();
    expect(localStorage.getItem(sessionKey)).toBeNull();
  });
});
