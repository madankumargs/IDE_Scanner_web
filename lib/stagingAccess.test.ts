import { expect, it, vi } from "vitest";
import { allowedStagingUser, githubRequestUrl, stagingSession, stagingSignIn } from "./stagingAccess";

it("uses the stable numeric account ID only", () => {
  expect(allowedStagingUser("github:123","123")).toBe(true);
  expect(allowedStagingUser("github:123","321")).toBe(false);
  expect(allowedStagingUser("github:owner","owner")).toBe(false);
  expect(allowedStagingUser(undefined,"123")).toBe(false);
  expect(allowedStagingUser("github:123","321","321,456")).toBe(true);
  expect(allowedStagingUser("github:123","321","")).toBe(false);
  expect(allowedStagingUser("github:123","123","")).toBe(true);
  for (const malformed of ["321,username","321,","github:321","0","001","321,,456",123]) {
    expect(allowedStagingUser("github:123","123",malformed)).toBe(false);
    expect(allowedStagingUser("github:123","321",malformed)).toBe(false);
  }
});

it("requires a current GitHub session for the selected owner", async () => {
  const first = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({user_id:"github:456",provider_subject:"456"}).mockResolvedValue({user_id:"github:123",provider_subject:"123"});
  const bind = vi.fn(() => ({first}));
  const prepare = vi.fn(() => ({bind}));
  const db = {prepare} as unknown as D1Database;
  const url = "https://testui.abscissa.dev/";
  const req = new Request(url,{headers:{Cookie:"gr_session=gr_fixture"}});
  expect(await stagingSession(new Request(url),db,"github:123")).toBe(false);
  expect(await stagingSession(req,undefined,"github:123")).toBe(false);
  expect(prepare).not.toHaveBeenCalled();
  for (const ok of [false,false,true]) expect(await stagingSession(req,db,"github:123")).toBe(ok);
  expect(prepare).toHaveBeenCalledWith(expect.stringContaining("s.expires_at>? AND u.id IN (?) AND u.provider='github'"));
  expect(bind).toHaveBeenCalledWith(expect.stringMatching(/^[a-f0-9]{64}$/),expect.any(String),"github:123");
});

it("retains the admin destination and offers a retry on login failure", async () => {
  const signIn = stagingSignIn(new URL("https://testui.abscissa.dev/admin"));
  expect(signIn.status).toBe(401);
  expect(await signIn.text()).toContain("/api/auth/github?next=%2Fadmin");
  expect(stagingSignIn(new URL("https://testui.abscissa.dev/account?error=denied")).status).toBe(403);
});

it("pins staging redirects to testui without changing production or local development", () => {
  const request = new Request("http://localhost:3000/api/auth/github?next=%2Fadmin");
  expect(githubRequestUrl(request,"test").href).toBe("https://testui.abscissa.dev/api/auth/github?next=%2Fadmin");
  expect(githubRequestUrl(request,"").href).toBe(request.url);
});

it("rechecks reviewer revocation and exact provider subject on each existing session", async () => {
  const first = vi.fn().mockResolvedValue({ user_id: "github:456", provider_subject: "456" });
  const bind = vi.fn(() => ({ first }));
  const prepare = vi.fn(() => ({ bind }));
  const db = { prepare } as unknown as D1Database;
  const request = new Request("https://testui.abscissa.dev/registry", { headers: { Cookie: "gr_session=gr_reviewer" } });
  expect(await stagingSession(request, db, "github:123", "456")).toBe(true);
  expect(bind).toHaveBeenLastCalledWith(expect.any(String), expect.any(String), "github:123", "github:456");
  expect(await stagingSession(request, db, "github:123", "")).toBe(false);
  expect(bind).toHaveBeenLastCalledWith(expect.any(String), expect.any(String), "github:123");
  first.mockResolvedValue({ user_id: "github:123", provider_subject: "456" });
  expect(await stagingSession(request, db, "github:123", "456")).toBe(false);
  prepare.mockClear();
  expect(await stagingSession(request, db, "github:123", "456,invalid")).toBe(false);
  expect(prepare).not.toHaveBeenCalled();
});

it("shows only fixed safe denial or retry categories, never embeds raw attacker-controlled error text", async () => {
  const denied = stagingSignIn(new URL("https://testui.abscissa.dev/account?error=denied"));
  expect(denied.status).toBe(403);
  expect(await denied.text()).toContain("not approved for private staging");
  const retry = stagingSignIn(new URL("https://testui.abscissa.dev/account?error=invalid_state"));
  expect(retry.status).toBe(403);
  expect(await retry.text()).toContain("Sign-in expired or did not complete");
  const arbitrary = stagingSignIn(new URL("https://testui.abscissa.dev/account?error=secret-example"));
  expect(await arbitrary.text()).not.toContain("secret-example");
});
