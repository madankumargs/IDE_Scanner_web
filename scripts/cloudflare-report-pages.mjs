import { chunkedCloudflareScanIds, hydrateCloudflareReportObjects, mergeChunkedCloudflareReports } from "./cloudflare-report-storage.mjs";
import { isScanArchivePointer } from "./scan-archive-pointer-v1.mjs";

// Dense metadata/object-pointer pages are cheap. Legacy chunk bodies may be
// much larger, so fetch those in smaller groups and yield decoded rows one
// at a time instead of retaining the entire release's reports.
export const REPORT_METADATA_PAGE = 100;
export const REPORT_CHUNK_GROUP = 8;

export async function* hydrateReportRows(rows, fetchChunks, objectBucket, archiveReader) {
  if (!Array.isArray(rows) || rows.length > REPORT_METADATA_PAGE) throw new Error("Report metadata page is out of bounds.");
  const idsInPage = new Set();
  for (const row of rows) {
    const id = String(row?.scan_id || "");
    if (!id || idsInPage.has(id)) throw new Error("Missing or duplicate report scan identity.");
    idsInPage.add(id);
  }
  for (let start = 0; start < rows.length; start += REPORT_CHUNK_GROUP) {
    const window = rows.slice(start, start + REPORT_CHUNK_GROUP);
    const ids = chunkedCloudflareScanIds(window);
    const chunks = ids.length ? await fetchChunks(ids) : [];
    const chunksByScan = new Map();
    for (const chunk of chunks) {
      const key = String(chunk.scan_id || "");
      const entries = chunksByScan.get(key) || [];
      entries.push(chunk);
      chunksByScan.set(key, entries);
    }
    for (const row of window) {
      const selected = isScanArchivePointer(row.report_json)
        ? archiveReader ? await archiveReader(row) : { ...row, report_json: "" }
        : row;
      const hydrated = await hydrateCloudflareReportObjects([selected], objectBucket);
      const merged = mergeChunkedCloudflareReports(hydrated, chunksByScan.get(String(row.scan_id || "")) || []);
      yield merged[0];
    }
  }
}

/**
 * Keyset paging avoids deep OFFSET scans and bounds remote D1 responses.
 * Fetchers must use the same deterministic ORDER BY matching their cursor.
 * A repeated page or stalled cursor is an error, not a successful partial
 * publication. The caller retains only projected metadata, not report bodies.
 */
export function compareCursorTuples(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) throw new Error("Invalid report metadata cursor.");
  for (let i = 0; i < left.length; i++) {
    if (typeof left[i] !== "string" || typeof right[i] !== "string" || !left[i] || !right[i]) throw new Error("Invalid report metadata cursor.");
    if (left[i] < right[i]) return -1;
    if (left[i] > right[i]) return 1;
  }
  return 0;
}

export async function* pageReportRows(fetchPage, cursorFor, fetchChunks, objectBucket, compareCursor, archiveReader) {
  if (typeof compareCursor !== "function") throw new Error("Report paging requires a cursor ordering contract.");
  let cursor = null;
  const seen = new Set();
  for (;;) {
    const page = await fetchPage(cursor, REPORT_METADATA_PAGE);
    if (!Array.isArray(page) || page.length > REPORT_METADATA_PAGE) throw new Error("Invalid report metadata page.");
    if (!page.length) return;
    let next = cursor;
    // Validate the entire metadata page before opening any private bodies.
    for (const row of page) {
      const id = String(row?.scan_id || "");
      if (!id || seen.has(id)) throw new Error("Missing or duplicate report scan identity.");
      const current = cursorFor(row);
      if (current === null || current === undefined || compareCursor(current, current) !== 0 || (next !== null && compareCursor(next, current) >= 0)) throw new Error("Report metadata cursor did not advance.");
      seen.add(id);
      next = current;
    }
    for await (const row of hydrateReportRows(page, fetchChunks, objectBucket, archiveReader)) yield row;
    if (page.length < REPORT_METADATA_PAGE) return;
    cursor = next;
  }
}
