import { describe, expect, it } from "vitest";
import { buildSeoPublicationSections } from "./build-seo-publication.mjs";
import { parseSeoManifest, parseSeoPage, publicReleasePath, SEO_PAGE_SIZE, SEO_MAX_BYTES } from "../lib/seoPublication.mjs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { buildRegistryImportSql } from "./import-public-registry-d1.mjs";
import { expectedRegistryPublication, assertRegistryPublicationState, REGISTRY_PUBLICATION_STATE_SQL } from "./verify-public-registry-import.mjs";
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");

const proof = { release_id: "release", policy_version: "policy", ruleset_version: "rules", score_schema_version: "2",
  scanner_build: "a".repeat(40), accuracy_gate_corpus_id: "corpus", accuracy_gate_corpus_version: "1", accuracy_gate_sha256: "b".repeat(64) };
const date = "2026-09-18T00:00:00.000Z";

function snapshot(count) {
  const result = { schema_version: 1, metrics: {}, feed: [], history: [], benchmark: {}, generated_at: "2026-09-19T00:00:00.000Z", inventory: { publication: proof, items: [] }, catalog: [], products: {} };
  for (let i = 0; i < count; i++) {
    const id = "Publisher.extension-" + i;
    const extension = { id, registry: i % 2 ? "openvsx" : "vs-marketplace" };
    const item = { extension_id: id, version: "1.0.0", scan_id: "scan-" + i, coverage_percent: 100,
      display_name: id, publisher: "Publisher", severity: "INFO", public_outcome: "clear",
      decision: "allow", scanner_build: proof.scanner_build, ruleset_version: proof.ruleset_version, artifact_sha256: "c".repeat(64), scanned_at: date, registry: extension.registry };
    const scan = { id: item.scan_id, extension_id: id, version: item.version, artifact_sha256: item.artifact_sha256,
      analysis_status: "complete", coverage_percent: 100, artifact_identity: { registry: extension.registry }, decision: "allow" };
    result.inventory.items.push(item);
    result.history.push({ ...item });
    result.catalog.push(extension);
    result.products[id.toLowerCase()] = { extension, versions: [{ version: "1.0.0" }], scans: [{ version: "1.0.0", scan }] };
  }
  result.inventory.totals = { releases: count };
  return result;
}

describe("bounded public SEO publication", () => {
  it("discovers all 10,000 exact releases across independent bounded pages without per-product reads", () => {
    const built = buildSeoPublicationSections(snapshot(10_000));
    const manifest = parseSeoManifest(JSON.stringify(built[0][1]), JSON.stringify(proof));
    expect(manifest.entryCount).toBe(10_000);
    expect(manifest.pages).toHaveLength(10_000 / SEO_PAGE_SIZE);
    const urls = [];
    for (const [index, [, rows]] of built.slice(1).entries()) {
      const raw = JSON.stringify(rows);
      expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(SEO_MAX_BYTES);
      expect(createHash("sha256").update(raw).digest("hex")).toBe(manifest.pages[index]);
      const page = parseSeoPage(raw, SEO_PAGE_SIZE);
      expect(page).toHaveLength(SEO_PAGE_SIZE);
      urls.push(...page.map(item => publicReleasePath(item.id, item.version)));
    }
    expect(new Set(urls).size).toBe(10_000);
    expect(urls).toContain("/extensions/Publisher.extension-9999/versions/1.0.0");
  });

  it("excludes aliases, unverified or mismatched providers/digests, conflicting canonical artifacts and corrected/incomplete reports", () => {
    const value = snapshot(9);
    const by = (i) => value.products["publisher.extension-" + i];
    value.inventory.items[0].version = "latest";
    by(1).scans[0].scan.artifact_identity.registry = "vs-marketplace";
    by(2).scans[0].scan.artifact_sha256 = "d".repeat(64);
    by(3).scans[0].scan.assessment_current = false;
    by(4).scans[0].scan.public_outcome = "incomplete";
    delete by(5).scans[0].scan.artifact_identity;
    by(6).scans[0].scan.report_notice = { state: "withdrawn" };
    const duplicate = { ...value.inventory.items[7], scan_id: "another", artifact_sha256: "d".repeat(64) };
    by(7).scans.push({ version: duplicate.version, scan: { ...by(7).scans[0].scan, id: duplicate.scan_id, artifact_sha256: duplicate.artifact_sha256 } });
    value.inventory.items.push(duplicate);
    const parts = buildSeoPublicationSections(value);
    expect(parts[0][1].entryCount).toBe(1);
    expect(parts[1][1]).toEqual([{ id: "Publisher.extension-8", version: "1.0.0", scanId: "scan-8", artifactSha256: "c".repeat(64), registry: "vs-marketplace", lastModified: date }]);
    expect(parseSeoManifest(JSON.stringify(parts[0][1]), JSON.stringify({ ...proof, release_id: "other" }))).toBeNull();
    expect(parseSeoPage(JSON.stringify([...parts[1][1], ...parts[1][1]]), 2)).toBeNull();
  });
});

