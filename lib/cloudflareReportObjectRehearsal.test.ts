import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { PrivateDatabase } from "./cloudflarePrivate";
import { readStoredReportJson } from "./cloudflareReportJson";
import { stageReportObject } from "../scripts/cloudflare-report-object-storage.mjs";
import { hydrateCloudflareReportObjects, mergeChunkedCloudflareReports } from "../scripts/cloudflare-report-storage.mjs";

const report = JSON.stringify({ metadata: { scanner_build: "fixture" }, extensions: [{ extension_id: "fixture.example", version: "1.0.0" }] });
const chunks = [{ chunk_index: 0, content: report.slice(0, 20) }, { chunk_index: 1, content: report.slice(20) }];
const oldMarker = JSON.stringify({ chunked: true, chunk_count: 2, sha256: createHash("sha256").update(report).digest("hex") });

function fixture() {
  const prepare = vi.fn(() => ({ bind: () => ({ all: async () => ({ results: chunks }) }) }));
  const db = { prepare } as unknown as PrivateDatabase;
  const objects = new Map<string, Uint8Array>();
  const bucket = {
    get: vi.fn(async (key: string) => {
      const body = objects.get(key);
      return body ? { size: body.byteLength, arrayBuffer: async () => Uint8Array.from(body).buffer } : null;
    }),
    put: vi.fn(async (key: string, body: Uint8Array) => { objects.set(key, Uint8Array.from(body)); }),
  };
  return { db, prepare, bucket, objects };
}

describe("isolated scan storage generation fixture", () => {
  it("preserves inline and legacy chunk readers and exact content with an opt-in private bucket", async () => {
    const { db, bucket, prepare } = fixture();
    expect(await readStoredReportJson("inline", report, db)).toBe(report);
    expect(await readStoredReportJson("legacy", oldMarker, db)).toBe(report);
    const marker = await stageReportObject(bucket, report);
    expect(await readStoredReportJson("new", JSON.stringify(marker), db)).toBeNull();
    expect(await readStoredReportJson("new", JSON.stringify(marker), db, bucket)).toBe(report);
    expect(await readStoredReportJson("", JSON.stringify(marker), db, bucket)).toBeNull();
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it("exercises mixed rows through the actual publication script rehydration contract", async () => {
    const { db, bucket, objects } = fixture();
    const marker = await stageReportObject(bucket, report);
    const rows = [
      { scan_id: "old-inline", report_json: report },
      { scan_id: "old-chunks", report_json: oldMarker },
      { scan_id: "new", report_json: JSON.stringify(marker) },
    ];
    const oldChunks = chunks.map((chunk) => ({ ...chunk, scan_id: "old-chunks" }));
    expect(mergeChunkedCloudflareReports(rows, oldChunks).map((row: { report_json: string }) => row.report_json)).toEqual([report, report, ""]);
    const hydrated = await hydrateCloudflareReportObjects(rows, bucket);
    expect(mergeChunkedCloudflareReports(hydrated, oldChunks).map((row: { report_json: string }) => row.report_json)).toEqual([report, report, report]);
    objects.delete(marker.key);
    expect(await readStoredReportJson("new", JSON.stringify(marker), db, bucket)).toBeNull();
    expect((await hydrateCloudflareReportObjects(rows, bucket))[2].report_json).toBe("");
  });
});
