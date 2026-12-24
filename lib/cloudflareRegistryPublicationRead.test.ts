import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildRegistryImportSql } from "@/scripts/import-public-registry-d1.mjs";
import { assertRegistryPublicationState, expectedRegistryPublication, REGISTRY_PUBLICATION_STATE_SQL } from "@/scripts/verify-public-registry-import.mjs";

const context = vi.hoisted(() => vi.fn());
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: context }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("server-only", () => ({}));

import { getPublicRegistryProduct } from "./publicRegistrySnapshot";

type SqlValue = string | number | null;
type SqlRow = Record<string, SqlValue>;
type SqliteFixture = {
  close(): void;
  exec(sql: string): void;
  prepare(sql: string): {
    get(...args: SqlValue[]): SqlRow | undefined;
    all(...args: SqlValue[]): SqlRow[];
    run(...args: SqlValue[]): unknown;
  };
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => SqliteFixture;
};
const migrations = ["0001_public_registry.sql", "0002_chunk_public_registry.sql", "0003_atomic_public_registry.sql"];
let db: SqliteFixture;
type Query = { sql: string; args: SqlValue[]; bytes: number; rows: number };
let queries: Query[];
const timestamp = "2026-12-01T00:00:00.000Z";
const digest = "a".repeat(64);
const scannerBuild = "b".repeat(40);
const id = "fixture.tool";
const remote = vi.fn();

function fixtureProduct(label: string) {
  return { extension: { id, display_name: label }, versions: [{ version: "1.0.0" }], scans: [] };
}

function snapshot(label: string, count = 1) {
  const publication = {
    release_id: "fixture-release-" + label, policy_version: "fixture-policy", ruleset_version: "fixture-rules",
    score_schema_version: "2", scanner_build: scannerBuild,
    accuracy_gate_corpus_id: "fixture-corpus", accuracy_gate_corpus_version: "1", accuracy_gate_sha256: digest,
  };
  const items = Array.from({ length: count }, (_, i) => ({
    scan_id: "fixture-scan-" + i, extension_id: i ? "fixture.other-" + i : id, version: "1.0.0",
    decision: "allow", scanner_build: scannerBuild, ruleset_version: publication.ruleset_version,
    coverage_percent: 100, artifact_sha256: digest, description: "x".repeat(1024),
  }));
  return {
    schema_version: 1, generated_at: timestamp, metrics: {}, feed: [],
    inventory: { publication, items }, history: [], catalog: [], benchmark: { rows: [] },
    products: { [id]: fixtureProduct(label) },
  };
}
function importFixture(label: string, count = 1, activate = true) {
  const input = snapshot(label, count);
  const built = buildRegistryImportSql(input, { publicationId: label, createdAt: timestamp });
  for (const statement of built.statements) {
    if (statement.startsWith("DELETE FROM ")) continue; // preserve both synthetic generations for switch rehearsal
    if (!activate && statement.startsWith("INSERT OR REPLACE INTO registry_publication_state")) continue;
    db.exec(statement);
  }
  return { input, built };
}

function bindFixture(afterHeader?: () => void, withStaleAsset?: ReturnType<typeof snapshot>) {
  // Real SQLite executes the same SQL as the application. Record actual row
  // counts and serialized bytes instead of guessing what D1 would fetch.
  const execute = (sql: string, args: SqlValue[], first = false) => {
    const statement = db.prepare(sql);
    const rows = first ? [statement.get(...args)].filter((row): row is SqlRow => Boolean(row)) : statement.all(...args);
    queries.push({ sql, args, bytes: Buffer.byteLength(JSON.stringify(rows)), rows: rows.length });
    if (sql.includes("attestation_chunk_index")) afterHeader?.();
    return rows;
  };
  const methods = (sql: string, args: SqlValue[]) => ({
    all: async () => ({ results: execute(sql, args) }),
    first: async () => execute(sql, args, true)[0] ?? null,
  });
  const registry = { prepare: (sql: string) => ({
    ...methods(sql, []),
    bind: (...args: SqlValue[]) => methods(sql, args),
  }) };
  context.mockReturnValue({ env: {
    ABSCISSA_REGISTRY: registry,
    ASSETS: withStaleAsset ? {
      fetch: vi.fn(async () => Response.json({
        publication: withStaleAsset.inventory.publication, digest: "c".repeat(16),
        product: withStaleAsset.products[id],
      })),
    } : undefined,
  } });
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const migration of migrations) db.exec(readFileSync(new URL("../d1/migrations/" + migration, import.meta.url), "utf8"));
  queries = [];
  remote.mockReset().mockRejectedValue(new Error("No external fallback permitted in this fixture"));
  vi.stubGlobal("fetch", remote);
});
afterEach(() => {
  db.close();
  context.mockReset();
  vi.unstubAllGlobals();
});

