import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  privateDb: vi.fn(),
  prepare: vi.fn(),
  first: vi.fn(),
  run: vi.fn(),
  batch: vi.fn(),
  serviceDb: vi.fn(),
  legacySelect: vi.fn(),
  legacyUpdate: vi.fn(),
  legacyInsert: vi.fn(),
  publicDb: vi.fn(),
  lookup: vi.fn(),
  beginGate:vi.fn(),assertGate:vi.fn(),
  authenticated: vi.fn(),
  requireTeamRole: vi.fn(),
  entitlement: vi.fn(),
  workspaceState: vi.fn(),
  save: vi.fn(),
  AuthenticationError: class AuthenticationError extends Error {},
  EntitlementError: class EntitlementError extends Error {},
}));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: mocks.context }));
vi.mock("@/lib/cloudflarePrivate", () => ({ privateDb: mocks.privateDb, newId: () => "fixture-key-id", nowIso: () => "2026-12-24T00:00:00.000Z" }));
vi.mock("@/lib/auth", () => ({ AuthenticationError: mocks.AuthenticationError, authenticated: mocks.authenticated }));
vi.mock("@/lib/entitlements", () => ({ EntitlementError: mocks.EntitlementError, workspaceEntitlements: mocks.entitlement }));
vi.mock("@/lib/supabase", () => ({ serviceDb: mocks.serviceDb, publicDb: mocks.publicDb }));
vi.mock("@/lib/teams", () => ({ requireTeamRole: mocks.requireTeamRole }));
vi.mock("@/lib/teamApiError", () => ({ teamApiError: () => ({ status: 503, error: "Unavailable" }) }));
vi.mock("@/lib/gateLookup", () => ({ isValidGateCheck: () => true, lookupGateVerdict: mocks.lookup,
  beginGateLookupSession:mocks.beginGate,assertGateLookupSessionCurrent:mocks.assertGate,GateLookupUnavailableError:class extends Error{} }));
vi.mock("@/lib/cloudflareWorkspace", () => ({ getWorkspaceState: mocks.workspaceState, saveState: mocks.save }));

import { parseScopes } from "./cloudflareApiKeys";
import { hashApiKey } from "./apiKeys";
import { POST as issue } from "@/app/api/teams/[id]/api-keys/route";
import { POST as gate } from "@/app/api/gate/bulk/route";
import { POST as collect } from "@/app/api/collector/capabilities/route";

const teamContext = { params: Promise.resolve({ id: "fixture-team" }) };
const mockCredential = "synthetic-unit-credential-not-an-issued-key";
const request = (body: unknown) => new Request("https://example.invalid", {
  method: "POST", headers: { Authorization: "Bearer " + mockCredential, "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const gateRequest = () => request({ checks: [{ extension: "fixture.extension", version: "1.0.0" }] });
const match = (scopes_json: unknown, overrides: Record<string, unknown> = {}) => ({ id: "fixture-key", team_id: "fixture-team", scopes_json, revoked_at: null, expires_at: null, ...overrides });
const successfulWrite = { success: true, meta: { changes: 1 } };
const selectLegacy = () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.legacySelect, is: async () => ({ count: 0, error: null }) }) }), update: () => ({ eq: mocks.legacyUpdate }), insert: mocks.legacyInsert });
const collectorFixture = { inventory: { device: { id: "fixture-device", name: "Fixture", platform: "linux" }, reported_at: "2026-12-24T00:00:00.000Z", extensions: [{ extension_id: "fixture.extension", version: "1.0.0", registry: "vs-marketplace", artifact_sha256: null }] }, graph: { subjects: [{ id: "mcp_server:fixture", kind: "mcp_server", name: "Fixture MCP", version: "1", publisher: "Fixture", artifactSha256: null, evidenceState: "observed", observedAt: "2026-12-24T00:00:00.000Z", capabilities: ["network"], source: "collector" }], relationships: [] } };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockReturnValue({ env: { ABSCISSA_SCAN_DATA: {} } });
  mocks.prepare.mockImplementation((sql: string) => ({
    bind: (...args: unknown[]) => ({ first: () => mocks.first(sql, args), run: () => mocks.run(sql, args) }),
  }));
  mocks.privateDb.mockReturnValue({ prepare: mocks.prepare, batch: mocks.batch });
  mocks.first.mockImplementation((sql: string) => Promise.resolve(sql.includes("COUNT(*)") ? { count: 0 } : match('["gate:read"]')));
  mocks.run.mockResolvedValue(successfulWrite);
  mocks.batch.mockResolvedValue([successfulWrite, successfulWrite]);
  mocks.publicDb.mockReturnValue({});
  mocks.lookup.mockResolvedValue({ verdict: "pass" });
  mocks.beginGate.mockResolvedValue({generation:"fixture-generation"});mocks.assertGate.mockResolvedValue(undefined);
  mocks.authenticated.mockResolvedValue({ user: { id: "fixture-user" }, provider: "cloudflare" });
  mocks.requireTeamRole.mockResolvedValue(undefined);
  mocks.entitlement.mockResolvedValue({ plan: "team" });
  mocks.serviceDb.mockReturnValue({ from: selectLegacy });
  mocks.legacySelect.mockResolvedValue({ data: { id: "legacy-key", team_id: "legacy-team", revoked_at: null }, error: null });
  mocks.legacyUpdate.mockResolvedValue({});
  mocks.legacyInsert.mockImplementation((input) => ({ select: () => ({ single: async () => ({data:{id:"legacy-issuance", label:input.label, key_prefix:input.key_prefix},error:null}) }) }));
  mocks.workspaceState.mockResolvedValue({ inventory: { devices: [], installations: [], last_import_at: null }, capability_graph: null, audit: [] });
  mocks.save.mockResolvedValue(undefined);
});

