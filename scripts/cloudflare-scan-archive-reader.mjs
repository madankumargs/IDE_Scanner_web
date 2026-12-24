import { execFileSync } from "node:child_process";
import { isScanArchivePointer, parseScanArchivePointer, sameArchiveIdentity, verifyArchivedScanBody } from "./scan-archive-pointer-v1.mjs";
import { chunkedCloudflareScanIds, hydrateCloudflareReportObjects, mergeChunkedCloudflareReports } from "./cloudflare-report-storage.mjs";

const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const validDatabase = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{1,126}$/.test(value);

function queryArchive(database, sql) {
  // All SQL is assembled below using validated exact identities and SELECT
  // statements only. Never migrate or write a historical database from the
  // publication reader.
  const result = JSON.parse(execFileSync("npx", ["wrangler", "d1", "execute", database, "--remote", "--command", sql, "--json"], {
    encoding: "utf8", maxBuffer: 128 * 1024 * 1024,
  }));
  if (!Array.isArray(result?.[0]?.results)) throw new Error("Historical report read returned an invalid response.");
  return result[0].results;
}

/** An operator must explicitly name historical databases. No default to a
 * potentially writable database, guessing or cross-generation fallback. */
export function configuredScanArchiveReader(primaryDatabase, objectBucket, env = process.env, query = queryArchive) {
  const previous = env.CLOUDFLARE_PREVIOUS_SCAN_DATABASE;
  const legacy = env.CLOUDFLARE_LEGACY_SCAN_DATABASE;
  if (!previous && !legacy) return undefined;
  const names = [previous, legacy].filter(Boolean);
  if (!validDatabase(primaryDatabase) || names.some(value => !validDatabase(value) || value.toLowerCase() === primaryDatabase.toLowerCase())
    || new Set(names.map(value => value.toLowerCase())).size !== names.length) {
    throw new Error("Historical scan archive configuration is ambiguous or invalid.");
  }
  return async row => {
    if (!isScanArchivePointer(row?.report_json)) return row;
    const failed = () => ({ ...row, report_json: "" });
    const pointer = parseScanArchivePointer(row.report_json);
    if (!pointer || !sameArchiveIdentity(pointer, row)) return failed();
    const database = pointer.generation === "previous" ? previous : pointer.generation === "legacy" ? legacy : undefined;
    if (!database) return failed();
    const source = await query(database, `
      SELECT scan_id,extension_id,version,artifact_sha256,report_json
      FROM app_scan_reports WHERE scan_id=${quote(pointer.scan_id)}
        AND lower(extension_id)=lower(${quote(pointer.extension_id)})
        AND version=${quote(pointer.version)} AND artifact_sha256=${quote(pointer.artifact_sha256)}
      LIMIT 1`);
    if (!Array.isArray(source) || source.length !== 1 || !sameArchiveIdentity(pointer, source[0])
      || isScanArchivePointer(source[0].report_json)) return failed();
    const ids = chunkedCloudflareScanIds(source);
    const chunks = ids.length ? await query(database, `
      SELECT scan_id,chunk_index,content FROM app_scan_report_chunks
      WHERE scan_id=${quote(pointer.scan_id)} ORDER BY chunk_index`) : [];
    const hydrated = await hydrateCloudflareReportObjects(source, objectBucket);
    const [report] = mergeChunkedCloudflareReports(hydrated, chunks);
    const json = report?.report_json;
    if (!verifyArchivedScanBody(pointer, row, json)) return failed();
    return { ...row, report_json: json };
  };
}