it("fetches only the bounded attestation and exact product from a 10,000-entry generation", async () => {
  const { input, built } = importFixture("current-generation", 10_000);
  // The importer must stage the header before exposing the new pointer.
  const header = built.statements.findIndex((statement: string) => statement.includes("'publication', 0"));
  const pointer = built.statements.findIndex((statement: string) => statement.startsWith("INSERT OR REPLACE INTO registry_publication_state"));
  expect(header).toBeGreaterThan(0);
  expect(header).toBeLessThan(pointer);
  const size = db.prepare("SELECT COUNT(*) AS chunks, SUM(length(payload)) AS bytes FROM registry_section_chunks_v2 WHERE publication_id=? AND section='inventory'").get("current-generation")!;
  expect(Number(size.chunks)).toBeGreaterThan(100);
  expect(Number(size.bytes)).toBeGreaterThan(10_000_000);
  bindFixture(undefined, snapshot("old-asset"));
  await expect(getPublicRegistryProduct("Fixture.Tool", "summary")).resolves.toEqual(input.products[id]);
  expect(queries.some(query => query.args.includes("inventory"))).toBe(false);
  expect(queries.filter(query => query.sql.includes("attestation_chunk_index"))).toHaveLength(1);
  expect(queries.filter(query => query.sql.includes("FROM registry_product_chunks_v2"))[0]?.args).toEqual(["current-generation", id]);
  expect(queries.reduce((sum, query) => sum + query.bytes, 0)).toBeLessThan(8192);
  expect(remote).not.toHaveBeenCalled();
});

it("uses only the same generation's inventory for an older v2 import without the compact header", async () => {
  importFixture("old-v2");
  db.prepare("DELETE FROM registry_section_chunks_v2 WHERE publication_id=? AND section='publication'").run("old-v2");
  bindFixture();
  await expect(getPublicRegistryProduct(id)).resolves.toEqual(fixtureProduct("old-v2"));
  expect(queries.find(query => query.args.includes("inventory"))?.args).toEqual(["old-v2", "inventory"]);
  expect(queries.find(query => query.sql.includes("FROM registry_product_chunks_v2"))?.args).toEqual(["old-v2", id]);
});

it.each([false, true])("never combines a switched publication with another generation's product (remove old shard=%s)", async removeOld => {
  importFixture("generation-a");
  importFixture("generation-b", 1, false);
  bindFixture(() => {
    db.prepare("UPDATE registry_publication_state SET publication_id=? WHERE state_key='active'").run("generation-b");
    if (removeOld) db.prepare("DELETE FROM registry_product_chunks_v2 WHERE publication_id=?").run("generation-a");
  });
  await expect(getPublicRegistryProduct(id)).resolves.toEqual(removeOld ? null : fixtureProduct("generation-a"));
  expect(queries.find(query => query.sql.includes("FROM registry_product_chunks_v2"))?.args).toEqual(["generation-a", id]);
  expect(remote).not.toHaveBeenCalled();
});

it.each(["invalid-json", "invalid-fields", "oversized", "extra-chunk"])("fails closed on a present malformed attestation (%s), never the old full inventory", async kind => {
  const { input } = importFixture("malformed");
  if (kind === "extra-chunk") {
    db.prepare("INSERT INTO registry_section_chunks_v2(publication_id,section,chunk_index,generated_at,payload) VALUES(?,'publication',1,?,?)").run("malformed", timestamp, "{}");
  } else {
    const payload = kind === "invalid-json" ? "{broken"
      : kind === "invalid-fields" ? JSON.stringify({ ...input.inventory.publication, accuracy_gate_sha256: "bad" })
      : JSON.stringify({ ...input.inventory.publication, release_id: "x".repeat(9000) });
    db.prepare("UPDATE registry_section_chunks_v2 SET payload=? WHERE publication_id=? AND section='publication'").run(payload, "malformed");
  }
  bindFixture();
  await expect(getPublicRegistryProduct(id)).resolves.toBeNull();
  expect(queries.some(query => query.args.includes("inventory"))).toBe(false);
  expect(queries.some(query => query.sql.includes("FROM registry_product_chunks_v2"))).toBe(false);
  expect(remote).not.toHaveBeenCalled();
});

