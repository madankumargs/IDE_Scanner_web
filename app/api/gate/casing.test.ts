import { createRequire } from "node:module";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { GET } from "./route";
import { POST as bulk } from "./bulk/route";
import { POST as mcp } from "../mcp/route";

const context = vi.hoisted(() => vi.fn());
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: context }));
vi.mock("@/lib/apiKeyAuth", () => ({ authenticatedByApiKey: async () => ({ teamId: "fixture" }) }));
vi.mock("@/lib/mcpOAuth", () => ({ mcpOAuthToken: async () => null }));

// Run the production generation reads and notice SQL against an isolated database.
type SqlValue = string | number;
type Sqlite = {
  exec(sql: string): void;
  prepare(sql: string): {
    all(...args: SqlValue[]): unknown[];
    get(...args: SqlValue[]): unknown;
    run(...args: SqlValue[]): unknown;
  };
  close(): void;
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };
const db = new DatabaseSync(":memory:");
const binding = {
  prepare(sql: string) {
    const statement = db.prepare(sql);
    const query = (...args: SqlValue[]) => ({
      all: async () => ({ success: true, results: statement.all(...args) }),
      first: async () => statement.get(...args) ?? null,
    });
    return { ...query(), bind: query };
  },
};
const version = "1.2.3";
const ids = ["A_B.Tool", "a_b.tool"];
beforeAll(() => {
  vi.stubEnv("MCP_REQUIRE_AUTH", "");
  vi.stubEnv("MCP_ACCESS_TOKEN", "");
  context.mockReturnValue({ env: { ABSCISSA_REGISTRY: binding, ABSCISSA_SCAN_DATA: binding } });
  db.exec(`
    CREATE TABLE registry_publication_state(state_key TEXT, publication_id TEXT);
    INSERT INTO registry_publication_state VALUES ('active','fixture-1');
    CREATE TABLE registry_section_chunks_v2(publication_id TEXT, section TEXT, chunk_index INTEGER, payload TEXT);
    CREATE TABLE app_report_notices(scan_id TEXT, extension_id TEXT, version TEXT, artifact_sha256 TEXT, state TEXT);
  `);
  const write = db.prepare("INSERT INTO registry_section_chunks_v2 VALUES ('fixture-1',?,0,?)");
  write.run("publication", JSON.stringify({
    release_id: "rel", policy_version: "p", ruleset_version: "r", score_schema_version: "s",
    scanner_build: "1".repeat(40), accuracy_gate_corpus_id: "corpus",
    accuracy_gate_corpus_version: "v1", accuracy_gate_sha256: "a".repeat(64),
  }));
  write.run("extension-meta-index", JSON.stringify({ schema_version: 1, extension_count: 1, release_count: 1 }));
  write.run("extension-meta:a_b.tool", JSON.stringify({
    schema_version: 1, extension_id: "a_b.tool", catalog: null,
    items: [{ extension_id: "A_B.Tool", version, scan_id: "blocked", artifact_sha256: "b".repeat(64),
      registry: "vs-marketplace", decision: "block", coverage_percent: 100, required_providers_complete: true,
      artifact_identity: { registry: "vs-marketplace", sha256: "b".repeat(64) },
      gate_relationship_review: { declared: 0, scanned: 0, required: false } }],
  }));
});
afterAll(() => { vi.unstubAllEnvs(); db.close(); });

const post = (path: string, data: unknown) => new Request("https://example.test" + path, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
});
const expected = { verdict: "fail", decision: "block", scan_id: "blocked",
  report: "/extensions/A_B.Tool/versions/1.2.3/scans/blocked" };

it.each(ids)("fails a blocked release with canonical report identity for %s", async extension => {
  const response = await GET(new Request(`https://example.test/api/gate?extension=${extension}&version=${version}`));
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ ...expected, extension });
});

it("keeps the same report when the first bulk check is lowercase", async () => {
  const checks = [...ids].reverse().map(extension => ({ extension, version }));
  const response = await bulk(post("/api/gate/bulk", { checks }));
  expect(response.status).toBe(200);
  expect((await response.json()).results).toMatchObject(checks.map(check => ({ ...check, ...expected })));
});

it.each(ids)("also blocks the exact MCP recommendation for %s", async extension => {
  const response = await mcp(post("/api/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "check_extension_risk", arguments: { extension, version } } }));
  expect(response.status).toBe(200);
  const result = JSON.parse((await response.json()).result.content[0].text);
  expect(result).toMatchObject({ verdict: "fail", decision: "block", recommendation: "do not recommend" });
});

it.each(["axb.tool&version=1.2.3", "a_b.tool&version=1.2.30"])("requires literal identity and exact version for %s", async query => {
  const response = await GET(new Request("https://example.test/api/gate?extension=" + query));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ verdict: "unreviewed", scan_id: null, report: null });
});
