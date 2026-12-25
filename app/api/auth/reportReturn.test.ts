import { afterEach, expect, it, vi } from "vitest";
import { GET as github } from "./github/route";
import { GET as google } from "./google/route";
import { GET as finishGithub } from "./callback/github/route";
import { GET as finishGoogle } from "./callback/google/route";
import { POST as email } from "./email/request/route";
import { GET as verify } from "./email/verify/route";
import { GET as callback } from "@/app/auth/callback/route";
import { makePendingSelectionDestination } from "@/lib/multiScan/pendingSelection";

const mocks = vi.hoisted(() => ({ send: vi.fn(), row: {} as Record<string, unknown> }));
vi.mock("@/lib/runtimeEnv", () => ({ runtimeEnv: () => "test" }));
vi.mock("@/lib/stagingAccess", () => ({
  githubRequestUrl: (request: Request) => new URL(request.url),
  allowedStagingUser: () => true,
}));
vi.mock("@/lib/cloudflareEmail", () => ({ sendAuthLink: mocks.send }));
vi.mock("@/lib/supabaseServer", () => ({ serverDb: async () => ({
  auth: { exchangeCodeForSession: async () => ({ error: null }), verifyOtp: async () => ({ error: null }) },
}) }));
vi.mock("@/lib/cloudflarePrivate", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/cloudflarePrivate")>(),
  upsertGithubUser: async () => ({ id: "owner" }),
  upsertGoogleUser: async () => ({ id: "owner" }),
  upsertEmailUser: async () => ({ id: "owner" }),
  createSession: async () => "session",
  privateDb: () => ({ prepare: () => ({
    bind: (email: string, code_hash: string, _: number, expires_at: string) => ({
      first: async () => null,
      run: async () => { mocks.row = { email, code_hash, expires_at }; },
      all: async () => ({ results: [mocks.row] }),
    }),
  }) }),
}));

const origin = "https://example.test";
const report = "/extensions/p.ext/versions/1/scans/scan-7?path=a%2Fb&tab=files&tab=info";
afterEach(() => vi.unstubAllGlobals());

const pending = makePendingSelectionDestination({ extension_id: "Publisher.Tool", version: "1.2.3+build.4", registry: "openvsx" });
const marketplace = makePendingSelectionDestination({ extension_id: "Publisher.Tool", version: "1.0.0", registry: "vs-marketplace" });
it.each([report, pending, marketplace, "//external.test", "/%5cexternal.test"])("round trips %s through each provider", async next => {
  const expected = origin + (next === report || next === pending || next === marketplace ? next : "/workspace");
  const query = "?next=" + encodeURIComponent(next);
  for (const [start, finish] of [[github, finishGithub], [google, finishGoogle]]) {
    const response = await start(new Request(origin + "/" + query));
    const state = new URL(response.headers.get("location")!).searchParams.get("state");
    const cookie = response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: "token" }))
      .mockResolvedValueOnce(Response.json({ id: 1, sub: "1", email: "test@example.test", email_verified: true })));
    const result = await finish(new Request(origin + "/?code=test&state=" + state, { headers: { cookie } }));
    expect(result.headers.get("location")).toBe(expected);
  }

  await email(new Request(origin + "/" + query, { method: "POST", body: JSON.stringify({ email: "test@example.test" }) }));
  const result = await verify(new Request(mocks.send.mock.lastCall![1]));
  expect(result.headers.get("location")).toBe(expected);
  for (const code of ["&code=test", "&token_hash=test&type=email"]) {
    expect((await callback(new Request(origin + "/" + query + code))).headers.get("location")).toBe(expected);
  }
});