function addLegacy(label: string) {
  const input = snapshot(label);
  db.prepare("INSERT INTO registry_section_chunks(section,chunk_index,generated_at,payload) VALUES('inventory',0,?,?)").run(timestamp, JSON.stringify(input.inventory));
  db.prepare("INSERT INTO registry_product_chunks(extension_id,chunk_index,generated_at,payload) VALUES(?,0,?,?)").run(id, timestamp, JSON.stringify(input.products[id]));
}

it("keeps v1 compatibility before the first active generation exists", async () => {
  addLegacy("legacy");
  bindFixture();
  await expect(getPublicRegistryProduct(id)).resolves.toEqual(fixtureProduct("legacy"));
  expect(queries.some(query => query.sql.includes("FROM registry_product_chunks WHERE"))).toBe(true);
});

it("does not fall back to a v1 or remote product on an authoritative active-generation miss", async () => {
  addLegacy("legacy");
  importFixture("active");
  db.prepare("DELETE FROM registry_product_chunks_v2 WHERE publication_id=?").run("active");
  bindFixture();
  await expect(getPublicRegistryProduct(id)).resolves.toBeNull();
  expect(queries.some(query => query.sql.includes("FROM registry_product_chunks WHERE"))).toBe(false);
  expect(remote).not.toHaveBeenCalled();
});

it.each(["wrong.extension", 123])("does not expose a shard whose embedded extension identity disagrees (%s)", wrongId => {
  importFixture("active");
  const product = { ...fixtureProduct("active"), extension: { id: wrongId } };
  db.prepare("UPDATE registry_product_chunks_v2 SET payload=? WHERE publication_id=? AND extension_id=?").run(JSON.stringify(product), "active", id);
  bindFixture();
  return getPublicRegistryProduct(id).then(result => {
    expect(result).toBeNull();
    expect(remote).not.toHaveBeenCalled();
  });
});

function activateVerifierFixture(label: string) {
  const input = snapshot(label);
  const built = buildRegistryImportSql(input, { createdAt: timestamp });
  for (const statement of built.statements) db.exec(statement);
  return { input, built, row: () => db.prepare(REGISTRY_PUBLICATION_STATE_SQL).get() };
}

it("the actual importer and promotion verifier agree on a seven-section attested generation", () => {
  const { input, built, row } = activateVerifierFixture("verified");
  const expected = expectedRegistryPublication(input);
  expect(expected.expectedSections).toBe(7);
  const actual = row()!;
  expect(actual.publication_id).toBe(built.publicationId);
  expect(actual.sections).toBe(7);
  expect(assertRegistryPublicationState(expected, actual)).toEqual(actual);
});

it("six-section compatibility is explicit, never accepted for a new import", () => {
  const { input, built, row } = activateVerifierFixture("legacy-verifier");
  db.prepare("DELETE FROM registry_section_chunks_v2 WHERE publication_id=? AND section='publication'").run(built.publicationId);
  const actual = row()!;
  expect(actual.sections).toBe(6);
  expect(() => assertRegistryPublicationState(expectedRegistryPublication(input), actual)).toThrow(/generation digest and chunk counts/);
  expect(assertRegistryPublicationState(expectedRegistryPublication(input, { legacy: true }), actual)).toEqual(actual);
});

it("rejects another generation even when all section and product counts agree", () => {
  const old = activateVerifierFixture("old");
  const expected = expectedRegistryPublication(old.input);
  const newer = activateVerifierFixture("new");
  expect(newer.row()?.section_chunks).toBe(expected.expectedSectionChunks);
  expect(() => assertRegistryPublicationState(expected, newer.row())).toThrow(/generation digest/);
});

it.each(["invalid-sha", "other-sha", "extra-field", "invalid-json"])("rejects a changed active header despite matching generation and counts (%s)", kind => {
  const { input, built, row } = activateVerifierFixture("corrupt-verifier");
  const expected = expectedRegistryPublication(input);
  const header = { ...input.inventory.publication };
  const payload = kind === "invalid-json" ? "{" : kind === "invalid-sha"
    ? JSON.stringify({ ...header, accuracy_gate_sha256: "invalid" }) : kind === "other-sha"
      ? JSON.stringify({ ...header, accuracy_gate_sha256: "d".repeat(64) }) : JSON.stringify({ ...header, extra: "unexpected" });
  db.prepare("UPDATE registry_section_chunks_v2 SET payload=? WHERE publication_id=? AND section='publication'").run(payload, built.publicationId);
  expect(row()?.sections).toBe(expected.expectedSections);
  expect(() => assertRegistryPublicationState(expected, row())).toThrow(/publication header/);
});