describe("stored machine scopes enforce actual gate and collector routes", () => {
  it.each([null, "", "not-json", "null", "{}", "[]", '["unknown"]', '["gate:read","unknown"]', '["gate:read",null]'])("fails closed for malformed stored scope shape %s", async (value) => {
    expect(parseScopes(value)).toEqual([]);
    mocks.first.mockResolvedValue(match(value));
    expect((await gate(gateRequest())).status).toBe(401);
    expect((await collect(request(collectorFixture))).status).toBe(401);
    expect(mocks.serviceDb).not.toHaveBeenCalled();
    expect(mocks.batch).not.toHaveBeenCalled();
    expect(mocks.lookup).not.toHaveBeenCalled();
    expect(mocks.beginGate).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("keeps gate-only and collector-only scopes distinct at the real route entry points", async () => {
    mocks.first.mockResolvedValue(match('["gate:read"]'));
    expect((await gate(gateRequest())).status).toBe(200);
    expect(mocks.first).toHaveBeenCalledWith(expect.stringContaining("WHERE key_hash=?"), [hashApiKey(mockCredential)]);
    expect((await collect(request(collectorFixture))).status).toBe(401);
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.lookup.mockClear();
    mocks.first.mockResolvedValue(match('["collector:write"]'));
    expect((await gate(gateRequest())).status).toBe(401);
    expect(mocks.lookup).not.toHaveBeenCalled();
    expect((await collect(request(collectorFixture))).status).toBe(202);
    expect(mocks.save).toHaveBeenCalledWith("fixture-team", expect.any(Object));
  });

  it("keeps the documented explicitly stored full scope valid", async () => {
    mocks.first.mockResolvedValue(match('["gate:read","collector:write"]'));
    expect((await gate(gateRequest())).status).toBe(200);
    expect((await collect(request(collectorFixture))).status).toBe(202);
  });

  it("never falls through to the legacy provider for a matching revoked or expired key", async () => {
    mocks.first.mockResolvedValue(match('["gate:read","collector:write"]', { revoked_at: "2026-12-23T00:00:00.000Z" }));
    expect((await gate(gateRequest())).status).toBe(401);
    expect((await collect(request(collectorFixture))).status).toBe(401);
    expect(mocks.serviceDb).not.toHaveBeenCalled();
    expect(mocks.batch).not.toHaveBeenCalled();
  });

  it.each(["malformed","9999-invalid","2026-02-30T00:00:00Z","2026-12-24T00:00:00Z","2026-12-23T23:59:59.999Z"])("rejects invalid or expired timestamp %s without legacy fallback", async (expires_at) => {
    mocks.first.mockResolvedValue(match('["gate:read"]', {expires_at}));
    expect((await gate(gateRequest())).status).toBe(401);
    expect(mocks.batch).not.toHaveBeenCalled();
    expect(mocks.serviceDb).not.toHaveBeenCalled();
  });

  it.each(["2026-12-24T00:00:01Z","2026-12-24T00:00:00.001Z"])("accepts valid UTC future expiry %s", async (expires_at) => {
    mocks.first.mockResolvedValue(match('["gate:read"]', {expires_at}));
    expect((await gate(gateRequest())).status).toBe(200);
  });

  it.each([[], [successfulWrite], [successfulWrite, {success:false,meta:{changes:1}}], [successfulWrite, {success:true,meta:{changes:0}}], [{meta:{changes:1}},successfulWrite]].map(value=>[value]))("denies unconfirmed accounting results %j", async (results) => {
    mocks.batch.mockResolvedValue(results);
    expect((await gate(gateRequest())).status).toBe(503);
    expect(mocks.lookup).not.toHaveBeenCalled();
    expect(mocks.serviceDb).not.toHaveBeenCalled();
  });

  it("fails unavailable when configured D1 lookup or accounting fails, without legacy fallback", async () => {
    mocks.first.mockRejectedValueOnce(new Error("fixture storage failure"));
    expect((await gate(gateRequest())).status).toBe(503);
    mocks.first.mockResolvedValue(match('["gate:read"]'));
    mocks.batch.mockRejectedValueOnce(new Error("fixture accounting failure"));
    expect((await gate(gateRequest())).status).toBe(503);
    mocks.privateDb.mockImplementationOnce(() => { throw new Error("fixture binding failure"); });
    expect((await gate(gateRequest())).status).toBe(503);
    expect(mocks.serviceDb).not.toHaveBeenCalled();
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

  it("retains only legacy gate access when D1 is absent or truly has no match", async () => {
    mocks.context.mockImplementation(() => { throw new Error("legacy deployment"); });
    expect((await gate(gateRequest())).status).toBe(200);
    expect((await collect(request(collectorFixture))).status).toBe(401);
    mocks.context.mockReturnValue({ env: { ABSCISSA_SCAN_DATA: {} } });
    mocks.first.mockResolvedValue(null);
    expect((await gate(gateRequest())).status).toBe(200);
    expect((await collect(request(collectorFixture))).status).toBe(401);
    expect(mocks.save).not.toHaveBeenCalled();
  });
});

describe("workspace API key creation validates requested scopes", () => {
  it.each([null, "", [], {}, "gate:read", ["unknown"], ["gate:read", "unknown"]].map(value => [value]))("rejects malformed scope input %j without writing", async (scopes) => {
    expect((await issue(request({label: "fixture", scopes}), teamContext)).status).toBe(400);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each([["gate:read"], ["collector:write"]])("stores only the explicitly requested single permission %s", async (scope) => {
    const result = await issue(request({label:"fixture", scopes:[scope]}), teamContext);
    expect(result.status).toBe(201);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    const apiKey = (await result.json()).api_key;
    expect(apiKey.scopes).toEqual([scope]);
    expect(mocks.run).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO app_workspace_api_keys"), expect.arrayContaining([JSON.stringify([scope]), hashApiKey(apiKey.key)]));
    expect(mocks.run.mock.calls[0][1]).not.toContain(apiKey.key);
  });

  it.each([{success:false,meta:{changes:1}}, {success:true,meta:{changes:0}}, {meta:{changes:1}}])("does not return a raw key when insertion is not confirmed %j", async (result) => {
    mocks.run.mockResolvedValue(result);
    const response = await issue(request({label:"fixture",scopes:["gate:read"]}), teamContext);
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty("api_key");
  });

  it("keeps label-only existing Cloudflare clients compatible with explicitly stored full scopes", async () => {
    const result = await issue(request({label:"fixture"}), teamContext);
    expect(result.status).toBe(201);
    expect((await result.json()).api_key.scopes).toEqual(["gate:read","collector:write"]);
    expect(mocks.run).toHaveBeenCalledWith(expect.any(String), expect.arrayContaining(['["gate:read","collector:write"]']));
  });

  it("legacy creation advertises only gate permission for both label-only and explicit gate clients", async () => {
    mocks.authenticated.mockResolvedValue({ user: { id: "fixture-user" }, provider: "supabase" });
    for (const body of [{label:"fixture"}, {label:"fixture",scopes:["gate:read"]}]) {
      const result = await issue(request(body), teamContext);
      expect(result.status).toBe(201);
      expect(result.headers.get("cache-control")).toBe("private, no-store");
      const key = (await result.json()).api_key;
      expect(key.scopes).toEqual(["gate:read"]);
      expect(mocks.legacyInsert).toHaveBeenLastCalledWith(expect.objectContaining({ key_hash: hashApiKey(key.key) }));
    }
  });

  it("rejects collector scope requests from the legacy workspace rather than issuing a broader key", async () => {
    mocks.authenticated.mockResolvedValue({ user: { id: "fixture-user" }, provider: "supabase" });
    expect((await issue(request({label:"fixture",scopes:["collector:write"]}), teamContext)).status).toBe(400);
    expect(mocks.serviceDb).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });
});
