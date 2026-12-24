import { describe, it, expect } from "vitest";
import { accountProviders, agentRoute, configuration } from "./edge";

const origin = "https://site.example.org";
const env = {
  AGENT_ENABLED: "1",
  AGENT_SITE_ORIGIN: origin,
  AGENT_ISSUER: "https://id.example.org",
  AGENT_CLIENT_ID: "68153e79-422e-4ec4-8320-3b773380d09e",
  AGENT_PKCS8: "unused-in-policy-tests",
  ABSCISSA_AGENT_DATA: {},
};
const route = (
  path: string,
  headers: Record<string, string> = {},
  method = "GET",
) => agentRoute(new Request(origin + path, { method, headers }), env);
describe("Abscissa agent account boundary", () => {
  it("rejects unconfigured, mismatched and temporary deployments", () => {
    expect(configuration(env, origin)).not.toBeNull();
    for (const key of Object.keys(env))
      expect(configuration({ ...env, [key]: undefined }, origin)).toBeNull();
    expect(configuration(env, "https://admin.abscissa.dev")).toBeNull();
    for (const value of [
      origin,
      "http://id.example.org",
      "https://id.example.org/path",
      "https://app.vercel.app",
      "https://name@id.example.org",
    ]) {
      expect(configuration({ ...env, AGENT_ISSUER: value }, origin)).toBeNull();
    }
  });
  it("pins disposable sign-in to the two approved issuer and site registrations", () => {
    const prod = "https://abscissa.dev";
    const stage = "https://agent-pilot.abscissa.dev";
    const beta = { ...env, AGENT_SITE_ORIGIN: prod, AGENT_DISPOSABLE_PILOT: "1",
      AGENT_ISSUER: "https://agent-issuer.vercel.app", AGENT_CLIENT_ID: "d955e8ed-b19c-4071-bdeb-48c02ca2eb5a" };
    expect(configuration(beta, prod)).not.toBeNull();
    expect(configuration({ ...beta, AGENT_SITE_ORIGIN: stage }, stage)).toBeNull();
    expect(configuration({ ...beta, AGENT_SITE_ORIGIN: stage, AGENT_CLIENT_ID: "e12fc6cf-5f61-4741-912a-44ae19f6b9a7" }, stage)).not.toBeNull();
    for (const change of [
      { AGENT_ENABLED: "0" }, { AGENT_DISPOSABLE_PILOT: "0" },
      { AGENT_CLIENT_ID: env.AGENT_CLIENT_ID }, { AGENT_ISSUER: "https://preview-agent-issuer.vercel.app" },
      { AGENT_ISSUER: "https://agent-issuer.vercel.app/other" },
    ]) expect(configuration({ ...beta, ...change }, prod)).toBeNull();
  });
  it("leaves all personal and admin routes untouched", async () => {
    for (const path of [
      "/",
      "/workspace",
      "/account",
      "/admin",
      "/api/auth/github",
      "/api/auth/session",
      "/api/teams",
    ]) {
      expect(await route(path)).toBeNull();
    }
    for (const cookie of ["gr_session=human", "sb-example-auth-token=human"]) {
      expect((await route("/auth/agent/status", { cookie }))?.status).toBe(404);
      expect(await route("/workspace", { cookie })).toBeNull();
    }
  });
  it("requires a same-site top-level link and first-party form posts", async () => {
    expect((await route("/auth/agent/start"))?.status).toBe(403);
    for (const path of [
      "logout",
      "save/nx-console-18-95-0",
      "remove/solidity-pro",
    ]) {
      expect((await route("/auth/agent/" + path, {}, "POST"))?.status).toBe(
        403,
      );
      expect(
        (
          await route(
            "/auth/agent/" + path,
            { origin, "sec-fetch-site": "same-origin" },
            "POST",
          )
        )?.status,
      ).toBe(401);
    }
  });
  it("clears an incomplete sign-in and returns to a clean, non-cacheable URL", async () => {
    const response = await route("/auth/agent/callback");
    expect(response?.status).toBe(303);
    expect(response?.headers.get("location")).toBe(
      origin + "/account?error=agent_unavailable",
    );
    expect(response?.headers.get("cache-control")).toContain("no-store");
    expect(response?.headers.get("set-cookie")).toContain("Max-Age=0");
  });
  it("uses the regular workspace shell and requires a dedicated session for saved research", async () => {
    const cookie = "__Host-gr_agent=" + "a".repeat(64);
    expect(await route("/workspace", { cookie })).toBeNull();
    expect((await route("/auth/agent/workspace"))?.status).toBe(401);
    expect((await route("/auth/agent/workspace", {cookie: cookie + "; gr_session=human"}))?.status).toBe(404);
    const statement = {
      bind: () => statement,
      first: async () => ({ account: "synthetic", expires: 12345 }),
      all: async () => ({ results: [{ report: "solidity-pro" }, { report: "unknown" }] }),
    };
    const response = await agentRoute(new Request(origin + "/auth/agent/workspace", { headers: {cookie} }),
      { ...env, ABSCISSA_AGENT_DATA: { prepare: () => statement } });
    expect(response?.headers.get("cache-control")).toContain("no-store");
    expect(await response?.json()).toEqual({ saved: ["solidity-pro"], expires: 12345, readOnly: false });
  });
});

