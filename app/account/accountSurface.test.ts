import { describe, expect, it } from "vitest";
import { accountDestination, isAdminPath, isAdminStart } from "./destination";

describe("Account return paths", () => {
  it("keeps exact report and workspace links intact", () => {
    for (const value of ["/extensions/one/versions/1.0.0/scans/report", "/workspace?intent=monitor&extension=a.b#watch"]) {
      expect(accountDestination(value)).toBe(value);
      expect(isAdminPath(value)).toBe(false);
    }
  });
  it("separates admin handoff from workspace onboarding", () => {
    const next = "/api/admin/sso/start?challenge=" + "a".repeat(64);
    expect(accountDestination(next)).toBe(next);
    expect(isAdminStart(next)).toBe(true);
    expect(isAdminPath("/admin/operations/access")).toBe(true);
    expect(isAdminPath("/administration")).toBe(false);
    expect(accountDestination(next + "&other=1")).toBe("");
  });
  it("rejects foreign, recursive and unrelated API destinations", () => {
    for (const value of ["https://example.test", "//example.test", "/workspace/..//example.test", "/\\example.test", "/account", "/account?continue=1", "/api/admin/sso/start", "/workspace/../api/auth/logout", "/api/auth/github"]) {
      expect(accountDestination(value)).toBe("");
    }
  });
});
