import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const harness = vi.hoisted(() => ({ runtime: vi.fn(), upsert: vi.fn(), exact: vi.fn(), session: vi.fn(), cookies: vi.fn() }));
vi.mock("@/lib/runtimeEnv", () => ({ runtimeEnv: harness.runtime }));
vi.mock("@/lib/cloudflarePrivate", () => ({
  parseCookies: harness.cookies, safeNext: () => "/registry", requestIsSecure: () => true,
  sessionCookie: () => "gr_session=gr_fixture; Path=/; HttpOnly; Secure; SameSite=Lax",
  upsertGithubUser: harness.upsert, upsertStagingGithubUser: harness.exact, createSession: harness.session,
}));
const fetchMock = vi.fn();
const callback = (state = "state-fixture") => GET(new Request("https://testui.abscissa.dev/api/auth/callback/github?code=synthetic&state=" + state));
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const env: Record<string, string> = {
    STAGING_REVISION: "fixture", GITHUB_OAUTH_CLIENT_ID: "fixture-client", GITHUB_OAUTH_CLIENT_SECRET: "fixture-secret",
    ABSCISSA_ADMIN_USER_IDS: "github:100", STAGING_REVIEWER_GITHUB_IDS: "200",
  };
  harness.runtime.mockImplementation((key: string) => env[key] || "");
  harness.cookies.mockReturnValue({ gr_oauth_state: "state-fixture", gr_oauth_next: "/registry" });
  fetchMock.mockResolvedValueOnce(Response.json({ access_token: "synthetic-token" }))
    .mockResolvedValueOnce(Response.json({ id: 200, login: "fixture-reviewer", email: "reviewer@example.test" }));
  harness.exact.mockResolvedValue({ id: "github:200" });
  harness.session.mockResolvedValue("gr_fixture");
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("private staging GitHub callback", () => {
  it("checks state before any provider exchange", async () => {
    const response = await callback("wrong-state");
    expect(response.headers.get("location")).toContain("/account?error=invalid_state");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(harness.exact).not.toHaveBeenCalled();
    expect(harness.session).not.toHaveBeenCalled();
  });
  it("admits only an explicitly configured numeric reviewer via the staging-only exact identity path", async () => {
    const response = await callback();
    expect(response.headers.get("location")).toBe("https://testui.abscissa.dev/registry");
    expect(harness.exact).toHaveBeenCalledWith({ subject: "200", email: "reviewer@example.test", displayName: "fixture-reviewer" });
    expect(harness.upsert).not.toHaveBeenCalled();
    expect(harness.session).toHaveBeenCalledWith("github:200");
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
  });
  it("denies a revoked or unconfigured reviewer before any identity write/session", async () => {
    harness.runtime.mockImplementation((key: string) => ({
      STAGING_REVISION: "fixture", GITHUB_OAUTH_CLIENT_ID: "fixture-client", GITHUB_OAUTH_CLIENT_SECRET: "fixture-secret",
      ABSCISSA_ADMIN_USER_IDS: "github:100", STAGING_REVIEWER_GITHUB_IDS: "",
    } as Record<string, string>)[key] || "");
    const response = await callback();
    expect(response.headers.get("location")).toContain("/account?error=denied");
    expect(harness.exact).not.toHaveBeenCalled();
    expect(harness.upsert).not.toHaveBeenCalled();
    expect(harness.session).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith("[staging-auth] callback failed: denied");
  });
  it("never issues a session for another account ID even if an upsert returns it", async () => {
    harness.exact.mockResolvedValue({ id: "github:100" });
    const response = await callback();
    expect(response.headers.get("location")).toContain("/account?error=denied");
    expect(harness.session).not.toHaveBeenCalled();
  });
  it("fails a staging account conflict without issuing any session", async () => {
    harness.exact.mockRejectedValue(new Error("synthetic email conflict"));
    const response = await callback();
    expect(response.headers.get("location")).toContain("/account?error=provider_unavailable");
    expect(harness.session).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith("[staging-auth] callback failed: provider_unavailable");
    expect(response.headers.get("location")).not.toContain("synthetic");
  });
});
