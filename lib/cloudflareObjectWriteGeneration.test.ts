import { createHash } from "node:crypto";
import { prepareReportObjects } from "../scripts/prepared-report-protocol-v1.mjs";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bindings = vi.hoisted(() => ({
  db: vi.fn(), legacy: vi.fn(), reader: vi.fn(), writer: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/cloudflarePrivate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cloudflarePrivate")>()),
  privateDb: bindings.db, legacyScanDb: bindings.legacy,
}));
vi.mock("./cloudflareReportObjectBucket", () => ({
  reportObjectBucket: bindings.reader, writableReportObjectBucket: bindings.writer,
}));
import {
  claimCloudflareJob, saveCloudflareScanResult, getCloudflareAuthorizedScanProduct,
  getCloudflareScanProduct, getCloudflareSourcePreview,
} from "./cloudflareDeepScan";

type SqlValue = string | number | null;
type SqlRow = Record<string, SqlValue>;
type FixtureDb = {
  exec(sql: string): void;
  close(): void;
  prepare(sql: string): {
    get(...values: SqlValue[]): SqlRow | undefined;
    all(...values: SqlValue[]): SqlRow[];
    run(...values: SqlValue[]): { changes: number };
  };
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (name: string) => FixtureDb };
const migrations = [
  "0003_private_guardrails.sql", "0005_guest_deep_scan_trials.sql", "0011_scan_runner_status.sql",
  "0012_scan_publication_releases.sql", "0013_publication_accuracy_gate.sql", "0014_scan_report_previews.sql", "0015_scan_report_chunks.sql",
];
const ts = "2026-12-01T00:00:00.000Z";
const extensionId = "fixture.example";
const scannerBuild = "a".repeat(40);
const artifactSha = "b".repeat(64);
const preview = "const value = \"unicode ⚙️\";\n".repeat(100);
const bundle = {
  metadata: { profile: "deep", scanner_build: scannerBuild },
  extensions: [{
    extension_id: extensionId, version: "1.0.0",
    artifact_identity: { extension_id: extensionId, version: "1.0.0", sha256: artifactSha },
    analysis_status: "complete", decision: "allow",
    analysis_coverage: { status: "complete", required_providers_complete: true, coverage_percent: 100 },
    artifact_inventory: { files: [], source_previews: [{ path: "src/fixture.js", content: preview }] },
  }],
};
let db: FixtureDb;
let objectMap: Map<string, Uint8Array>;
function bucket() {
  return {
    get: vi.fn(async (key: string) => {
      const body = objectMap.get(key);
      return body ? { size: body.byteLength, arrayBuffer: async () => Uint8Array.from(body).buffer } : null;
    }),
    put: vi.fn(async (key: string, bytes: Uint8Array) => { objectMap.set(key, Uint8Array.from(bytes)); }),
  };
}
function asD1() {
  const prepare = (sql: string) => {
    const bind = (...values: SqlValue[]) => ({
      first: async () => db.prepare(sql).get(...values) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...values) }),
      run: async () => ({ results: [], meta: { changes: db.prepare(sql).run(...values).changes } }),
    });
    return { bind, ...bind() };
  };
  return {
    prepare,
    batch: vi.fn(async (statements: { run(): Promise<unknown> }[]) => {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        db.exec("COMMIT");
        return results;
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    }),
  };
}
function addJob(id: string) {
  db.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,status,expected_scanner_build,created_at,updated_at) VALUES(?,?,?,'user_request','queued',?,?,?)").run(id, extensionId, "1.0.0", scannerBuild, ts, ts);
  db.prepare("INSERT INTO app_scan_job_subscribers(job_id,user_id,created_at) VALUES(?,'fixture-member',?)").run(id, ts);
}
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  for (const name of migrations) db.exec(readFileSync(new URL(`../d1/migrations/${name}`, import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../d1/fresh-scan-generation/001-metadata-indexes.sql", import.meta.url), "utf8"));
  const user = db.prepare("INSERT INTO app_users(id,email,provider_subject,created_at,updated_at) VALUES(?,?,?,?,?)");
  user.run("fixture-member", "member@fixture.invalid", "fixture-subject", ts, ts);
  user.run("fixture-other", "other@fixture.invalid", "other-subject", ts, ts);
  addJob("job-1");
  objectMap = new Map();
  bindings.db.mockReset().mockReturnValue(asD1());
  bindings.reader.mockReset();
  bindings.writer.mockReset();
  bindings.legacy.mockReset().mockReturnValue(null);
});
afterEach(() => { vi.unstubAllEnvs(); db.close(); });

describe("fresh metadata and object storage: application entry point rehearsal", () => {
  it("claims, commits compact exact report and preview pointers, and authorizes reads before object access", async () => {
    const store = bucket();
    bindings.reader.mockReturnValue(store);
    bindings.writer.mockReturnValue(store);
    expect(await claimCloudflareJob({ runnerId: "fixture-runner", jobId: "job-1", githubRunId: 7, githubSha: scannerBuild })).toMatchObject({ id: "job-1" });
    const scanId = await saveCloudflareScanResult("job-1", bundle);
    expect(db.prepare("SELECT status FROM app_scan_jobs WHERE id='job-1'").get()?.status).toBe("complete");
    const stored = db.prepare("SELECT report_json FROM app_scan_reports WHERE scan_id=?").get(scanId)?.report_json as string;
    expect(JSON.parse(stored).format).toBe("abscissa-report-gzip-v1");
    expect(stored.length).toBeLessThan(400);
    expect(db.prepare("SELECT COUNT(*) AS count FROM app_scan_report_chunks").get()?.count).toBe(0);
    const storedPreview = db.prepare("SELECT content,content_sha256 FROM app_scan_report_previews WHERE scan_id=?").get(scanId);
    expect(JSON.parse(String(storedPreview?.content)).format).toBe("abscissa-report-gzip-v1");
    expect(storedPreview?.content_sha256).toBe(createHash("sha256").update(preview).digest("hex"));
    const puts = store.put.mock.calls.length;
    expect(await saveCloudflareScanResult("job-1", bundle)).toBe(scanId);
    expect(store.put).toHaveBeenCalledTimes(puts);
    bindings.writer.mockReturnValue(undefined); // rollback only new writes
    store.get.mockClear();
    expect(await getCloudflareAuthorizedScanProduct(extensionId, "1.0.0", scanId, "fixture-other")).toBeNull();
    expect(await getCloudflareScanProduct(extensionId, "1.0.0", scanId, true)).toBeNull();
    expect(store.get).not.toHaveBeenCalled();
    expect(await getCloudflareSourcePreview(extensionId, "1.0.0", scanId, "src/fixture.js", "f".repeat(64))).toBeNull();
    expect(store.get).not.toHaveBeenCalled();
    expect(await getCloudflareAuthorizedScanProduct(extensionId, "1.0.0", scanId, "fixture-member")).toMatchObject({ scan: { id: scanId, artifact_sha256: artifactSha } });
    expect(await getCloudflareSourcePreview(extensionId, "1.0.0", scanId, "src/fixture.js", artifactSha)).toMatchObject({ content: preview });
    bindings.reader.mockReturnValue(undefined);
    expect(await getCloudflareAuthorizedScanProduct(extensionId, "1.0.0", scanId, "fixture-member")).toBeNull();
    expect(await getCloudflareSourcePreview(extensionId, "1.0.0", scanId, "src/fixture.js", artifactSha)).toBeNull();
  });

  it("leaves the job uncompleted after object write failure and preserves the prior inline format when disabled", async () => {
    const store = bucket();
    bindings.writer.mockReturnValue(store);
    store.put.mockRejectedValueOnce(new Error("fixture storage unavailable"));
    await expect(saveCloudflareScanResult("job-1", bundle)).rejects.toThrow("fixture storage unavailable");
    expect(db.prepare("SELECT COUNT(*) AS count FROM app_scan_reports").get()?.count).toBe(0);
    expect(db.prepare("SELECT status FROM app_scan_jobs WHERE id='job-1'").get()?.status).toBe("queued");
    bindings.writer.mockReturnValue(undefined);
    const scanId = await saveCloudflareScanResult("job-1", bundle);
    expect(JSON.parse(String(db.prepare("SELECT report_json FROM app_scan_reports WHERE scan_id=?").get(scanId)?.report_json)).extensions[0].extension_id).toBe(extensionId);
    expect(await getCloudflareSourcePreview(extensionId, "1.0.0", scanId, "src/fixture.js", artifactSha)).toMatchObject({ content: preview });
  });

  it("uses scanner-prepared gzip only with both opt-ins, validates all bytes before bucket I/O and commits atomically", async () => {
    vi.stubEnv("ABSCISSA_PREPARED_REPORT_OBJECT_WRITES", "1");
    const store = bucket();
    bindings.reader.mockReturnValue(store);
    bindings.writer.mockReturnValue(store);
    const payload = prepareReportObjects(bundle, "user_request");
    const altered = structuredClone(payload);
    altered.previews[0].raw_sha256 = "f".repeat(64);
    await expect(saveCloudflareScanResult("job-1", bundle, altered)).rejects.toThrow(/do not match/);
    expect(store.get).not.toHaveBeenCalled();
    expect(store.put).not.toHaveBeenCalled();
    expect(db.prepare("SELECT COUNT(*) AS count FROM app_scan_reports").get()?.count).toBe(0);
    expect(db.prepare("SELECT status FROM app_scan_jobs WHERE id='job-1'").get()?.status).toBe("queued");
    await expect(saveCloudflareScanResult("job-1", bundle)).rejects.toMatchObject({ status: 503 });
    expect(store.get).not.toHaveBeenCalled();
    const scanId = await saveCloudflareScanResult("job-1", bundle, payload);
    expect(db.prepare("SELECT status FROM app_scan_jobs WHERE id='job-1'").get()?.status).toBe("complete");
    expect(store.put).toHaveBeenCalledTimes(2);
    expect(Buffer.from(store.put.mock.calls[0][1]).toString("base64")).toBe(payload.report.gzip_base64);
    expect(Buffer.from(store.put.mock.calls[1][1]).toString("base64")).toBe(payload.previews[0].gzip_base64);
    expect(db.prepare("SELECT COUNT(*) AS count FROM app_scan_report_chunks").get()?.count).toBe(0);
    expect(await getCloudflareAuthorizedScanProduct(extensionId,"1.0.0",scanId,"fixture-member")).toMatchObject({ scan: { id: scanId, artifact_sha256: artifactSha } });
    expect(await getCloudflareSourcePreview(extensionId,"1.0.0",scanId,"src/fixture.js",artifactSha)).toMatchObject({ content: preview });
    // A delivery retry acknowledges the already committed result; no upload or
    // replacement can occur even with a stale attachment.
    expect(await saveCloudflareScanResult("job-1", bundle, altered)).toBe(scanId);
    expect(store.put).toHaveBeenCalledTimes(2);
  });

  it("keeps a prepared storage outage retryable and never falls back to inline or Worker recompression", async () => {
    vi.stubEnv("ABSCISSA_PREPARED_REPORT_OBJECT_WRITES", "1");
    const payload = prepareReportObjects(bundle, "user_request");
    bindings.writer.mockReturnValue(undefined);
    await expect(saveCloudflareScanResult("job-1",bundle,payload)).rejects.toMatchObject({status:503});
    const store = bucket();
    bindings.writer.mockReturnValue(store);
    store.put.mockRejectedValueOnce(new Error("fixture backend unavailable"));
    await expect(saveCloudflareScanResult("job-1",bundle,payload)).rejects.toMatchObject({status:503});
    expect(db.prepare("SELECT status FROM app_scan_jobs WHERE id='job-1'").get()?.status).toBe("queued");
    expect(db.prepare("SELECT COUNT(*) AS count FROM app_scan_reports").get()?.count).toBe(0);
  });

  it("indexes case-insensitive canonical dedupe over a distinct 10,000-extension fixture", () => {
    db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
      INSERT INTO app_scan_jobs(id,extension_id,version,scan_purpose,status,expected_scanner_build,created_at,updated_at)
      SELECT 'fixture-'||i,'Publisher.Ext'||i,'1.0.0','public_intelligence','queued','${scannerBuild}','${ts}','${ts}' FROM n`);
    const query = `SELECT id FROM app_scan_jobs WHERE lower(extension_id)=lower(?) AND version=? AND scan_purpose='public_intelligence' AND expected_scanner_build=? AND status IN ('queued','running','complete')`;
    const plan = db.prepare("EXPLAIN QUERY PLAN " + query).all("publisher.ext10000", "1.0.0", scannerBuild);
    expect(plan.some(row => String(row.detail).includes("app_scan_jobs_public_identity_ci_idx"))).toBe(true);
    expect(db.prepare(query).get("publisher.ext10000", "1.0.0", scannerBuild)?.id).toBe("fixture-10000");
  });
});
