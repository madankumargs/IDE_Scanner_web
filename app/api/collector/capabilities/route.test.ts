import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), state: vi.fn(), save: vi.fn(), newId: vi.fn(), now: vi.fn() }));
vi.mock("@/lib/apiKeyAuth", () => ({ authenticatedByApiKey: mocks.auth }));
vi.mock("@/lib/cloudflareWorkspace", () => ({ getWorkspaceState: mocks.state, saveState: mocks.save }));
vi.mock("@/lib/cloudflarePrivate", () => ({ newId: mocks.newId, nowIso: mocks.now }));

import { POST } from "./route";
import { WorkspaceConflictError } from "@/lib/workspaceConflict";

const body = { inventory: { device: { id: "laptop-1", name: "Developer laptop", platform: "linux" }, reported_at: "2026-10-21T10:00:00.000Z", extensions: [{ extension_id: "GitHub.copilot", version: "1.2.3", registry: "vs-marketplace", artifact_sha256: null }] }, graph: { subjects: [{ id: "mcp_server:github", kind: "mcp_server", name: "GitHub MCP", version: "1", publisher: "GitHub", artifactSha256: null, evidenceState: "observed", observedAt: "2026-10-21T10:00:00.000Z", capabilities: ["network"], source: "collector" }], relationships: [] } };

