// Run the real Next GET handler and publication SQL in an isolated Node process.
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { createServer } from "vite";

const db = new DatabaseSync(":memory:");
db.exec(`
  CREATE TABLE registry_publication_state(state_key TEXT, publication_id TEXT);
  INSERT INTO registry_publication_state VALUES ('active','fixture-1');
  CREATE TABLE registry_section_chunks_v2(publication_id TEXT, section TEXT, chunk_index INTEGER, payload TEXT);
  CREATE TABLE registry_product_chunks_v2(publication_id TEXT, extension_id TEXT, chunk_index INTEGER, payload TEXT);
  CREATE TABLE app_report_notices(scan_id TEXT, extension_id TEXT, version TEXT, artifact_sha256 TEXT, state TEXT);
`);
const insert = db.prepare("INSERT INTO registry_section_chunks_v2 VALUES ('fixture-1',?,0,?)");
insert.run("publication", JSON.stringify({
  release_id: "rel", policy_version: "p", ruleset_version: "r", score_schema_version: "s",
  scanner_build: "1".repeat(40), accuracy_gate_corpus_id: "corpus",
  accuracy_gate_corpus_version: "v1", accuracy_gate_sha256: "a".repeat(64),
}));
insert.run("extension-meta-index", JSON.stringify({ schema_version: 1, extension_count: 1, release_count: 1 }));
insert.run("extension-meta:publisher.tool", JSON.stringify({
  schema_version: 1, extension_id: "publisher.tool", catalog: null,
  items: [{ extension_id: "publisher.tool", version: "1.0.0", scan_id: "old-scan", artifact_sha256: "b".repeat(64),
    scanned_at: "2026-01-01T00:00:00Z", registry: "vs-marketplace", decision: "allow",
    coverage_percent: 40, required_providers_complete: false,
    artifact_identity: { registry: "vs-marketplace", target_platform: "linux-x64", sha256: "b".repeat(64) },
    gate_relationship_review: { declared: 0, scanned: 0, required: false } }],
}));
const binding = {
  prepare(sql) {
    const statement = db.prepare(sql);
    const query = (...args) => ({
      all: async () => ({ success: true, results: statement.all(...args) }),
      first: async () => statement.get(...args) ?? null,
    });
    return { ...query(), bind: query };
  },
};
globalThis[Symbol.for("__cloudflare-context__")] = {
  env: { ABSCISSA_REGISTRY: binding, ABSCISSA_SCAN_DATA: binding }, ctx: {}, cf: {},
};
const server = await createServer({
  configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null },
  resolve: { alias: { "@": resolve("."), "server-only": resolve("tests/server-only.ts") } },
  optimizeDeps: { noDiscovery: true },
});
try {
  const { GET } = await server.ssrLoadModule("/app/api/gate/route.ts");
  const results = [];
  for (const policy of ["", "&fail-on=unreviewed"]) {
    const response = await GET(new Request("http://localhost/api/gate?extension=publisher.tool&version=2.0.0" + policy));
    results.push({ status: response.status, body: await response.json() });
  }
  console.log(JSON.stringify(results));
} finally {
  await server.close();
  db.close();
}