it("the actual D1 importer stages all SEO metadata before activation and the verifier pins the digest commitments", () => {
  const input = snapshot(201);
  const db = new DatabaseSync(":memory:");
  try {
    for (const migration of ["0001_public_registry.sql", "0002_chunk_public_registry.sql", "0003_atomic_public_registry.sql"]) {
      db.exec(readFileSync(new URL("../d1/migrations/" + migration, import.meta.url), "utf8"));
    }
    const built = buildRegistryImportSql(input, { createdAt: date });
    const activation = built.statements.findIndex(s => s.startsWith("INSERT OR REPLACE INTO registry_publication_state"));
    const seoSql = built.statements.filter(s => s.includes("'seo-index'") || /'seo-page:[0-9]+'/.test(s));
    expect(seoSql).toHaveLength(4);
    expect(seoSql.every(s => built.statements.indexOf(s) < activation)).toBe(true);
    for (const statement of built.statements) db.exec(statement);
    const expected = expectedRegistryPublication(input);
    const row = () => db.prepare(REGISTRY_PUBLICATION_STATE_SQL).get();
    expect(row().seo_sections).toBe(3);
    expect(assertRegistryPublicationState(expected, row())).toEqual(row());
    const page = db.prepare("SELECT payload FROM registry_section_chunks_v2 WHERE publication_id=? AND section='seo-page:2'").get(built.publicationId);
    expect(parseSeoPage(page.payload, 1)).toHaveLength(1);
    db.prepare("UPDATE registry_section_chunks_v2 SET payload=? WHERE publication_id=? AND section='seo-index'").run(JSON.stringify({ ...expected.seoIndex, pages: ["a".repeat(64), ...expected.seoIndex.pages.slice(1)] }), built.publicationId);
    expect(() => assertRegistryPublicationState(expected, row())).toThrow(/SEO index/);
    db.prepare("DELETE FROM registry_section_chunks_v2 WHERE publication_id=? AND (section='seo-index' OR section LIKE 'seo-page:%')").run(built.publicationId);
    expect(() => assertRegistryPublicationState(expected, row())).toThrow(/generation digest and chunk counts/);
    expect(assertRegistryPublicationState(expectedRegistryPublication(input, { seo: false }), row())).toEqual(row());
  } finally { db.close(); }
});

it("excludes explicit artifact identity contradictions from the sitemap without treating unsupported signing as a mismatch", () => {
  const input = snapshot(5);
  const contradictions = [
    { verified: false },
    { original_registry_artifact: false },
    { signature: { package_integrity: { matched: false } } },
    { signature: { metadata_matches_artifact: false } },
    { signature: { verified: false, verification_supported: false } },
  ];
  contradictions.forEach((identity, i) => {
    const scan = input.products["publisher.extension-" + i].scans[0].scan;
    scan.artifact_identity = { ...scan.artifact_identity, ...identity };
  });
  const sections = buildSeoPublicationSections(input);
  expect(sections[0][1].entryCount).toBe(1);
  expect(sections[1][1].map(row => row.scanId)).toEqual(["scan-4"]);
});