describe("capability collector API", () => {
  beforeEach(() => {
    mocks.auth.mockReset().mockResolvedValue({ teamId: "team-from-key", keyId: "key-1", provider: "cloudflare", scopes: ["collector:write"] });
    mocks.state.mockReset().mockResolvedValue({ inventory: { devices: [], installations: [], last_import_at: null }, capability_graph: null, audit: [] });
    mocks.save.mockReset().mockResolvedValue(undefined);
    mocks.newId.mockReset().mockReturnValueOnce("event-1").mockReturnValueOnce("receipt-1");
    mocks.now.mockReset().mockReturnValue("2026-10-21T10:01:00.000Z");
  });

  it("binds the snapshot to the API key workspace and saves an auditable receipt", async () => {
    const response = await POST(new Request("http://localhost/api/collector/capabilities", { method: "POST", body: JSON.stringify(body) }));
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({ accepted: true, workspace_id: "team-from-key", device_id: "laptop-1" });
    expect(mocks.auth).toHaveBeenCalledWith(expect.any(Request), "collector:write");
    expect(mocks.save.mock.calls[0][0]).toBe("team-from-key");
    expect(mocks.save.mock.calls[0][1].audit[0]).toMatchObject({ action: "collector_snapshot_ingested", actor_id: "api_key:key-1" });
  });

  it("does not allow a compatibility-provider key to write Cloudflare state", async () => {
    mocks.auth.mockResolvedValue({ teamId: "team-1", keyId: "key-1", provider: "supabase", scopes: ["collector:write"] });
    const response = await POST(new Request("http://localhost", { method: "POST", body: JSON.stringify(body) }));
    expect(response.status).toBe(503);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("rejects invalid collector payloads before persistence", async () => {
    const response = await POST(new Request("http://localhost", { method: "POST", body: JSON.stringify({}) }));
    expect(response.status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });
});


const key = "fixture-retry-key-123456";
const post = (value: unknown = body, receiptKey: string | null = key) => POST(new Request("http://localhost/api/collector/capabilities", {
  method: "POST", body: JSON.stringify(value), headers: receiptKey === null ? {} : { "Idempotency-Key": receiptKey }
}));
function empty() { return { inventory: { devices: [], installations: [], last_import_at: null }, capability_graph: null, audit: [] }; }

describe("collector retry receipt and stale snapshot safety", () => {
  beforeEach(() => {
    mocks.auth.mockReset().mockResolvedValue({ teamId: "team-from-key", keyId: "key-1", provider: "cloudflare", scopes: ["collector:write"] });
    mocks.state.mockReset().mockResolvedValue(empty());
    mocks.save.mockReset().mockResolvedValue(undefined);
    mocks.newId.mockReset().mockReturnValueOnce("event-1").mockReturnValueOnce("receipt-1").mockReturnValueOnce("event-2").mockReturnValueOnce("receipt-2");
    mocks.now.mockReset().mockReturnValue("2026-10-21T10:01:00.000Z");
  });
  it("returns the original receipt on exact replay after a newer observation without rewriting evidence", async () => {
    expect((await post()).status).toBe(202);
    const saved = structuredClone(mocks.save.mock.calls[0][1]);
    expect(JSON.stringify(saved)).not.toContain(key);
    mocks.state.mockResolvedValue(saved);
    const later = structuredClone(body);
    later.inventory.reported_at = "2026-10-22T10:00:00.000Z";
    later.inventory.extensions[0].version = "2.0.0";
    expect((await post(later, "fixture-next-key-123456")).status).toBe(202);
    const updated = structuredClone(mocks.save.mock.calls[1][1]);
    mocks.state.mockResolvedValue(updated);
    const replay = await post();
    expect(replay.status).toBe(202);
    expect(await replay.json()).toMatchObject({ duplicate: true, receipt_id: "receipt-1", reported_at: body.inventory.reported_at });
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(updated.inventory.installations[0].version).toBe("2.0.0");
    expect(updated.audit).toHaveLength(2);
    expect((await post(body, null)).status).toBe(409);
    expect(mocks.save).toHaveBeenCalledTimes(2);
  });
  it("rejects a reused key with different evidence and never returns a different principal's receipt", async () => {
    await post();
    const saved = structuredClone(mocks.save.mock.calls[0][1]);
    mocks.state.mockResolvedValue(saved);
    const changed = structuredClone(body); changed.inventory.extensions[0].version = "other";
    expect((await post(changed)).status).toBe(409);
    mocks.auth.mockResolvedValue({ teamId: "team-from-key", keyId: "different-key", provider: "cloudflare", scopes: ["collector:write"] });
    const other = await post();
    expect(other.status).toBe(409);
    expect(JSON.stringify(await other.json())).not.toContain("receipt-1");
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });
  it("rejects unkeyed equal-time changes after a keyed observation without rewriting state", async () => {
    expect((await post()).status).toBe(202);
    const saved = structuredClone(mocks.save.mock.calls[0][1]);
    mocks.state.mockResolvedValue(saved);
    const changed = structuredClone(body);
    changed.inventory.extensions[0].version = "2.0.0";
    expect((await post(changed, null)).status).toBe(409);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(saved.inventory.installations[0].version).toBe("1.2.3");
    expect(saved.audit).toHaveLength(1);
  });
  it("rejects exact unkeyed equal-time replay without writing a second audit record", async () => {
    expect((await post(body, null)).status).toBe(202);
    const saved = structuredClone(mocks.save.mock.calls[0][1]);
    mocks.state.mockResolvedValue(saved);
    expect((await post(body, null)).status).toBe(409);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(saved.audit).toHaveLength(1);
  });
  it("uses deterministic observation time for a missing or invalid generatedAt", async () => {
    expect((await post()).status).toBe(202);
    const saved = structuredClone(mocks.save.mock.calls[0][1]);
    expect(saved.capability_graph.generatedAt).toBe(body.inventory.reported_at);
    mocks.state.mockResolvedValue(saved);
    expect(await (await post()).json()).toMatchObject({ duplicate: true, receipt_id: "receipt-1" });
    const invalid = { ...body, graph: { ...body.graph, generatedAt: "not-a-timestamp" } };
    expect(await (await post(invalid)).json()).toMatchObject({ duplicate: true, receipt_id: "receipt-1" });
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });
  it("fingerprints valid explicit graph generation time as part of evidence", async () => {
    const explicit = { ...body, graph: { ...body.graph, generatedAt: "2026-10-21T09:59:00.000Z" } };
    expect((await post(explicit)).status).toBe(202);
    const saved = structuredClone(mocks.save.mock.calls[0][1]);
    expect(saved.capability_graph.generatedAt).toBe(explicit.graph.generatedAt);
    mocks.state.mockResolvedValue(saved);
    expect(await (await post(explicit)).json()).toMatchObject({ duplicate: true, receipt_id: "receipt-1" });
    expect((await post({ ...explicit, graph: { ...explicit.graph, generatedAt: "2026-10-21T09:58:00.000Z" } })).status).toBe(409);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });
  it("on CAS conflict re-reads the winner and returns only the matching committed receipt", async () => {
    await post();
    const winner = structuredClone(mocks.save.mock.calls[0][1]);
    mocks.save.mockClear().mockRejectedValueOnce(new WorkspaceConflictError());
    mocks.state.mockReset().mockResolvedValueOnce(empty()).mockResolvedValueOnce(winner);
    const retry = await post();
    expect(retry.status).toBe(202);
    expect(await retry.json()).toMatchObject({ duplicate: true, receipt_id: "receipt-1" });
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.state).toHaveBeenCalledTimes(2);
  });
  it("rejects malformed idempotency keys before workspace access", async () => {
    expect((await post(body, "short")).status).toBe(400);
    expect(mocks.state).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("preserves legacy no-header response and never creates a persisted key", async () => {
    const response = await post(body, null);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ accepted: true, duplicate: false, receipt_id: "receipt-1" });
    expect(mocks.save.mock.calls[0][1].collector_receipts).toBeUndefined();
  });
});