it("advertises agent login only on the private configured account lookup", async () => {
  const lookup = (cookie = "", config = env, query = "?account=1") =>
    accountProviders(new Request(origin + "/api/auth/session" + query, { headers: { cookie } }),
      config, Response.json({ user: null }, { headers: { "Set-Cookie": "test=1" } }));
  const fresh = lookup();
  expect(fresh.headers.get("X-Abscissa-Agent")).toBe("1");
  expect(fresh.headers.get("Cache-Control")).toBe("private, no-store");
  expect(fresh.headers.get("Set-Cookie")).toBe("test=1");
  expect(await fresh.json()).toEqual({ user: null });
  for (const hidden of [lookup("gr_session=yes"), lookup("sb-demo=yes"),
    lookup("", { ...env, AGENT_ENABLED: "0" }), lookup("", env, "")])
    expect(hidden.headers.has("X-Abscissa-Agent")).toBe(false);
});

it("drains sign-in without hiding existing agent workspaces or personal login", async () => {
  const draining = { ...env, AGENT_TRAFFIC: "draining" };
  for (const op of ["status", "start"])
    expect((await agentRoute(new Request(origin + "/auth/agent/" + op), draining))?.status).toBe(503);
  expect((await agentRoute(new Request(origin + "/auth/agent/workspace"), draining))?.status).toBe(401);
  expect(accountProviders(new Request(origin + "/api/auth/session?account=1"), draining, Response.json({})).headers.has("X-Abscissa-Agent")).toBe(false);
  expect(configuration({ ...env, AGENT_TRAFFIC: "paused" }, origin)).toBeNull();
  expect(configuration({ ...env, AGENT_ACCESS: "invalid" }, origin)).toBeNull();
  expect(configuration({ ...env, AGENT_GENERATION: "2" }, origin)?.tenant).not.toBe(configuration(env, origin)?.tenant);
});

it("enforces view-only access on both write actions while retaining logout", async () => {
  let writes = 0;
  const stmt = { bind: () => stmt, first: async () => ({ account: "demo" }), run: async () => { writes++; } };
  const post = (action: string) => agentRoute(new Request(origin + "/auth/agent/" + action, {
    method: "POST", headers: { origin, "sec-fetch-site": "same-origin", cookie: "__Host-gr_agent=" + "a".repeat(64) }
  }), { ...env, AGENT_ACCESS: "view", ABSCISSA_AGENT_DATA: { prepare: () => stmt } });
  for (const op of ["save", "remove"]) expect((await post(op + "/solidity-pro"))?.status).toBe(403);
  expect(writes).toBe(0);
  expect((await post("logout"))?.status).toBe(303);
  expect(writes).toBe(1);
});
