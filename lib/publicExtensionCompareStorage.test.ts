import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildRegistryImportSql } from "@/scripts/import-public-registry-d1.mjs";

const context = vi.hoisted(() => vi.fn());
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: context }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
import { handlePublicExtensionCompare } from "./publicExtensionCompareHandler";

type Value = string | number | null;
type Statement = { all(...args: Value[]): Record<string, Value>[]; get(...args: Value[]): Record<string, Value> | undefined };
type Database = { exec(sql: string): void; prepare(sql: string): Statement; close(): void };
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Database };
let db: Database;
let queries: string[];
const id = "redhat.fabric8-analytics";
const scanId = "02dbeb9d-d7a9-4dac-b9fa-52358078e54b";
const digest = "ea3c3cb87b89be1e0cebf198a743be5b89882b7f2c2bb1269ec1423815e57a41";
const pin = { id, version: "1.1.0", scanId, sha256: digest, registry: "vs-marketplace", platform: "universal" };
const time = "2026-12-01T00:00:00.000Z";

function publish(generation: string, scan: string, sha: string) {
  const publication = { release_id: generation, policy_version: "policy", ruleset_version: "rules",
    score_schema_version: "2", scanner_build: "b".repeat(40), accuracy_gate_corpus_id: "corpus",
    accuracy_gate_corpus_version: "1", accuracy_gate_sha256: "a".repeat(64) };
  const item = { scan_id: scan, extension_id: id, version: pin.version, decision: "allow",
    scanner_build: publication.scanner_build, ruleset_version: publication.ruleset_version,
    coverage_percent: 100, artifact_sha256: sha, registry: pin.registry,
    artifact_identity: { extension_id: id, version: pin.version, sha256: sha, registry: pin.registry, target_platform: pin.platform },
    capability_assessment: { matched: ["outbound_network"] } };
  const snapshot = { schema_version: 1, generated_at: time, metrics: {}, feed: [],
    inventory: { publication, items: [item] }, history: [], catalog: [], benchmark: { rows: [] },
    products: { [id]: { extension: { id }, versions: [{ version: pin.version }], scans: [] } } };
  const built = buildRegistryImportSql(snapshot, { publicationId: generation, createdAt: time });
  for (const sql of built.statements) if (!sql.startsWith("DELETE FROM ")) db.exec(sql);
}
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const migration of ["0001_public_registry.sql", "0002_chunk_public_registry.sql", "0003_atomic_public_registry.sql"])
    db.exec(readFileSync(new URL("../d1/migrations/" + migration, import.meta.url), "utf8"));
  queries = [];
  const prepare = (sql: string) => {
    const execute = (args: Value[], first: boolean) => {
      queries.push(sql);
      const stmt = db.prepare(sql);
      return first ? stmt.get(...args) ?? null : { results: stmt.all(...args) };
    };
    const methods = (args: Value[]) => ({ all: async () => execute(args, false), first: async () => execute(args, true) });
    return { ...methods([]), bind: (...args: Value[]) => methods(args) };
  };
  context.mockReturnValue({ env: { ABSCISSA_REGISTRY: { prepare },
    PUBLIC_EXTENSION_LOOKUP_LIMIT: { limit: async () => ({ success: true }) } } });
});
afterEach(() => { db.close(); context.mockReset(); });

async function lookup(overrides: Partial<typeof pin> = {}) {
  const query = new URLSearchParams({ ...pin, ...overrides });
  return handlePublicExtensionCompare(new Request("https://example.test/api/public/extension-compare?" + query,
    { headers: { "cf-connecting-ip": "192.0.2.1" } }));
}
it("reads compact public membership and preserves correction provenance across reissue", async () => {
  publish("first", scanId, digest);
  const response = await lookup();
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.items[0].column.notice.state).toBe("corrected");
  expect(body.items[0].column.assessmentCurrent).toBe(false);
  expect(body.items[0].column.passport.categories.some((c: { state: string }) => c.state === "unknown")).toBe(true);
  publish("second", "replacement", "b".repeat(64));
  expect((await lookup()).status).toBe(404);
  expect((await lookup({ scanId: "replacement", sha256: "b".repeat(64) })).status).toBe(200);
  expect(queries.some(sql => sql.includes("FROM registry_section_chunks_v2"))).toBe(true);
});
it("refuses legacy inventory when compact metadata is absent", async () => {
  publish("legacy", scanId, digest);
  db.prepare("DELETE FROM registry_section_chunks_v2 WHERE publication_id=? AND (section='extension-meta-index' OR section LIKE 'extension-meta:%')").all("legacy");
  expect((await lookup()).status).toBe(503);
});
