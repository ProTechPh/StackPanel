import { beforeEach, describe, expect, it } from "vitest";
import {
  ADMIN_TOKEN_KEY,
  clearImpersonationStorage,
  DEMO_TOKEN,
  getDemoRole,
  getStoredImpersonator,
  getToken,
  hasStoredAdminToken,
  IMPERSONATOR_KEY,
  isDemoMode,
  setDemoRole,
  setToken,
} from "./api";

const LEGACY_TOKEN_KEY = "velopanel_token";

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe("token storage", () => {
  it("round-trips the token", () => {
    setToken("abc");
    expect(getToken()).toBe("abc");
    setToken(null);
    expect(getToken()).toBeNull();
  });

  it("migrates the legacy token key on read", () => {
    localStorage.setItem(LEGACY_TOKEN_KEY, "legacy");
    expect(getToken()).toBe("legacy");
    expect(localStorage.getItem(LEGACY_TOKEN_KEY)).toBeNull();
    expect(getToken()).toBe("legacy");
  });

  it("detects demo mode", () => {
    setToken(DEMO_TOKEN);
    expect(isDemoMode()).toBe(true);
    setToken("real");
    expect(isDemoMode()).toBe(false);
  });
});

describe("demo role", () => {
  it("defaults to super_admin", () => {
    expect(getDemoRole()).toBe("super_admin");
  });

  it("round-trips a valid role and clears", () => {
    setDemoRole("customer");
    expect(getDemoRole()).toBe("customer");
    setDemoRole(null);
    expect(getDemoRole()).toBe("super_admin");
  });
});

describe("impersonation storage", () => {
  it("stores and clears", () => {
    sessionStorage.setItem(ADMIN_TOKEN_KEY, "admin-token");
    sessionStorage.setItem(IMPERSONATOR_KEY, JSON.stringify({ email: "a@b.c", name: "Admin" }));
    expect(hasStoredAdminToken()).toBe(true);
    expect(getStoredImpersonator()).toEqual({ email: "a@b.c", name: "Admin" });
    clearImpersonationStorage();
    expect(hasStoredAdminToken()).toBe(false);
    expect(getStoredImpersonator()).toBeNull();
  });

  it("ignores invalid JSON", () => {
    sessionStorage.setItem(IMPERSONATOR_KEY, "{not json");
    expect(getStoredImpersonator()).toBeNull();
  });
});
