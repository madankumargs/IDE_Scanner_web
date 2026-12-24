import { createHash } from "node:crypto";
import { parseReportObjectMarker, REPORT_OBJECT_FORMAT, readReportObject } from "./cloudflare-report-object-storage.mjs";

/** Rehydrate D1 report rows whose JSON body was split into ordered chunks. */
export function mergeChunkedCloudflareReports(rows, chunks) {
  const byScanId = new Map();
  for (const chunk of chunks) {
    const scanId = String(chunk?.scan_id || "");
    if (!scanId) continue;
    const entries = byScanId.get(scanId) || [];
    entries.push({ index: Number(chunk?.chunk_index), content: String(chunk?.content || "") });
    byScanId.set(scanId, entries);
  }

  return rows.map((row) => {
    // Rows with object pointers must be hydrated explicitly using a private
    // bucket, never interpreted as complete report JSON by existing tooling.
    if (isReportObjectMarker(row?.report_json)) return { ...row, report_json: "" };
    const marker = chunkMarker(row?.report_json);
    if (!marker) return row;
    const scanId = String(row?.scan_id || "");
    const entries = (byScanId.get(scanId) || []).sort((left, right) => left.index - right.index);
    const contiguous = entries.every((entry, index) => entry.index === index);
    if (!contiguous || entries.length !== marker.chunk_count) return { ...row, report_json: "" };
    const reportJson = entries.map((entry) => entry.content).join("");
    if (createHash("sha256").update(reportJson).digest("hex") !== marker.sha256) return { ...row, report_json: "" };
    return { ...row, report_json: reportJson };
  });
}

export function chunkedCloudflareScanIds(rows) {
  return rows
    .filter((row) => Boolean(chunkMarker(row?.report_json)))
    .map((row) => String(row?.scan_id || ""))
    .filter(Boolean);
}

function chunkMarker(value) {
  try {
    const parsed = JSON.parse(String(value || ""));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.chunked !== true) return null;
    const chunkCount = Number(parsed.chunk_count);
    const sha256 = String(parsed.sha256 || "").toLowerCase();
    if (!Number.isInteger(chunkCount) || chunkCount < 1 || !/^[0-9a-f]{64}$/.test(sha256)) return null;
    return { chunk_count: chunkCount, sha256 };
  } catch {
    return null;
  }
}

/** Hydrate pointer rows before invoking the existing chunk/inline reader. */
export async function hydrateCloudflareReportObjects(rows, bucket) {
  const hydrated = [];
  for (const row of rows) {
    if (!isReportObjectMarker(row?.report_json)) { hydrated.push(row); continue; }
    const marker = parseReportObjectMarker(row.report_json);
    const report = marker && row.scan_id && bucket ? await readReportObject(bucket, marker) : null;
    hydrated.push({ ...row, report_json: report ?? "" });
  }
  return hydrated;
}

function isReportObjectMarker(value) {
  try { return JSON.parse(String(value || ""))?.format === REPORT_OBJECT_FORMAT; }
  catch { return false; }
}
