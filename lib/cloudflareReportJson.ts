import { createHash } from "node:crypto";
import type { PrivateDatabase } from "./cloudflarePrivate";
import { parseReportObjectMarker, readReportObject, REPORT_OBJECT_FORMAT } from "../scripts/cloudflare-report-object-storage.mjs";

type ReportBucket = Parameters<typeof readReportObject>[0];

type Row = Record<string, unknown>;

export async function readStoredReportJson(scanId: string, storedReportJson: string, db: PrivateDatabase, objectBucket?: ReportBucket): Promise<string | null> {
  let markerValue: unknown;
  try { markerValue = JSON.parse(storedReportJson); } catch { return storedReportJson; }
  if (!markerValue || typeof markerValue !== "object" || Array.isArray(markerValue)) return storedReportJson;
  const marker = markerValue as Row;
  if (marker.format === REPORT_OBJECT_FORMAT) {
    // Storage pointers are never public evidence. Only an authorized reader
    // with an explicitly provided private bucket may hydrate one.
    const parsed = parseReportObjectMarker(marker);
    return scanId && parsed && objectBucket ? readReportObject(objectBucket, parsed) : null;
  }
  if (!marker.chunked) return storedReportJson;
  const expectedCount = Number(marker.chunk_count || 0);
  if (!scanId || !Number.isInteger(expectedCount) || expectedCount < 1) return null;
  const result = await db.prepare("SELECT chunk_index,content FROM app_scan_report_chunks WHERE scan_id=? ORDER BY chunk_index").bind(scanId).all<Row>();
  if (result.results.length !== expectedCount) return null;
  const reportJson = result.results.map((row) => String(row.content || "")).join("");
  const expectedSha = String(marker.sha256 || "");
  if (expectedSha && createHash("sha256").update(reportJson).digest("hex") !== expectedSha) return null;
  return reportJson;
}
