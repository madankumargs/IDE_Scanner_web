import { catalogStatements } from "./publicCatalogSql";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildRegistryImportSql } from "@/scripts/import-public-registry-d1.mjs";
import { assertRegistryPublicationState, expectedRegistryPublication, REGISTRY_PUBLICATION_STATE_SQL } from "@/scripts/verify-public-registry-import.mjs";

const context = vi.hoisted(() => vi.fn());
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: context }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/marketplace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/marketplace")>()),
  listMarketplaceVersions: vi.fn(async () => [{ version: "1.0.0", is_latest: true }]),
  resolveMarketplaceSource: vi.fn(async () => ({ icon_url: "", publisher_verified: false })),
}));

import { getPublicRegistryProduct } from "./publicRegistrySnapshot";
import { getPublicVersionSummary } from "./productData";
import { getCloudflareRegistryExtensionMetadata } from "./cloudflareRegistry";
import { hasAccuracyGateAttestation } from "./publicationHealth";
import { reportVerdict } from "./reportVerdict";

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
    display_name: "Fixture", publisher: "fixture", scanned_at: timestamp, severity: "INFO", public_outcome: "clear", registry: "openvsx", decision: "allow", scanner_build: scannerBuild, ruleset_version: publication.ruleset_version,
    coverage_percent: 100, artifact_sha256: digest, description: "x".repeat(1024),
  }));
  return {
    schema_version: 1, generated_at: timestamp, metrics: {}, feed: [],
    inventory: { publication, items, totals: { releases: count } }, history: items, catalog: [], benchmark: { rows: [] },
    products: { [id]: fixtureProduct(label) },
  };
}
function importFixture(label: string, count = 1, activate = true, catalogIndex = false) {
  const input = snapshot(label, count);
  const built = buildRegistryImportSql(input, { publicationId: label, createdAt: timestamp, catalogIndex });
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
  vi.stubEnv("PLAYWRIGHT_TEST_FIXTURES", "0");
});
afterEach(() => {
  db.close();
  context.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("fetches only the bounded attestation and exact product from a 10,000-entry generation", { timeout: 60000 }, async () => {
  const { input, built } = importFixture("current-generation", 10_000, true, true);
  // The importer must stage the header before exposing the new pointer.
  const header = built.statements.findIndex((statement: string) => statement.includes("'publication', 0"));
  const pointer = built.statements.findIndex((statement: string) => statement.startsWith("INSERT OR REPLACE INTO registry_publication_state"));
  expect(header).toBeGreaterThan(0);
  expect(header).toBeLessThan(pointer);
  const size = db.prepare("SELECT COUNT(*) AS chunks, SUM(length(payload)) AS bytes FROM registry_section_chunks_v2 WHERE publication_id=? AND section='inventory'").get("current-generation")!;
  expect(Number(size.chunks)).toBeGreaterThan(100);
  expect(Number(size.bytes)).toBeGreaterThan(10_000_000);
  const statements = catalogStatements("current-generation", "inventory",
    { filter: "fixture.other", severity: "info", sort: "name" }, "[]");
  const reads = [statements.count, statements.page(24), statements.adjustments];
  const responses = reads.map(({ sql, args }) => db.prepare(sql).all(...args));
  expect(responses).toHaveLength(3);
  expect(responses[0][0].count).toBe(9999);
  expect(responses[1]).toHaveLength(24);
  expect(responses.flat()).toHaveLength(25);
  expect(Buffer.byteLength(JSON.stringify(responses))).toBeLessThan(64 * 1024);
  expect(reads.every(read => !read.args.includes("history"))).toBe(true);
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
  db.prepare("DELETE FROM registry_section_chunks_v2 WHERE publication_id=? AND (section='publication' OR section='extension-meta-index' OR section LIKE 'extension-meta:%' OR section='seo-index' OR section LIKE 'seo-page:%')").run("old-v2");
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

it("the actual importer and promotion verifier agree on the new exact metadata generation", () => {
  const { input, built, row } = activateVerifierFixture("verified");
  const expected = expectedRegistryPublication(input);
  expect(expected.expectedSections).toBe(10);
  const actual = row()!;
  expect(actual.publication_id).toBe(built.publicationId);
  expect(actual.sections).toBe(10);
  expect(actual.metadata_sections).toBe(1);
  expect(assertRegistryPublicationState(expected, actual)).toEqual(actual);
});

it("six-section compatibility is explicit, never accepted for a new import", () => {
  const { input, built, row } = activateVerifierFixture("legacy-verifier");
  db.prepare("DELETE FROM registry_section_chunks_v2 WHERE publication_id=? AND (section='publication' OR section='extension-meta-index' OR section LIKE 'extension-meta:%' OR section='seo-index' OR section LIKE 'seo-page:%')").run(built.publicationId);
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

it("seven-section header-only history remains an explicit compatibility mode", () => {
  const { input, built, row } = activateVerifierFixture("header-only");
  db.prepare("DELETE FROM registry_section_chunks_v2 WHERE publication_id=? AND (section='extension-meta-index' OR section LIKE 'extension-meta:%' OR section='seo-index' OR section LIKE 'seo-page:%')").run(built.publicationId);
  const actual = row()!;
  expect(actual.sections).toBe(7);
  expect(() => assertRegistryPublicationState(expectedRegistryPublication(input), actual)).toThrow(/generation digest and chunk counts/);
  expect(assertRegistryPublicationState(expectedRegistryPublication(input, { metadata: false }), actual)).toEqual(actual);
});

it("verifies metadata index contents, not just the generation and total section count", () => {
  const { input, built, row } = activateVerifierFixture("metadata-verifier");
  const expected = expectedRegistryPublication(input);
  db.prepare("UPDATE registry_section_chunks_v2 SET payload=? WHERE publication_id=? AND section='extension-meta-index'").run(JSON.stringify({ schema_version: 1, extension_count: 1, release_count: 9 }), built.publicationId);
  expect(row()?.sections).toBe(expected.expectedSections);
  expect(() => assertRegistryPublicationState(expected, row())).toThrow(/extension metadata index/);
});

it("the actual ISR summary reads only its bounded metadata from a 10,000-release publication", { timeout: 60000 }, async () => {
  const source = snapshot("summary-fixture", 10_000);
  const input = {
    ...source,
    catalog: [{ id, name: "tool", display_name: "Fixture Tool", publisher: "fixture", description: "fixture metadata", registry: "openvsx", latest_version: "1.0.0", publisher_verified: false, installs: 10, rating: 4 }],
    inventory: { ...source.inventory, items: source.inventory.items.map((item, i) => i ? item : {
      ...item, registry: "openvsx", public_outcome: "clear", severity: "INFO", scanned_at: timestamp,
      decision_reason: "fixture decision", required_providers_complete: true,
      analysis_coverage: { required_providers_complete: false, executable_file_coverage_percent: -1, discovered_files: 0, providers: { raw: "private-fixture-path" } },
      capability_assessment: { matched: ["fixture-capability"], raw: "private-fixture-path" },
    }) },
    products: { [id]: {
      ...fixtureProduct("summary-fixture"),
      scans: [{ version: "1.0.0", scan: {
        id: "fixture-scan-0", extension_id: id, version: "1.0.0", artifact_sha256: digest,
        artifact_identity: { registry: "openvsx", sha256: digest, extension_id: id, version: "1.0.0", signature: { raw: "private-fixture-path" } },
        artifact_inventory: { files: [{ path: "private-fixture-path" }] },
      } }],
    } },
  };
  const built = buildRegistryImportSql(input, { publicationId: "exact-summary-generation", createdAt: timestamp });
  for (const statement of built.statements) db.exec(statement);
  bindFixture();
  const result = await getPublicVersionSummary("Fixture.Tool", "1.0.0");
  expect(result?.extension.id).toBe(id);
  expect(result?.scan).toMatchObject({
    id: "fixture-scan-0", artifact_sha256: digest, artifact_identity: { registry: "openvsx" },
    analysis_coverage: { required_providers_complete: false, executable_file_coverage_percent: -1, discovered_files: 0 },
  });
  expect(reportVerdict(result!.scan!, id, "1.0.0", "openvsx").decision).toBe("incomplete");
  expect(JSON.stringify(result)).not.toContain("private-fixture-path");
  expect(queries.some(query => query.args.includes("inventory") || query.args.includes("catalog"))).toBe(false);
  expect(queries.some(query => query.sql.includes("FROM registry_product_chunks"))).toBe(false);
  expect(queries.find(query => query.args.includes("extension-meta:" + id))?.args).toEqual(["exact-summary-generation", "extension-meta:" + id]);
  expect(queries.reduce((sum, query) => sum + query.bytes, 0)).toBeLessThan(8192);
  expect(remote).not.toHaveBeenCalled();
});

it.each([false, true])("metadata read binds the original generation even after pointer switch (old shard gone=%s)", remove => {
  importFixture("meta-a");
  importFixture("meta-b", 1, false);
  bindFixture(() => {
    db.prepare("UPDATE registry_publication_state SET publication_id='meta-b' WHERE state_key='active'").run();
    if (remove) db.prepare("DELETE FROM registry_section_chunks_v2 WHERE publication_id='meta-a' AND section=?").run("extension-meta:" + id);
  });
  return getCloudflareRegistryExtensionMetadata<Record<string, unknown>>(id, hasAccuracyGateAttestation).then(result => {
    expect(result.source).toBe(remove ? "denied" : "metadata");
    expect(result.metadata === null).toBe(remove);
    expect(queries.find(query => query.args.includes("extension-meta:" + id))?.args).toEqual(["meta-a", "extension-meta:" + id]);
    expect(queries.some(query => query.args.includes("inventory") || query.args.includes("catalog"))).toBe(false);
  });
});

it("invalid present metadata marker denies the scoped summary without a large fallback", async () => {
  importFixture("bad-meta");
  db.prepare("UPDATE registry_section_chunks_v2 SET payload='{}' WHERE publication_id='bad-meta' AND section='extension-meta-index'").run();
  bindFixture();
  await expect(getPublicVersionSummary(id, "1.0.0")).resolves.toBeNull();
  expect(queries.some(query => query.args.includes("inventory") || query.args.includes("catalog"))).toBe(false);
  expect(remote).not.toHaveBeenCalled();
});

it("header-only generation fallback pins both old catalog and inventory across pointer rotation", async () => {
  importFixture("header-a");
  db.prepare("DELETE FROM registry_section_chunks_v2 WHERE publication_id=? AND (section='extension-meta-index' OR section LIKE 'extension-meta:%' OR section='seo-index' OR section LIKE 'seo-page:%')").run("header-a");
  importFixture("header-b", 1, false);
  bindFixture(() => {
    db.prepare("UPDATE registry_publication_state SET publication_id='header-b' WHERE state_key='active'").run();
  });
  const result = await getCloudflareRegistryExtensionMetadata<Record<string, unknown>>(id, hasAccuracyGateAttestation);
  expect(result.source).toBe("metadata");
  expect(result.metadata).not.toBeNull();
  expect(queries.filter(query => query.args.includes("catalog") || query.args.includes("inventory")).map(query => query.args))
    .toEqual([["header-a", "catalog"], ["header-a", "inventory"]]);
});

it("an unchanged active generation's unpublished ID is an authoritative metadata miss, not an inventory load", async () => {
  importFixture("meta-current");
  bindFixture();
  const result = await getCloudflareRegistryExtensionMetadata("fixture.unpublished", hasAccuracyGateAttestation);
  expect(result).toEqual({ source: "metadata", metadata: null });
  expect(queries.some(query => query.args.includes("catalog") || query.args.includes("inventory"))).toBe(false);
});

it("published metadata does not duplicate catalog-only extensions", () => {
  const input = { ...snapshot("sparse"), catalog: Array.from({ length: 1000 }, (_, i) => ({ id: "fixture.unpublished-" + i })) };
  const expected = expectedRegistryPublication(input);
  expect(expected.metadataIndex).toEqual({ schema_version: 1, extension_count: 1, release_count: 1 });
  expect(expected.expectedSections).toBe(10);
});

it("rejects an oversized metadata chunk before transporting its payload", async () => {
  importFixture("oversize-shard");
  db.prepare("UPDATE registry_section_chunks_v2 SET payload=? WHERE publication_id=? AND section=?").run("x".repeat(90_000), "oversize-shard", "extension-meta:" + id);
  bindFixture();
  const result = await getCloudflareRegistryExtensionMetadata(id, hasAccuracyGateAttestation);
  expect(result).toEqual({ source: "denied", metadata: null });
  expect(queries.reduce((sum, query) => sum + query.bytes, 0)).toBeLessThan(8192);
});
