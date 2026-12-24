import { beforeEach, describe, expect, it, vi } from "vitest";

const { getBadgeDecision, getPublicVersionSummary, getPublicAnalysisHistory, getPublicInventory, getPublishedVersionScanProduct, listCatalog, lookupGateVerdict, isValidGateCheck, rankAlternatives, publicDb, getActiveRuleCatalog, getPublicStatus, mcpOAuthToken } = vi.hoisted(() => ({
  getBadgeDecision: vi.fn(),
  getPublicVersionSummary: vi.fn(),
  getPublicAnalysisHistory: vi.fn(),
  getPublicInventory: vi.fn(),
  getPublishedVersionScanProduct: vi.fn(),
  listCatalog: vi.fn(),
  lookupGateVerdict: vi.fn(),
  isValidGateCheck: vi.fn(),
  rankAlternatives: vi.fn(),
  publicDb: vi.fn(),
  getActiveRuleCatalog: vi.fn(),
  getPublicStatus: vi.fn(),
  mcpOAuthToken: vi.fn(),
}));

vi.mock("@/lib/productData", () => ({ getBadgeDecision, getPublicVersionSummary, getPublicAnalysisHistory, getPublicInventory, getPublishedVersionScanProduct, listCatalog }));
vi.mock("@/lib/gateLookup", () => ({ lookupGateVerdict, isValidGateCheck }));
vi.mock("@/lib/alternatives", () => ({ rankAlternatives }));
vi.mock("@/lib/supabase", () => ({ publicDb }));
vi.mock("@/lib/trustTiers", () => ({ deriveTrustTier: vi.fn(() => ({ tier: "verified", summary: "Verified" })) }));
vi.mock("@/lib/activeRuleCatalog", () => ({ getActiveRuleCatalog }));
vi.mock("@/lib/publicStatus", () => ({ getPublicStatus }));
vi.mock("@/lib/mcpOAuth", () => ({ mcpOAuthToken }));

import { GET, OPTIONS, POST } from "./route";

function request(body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://abscissa.dev/api/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("public MCP endpoint", () => {
  beforeEach(() => {
    delete process.env.MCP_ACCESS_TOKEN;
    delete process.env.MCP_REQUIRE_AUTH;
    vi.clearAllMocks();
    isValidGateCheck.mockReturnValue(true);
    mcpOAuthToken.mockResolvedValue(null);
  });

  it("advertises read-only tools with schemas and safety annotations", async () => {
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(response.headers.get("mcp-protocol-version")).toBe("2025-06-18");
    expect(body.result.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "check_extension_risk", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "find_reputable_alternatives", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "search_vscode_extensions", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "get_extension_release", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "compare_extension_releases", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "list_published_extension_scans", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "get_guardrails_analysis_rules", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "get_workspace_extension_inventory", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "get_workspace_capability_graph", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "get_workspace_capability_policy", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
      expect.objectContaining({ name: "get_workspace_security_posture", annotations: expect.objectContaining({ readOnlyHint: true }), outputSchema: expect.any(Object) }),
    ]));
  });

  it("publishes public product resources and guided review prompts", async () => {
    const resourcesResponse = await POST(request({ jsonrpc: "2.0", id: 1, method: "resources/list" }));
    const resources = await resourcesResponse.json();
    expect(resources.result.resources).toEqual(expect.arrayContaining([
      expect.objectContaining({ uri: "guardrails://product/overview", mimeType: "text/markdown" }),
      expect.objectContaining({ uri: "guardrails://analysis/evidence-boundary" }),
    ]));

    const readResponse = await POST(request({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "guardrails://analysis/evidence-boundary" } }));
    await expect(readResponse.json()).resolves.toMatchObject({ result: { contents: [expect.objectContaining({ text: expect.stringContaining("unreviewed") })] } });

    const promptResponse = await POST(request({ jsonrpc: "2.0", id: 3, method: "prompts/get", params: { name: "review_vscode_extension", arguments: { extension: "ms-python.python", version: "1.2.3" } } }));
    await expect(promptResponse.json()).resolves.toMatchObject({ result: { messages: [expect.objectContaining({ content: expect.objectContaining({ text: expect.stringContaining("ms-python.python version 1.2.3") }) })] } });
    const policyPrompt = await POST(request({ jsonrpc: "2.0", id: 4, method: "prompts/get", params: { name: "review_workspace_capability_policy", arguments: { workspace_id: "workspace-1" } } }));
    await expect(policyPrompt.json()).resolves.toMatchObject({ result: { messages: [expect.objectContaining({ content: expect.objectContaining({ text: expect.stringContaining("export hash") }) })] } });
  });

  it("uses only published exact evidence for anonymous resources and comparisons", async () => {
    getPublishedVersionScanProduct.mockResolvedValue(null);
    const evidence = await POST(request({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "guardrails://extensions/p.ext/versions/1/evidence" } }));
    const comparison = await POST(request({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "compare_extension_releases", arguments: { extension: "p.ext", from_version: "1", to_version: "2" } } }));
    expect(getPublishedVersionScanProduct).toHaveBeenCalledWith("p.ext", "1");
    expect(getPublishedVersionScanProduct).toHaveBeenCalledWith("p.ext", "2");
    expect([evidence.status, comparison.status]).toEqual([200, 200]);
    expect(await evidence.json()).toMatchObject({ error: { code: -32602 } });
  });

  it("advertises and serves bounded exact-release evidence resources", async () => {
    const templatesResponse = await POST(request({ jsonrpc: "2.0", id: 1, method: "resources/templates/list" }));
    await expect(templatesResponse.json()).resolves.toMatchObject({ result: { resourceTemplates: [expect.objectContaining({ uriTemplate: "guardrails://extensions/{extension}/versions/{version}/evidence", mimeType: "application/json" })] } });

    getPublishedVersionScanProduct.mockResolvedValue({
      scan: { id: "scan-1", analysis_status: "complete", extension_id: "ms-python.python", version: "1.2.3", artifact_sha256: "a".repeat(64), decision: "review", source_preview: "must not export" },
      findings: [{ rule_id: "network", summary: "Network access", raw_evidence: "must not export" }],
    });
    const response = await POST(request({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "guardrails://extensions/ms-python.python/versions/1.2.3/evidence" } }));
    const body = await response.json();
    const payload = JSON.parse(body.result.contents[0].text);
    expect(payload).toMatchObject({ schema_version: "guardrails-mcp-release-evidence-v1", identity: { artifact_sha256: "a".repeat(64) }, findings: [{ rule_id: "network" }] });
    expect(JSON.stringify(payload)).not.toContain("must not export");
  });

  it("refuses an exact-release resource without a completed public analysis", async () => {
    getPublishedVersionScanProduct.mockResolvedValue({ scan: { analysis_status: "incomplete" } });
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "guardrails://extensions/ms-python.python/versions/1.2.3/evidence" } }));
    await expect(response.json()).resolves.toMatchObject({ error: { code: -32602, message: expect.stringContaining("No completed public analysis") } });
  });

  it("challenges unauthenticated workspace calls with protected-resource metadata", async () => {
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_workspace_extension_inventory", arguments: { workspace_id: "workspace-id" } } }));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("oauth-protected-resource/api/mcp");
    expect(response.headers.get("www-authenticate")).toContain("workspace:read");
  });

  it("serves the full public extension-analysis surface through structured tools", async () => {
    listCatalog.mockResolvedValue([{ id: "ms-python.python", display_name: "Python", publisher: "Microsoft", publisher_verified: true }]);
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_vscode_extensions", arguments: { query: "python" } } }));
    const body = await response.json();
    expect(body.result.structuredContent).toMatchObject({ query: "python", extensions: [expect.objectContaining({ extension: "ms-python.python" })] });
  });

  it("compares two exact releases and fails closed when the candidate is unreviewed", async () => {
    getPublishedVersionScanProduct.mockResolvedValueOnce({ scan: { id: "scan-old", decision: "allow", severity: "low", coverage_percent: 100, artifact_sha256: "a".repeat(64) }, findings: [{ rule_id: "network-request" }] }).mockResolvedValueOnce({ version: { version: "2.0.0" }, scan: null, findings: [] });
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "compare_extension_releases", arguments: { extension: "sample.extension", from_version: "1.0.0", to_version: "2.0.0" } } }));
    await expect(response.json()).resolves.toMatchObject({ result: { structuredContent: { from: { analysis_state: "analyzed", decision: "allow" }, to: { analysis_state: "unreviewed" }, changes: { artifact_sha256: true, removed_finding_ids: ["network-request"] }, recommendation: "needs human review" } } });
  });

  it("requires the configured early-access bearer token", async () => {
    process.env.MCP_ACCESS_TOKEN = "early-access-secret";
    const unauthorized = await POST(request({ jsonrpc: "2.0", id: 1, method: "ping" }));
    const authorized = await POST(request({ jsonrpc: "2.0", id: 1, method: "ping" }, { Authorization: "Bearer early-access-secret" }));
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("www-authenticate")).toContain("Bearer");
    expect(authorized.status).toBe(200);
  });

  it("accepts a valid OAuth workspace token when the early-access token is configured", async () => {
    process.env.MCP_ACCESS_TOKEN = "early-access-secret";
    mcpOAuthToken.mockResolvedValue({ userId: "user-1", clientId: "client-1", scopes: ["workspace:read"], resource: "https://abscissa.dev/api/mcp", expiresAt: "2026-10-22T12:00:00.000Z" });

    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "ping" }, { Authorization: "Bearer mcp_access_workspace" }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ result: {} });
  });

  it("fails closed when authentication is required without a configured token", async () => {
    process.env.MCP_REQUIRE_AUTH = "true";
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "ping" }));
    expect(response.status).toBe(503);
  });

  it("rejects oversized streamed payloads before JSON-RPC dispatch", async () => {
    const response = await POST(request("x".repeat(64 * 1024 + 1)));
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({ error: { code: -32600 } });
  });

  it("rejects malformed JSON-RPC envelopes before dispatch", async () => {
    const invalidMessages = [
      { jsonrpc: "1.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: { unexpected: true }, method: "ping" },
      { jsonrpc: "2.0", id: 1, method: "" },
      { jsonrpc: "2.0", id: 1, method: "ping", params: [] },
    ];

    for (const message of invalidMessages) {
      const response = await POST(request(message));
      await expect(response.json()).resolves.toMatchObject({ error: { code: -32600 } });
    }
  });

  it("keeps the endpoint stateless and advertises supported methods", async () => {
    expect((await GET()).status).toBe(405);
    const options = OPTIONS();
    expect(options.status).toBe(204);
    expect(options.headers.get("allow")).toBe("POST, OPTIONS");
  });
});
