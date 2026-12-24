import "server-only";

import { legacyScanDb, previousScanDb, type PrivateDatabase } from "./cloudflarePrivate";
import { reportObjectBucket } from "./cloudflareReportObjectBucket";
import { runtimeEnv } from "./runtimeEnv";
import { readStoredReportJson } from "./cloudflareReportJson";
import {
  isScanArchivePointer, readArchivedScanReport, readArchivedScanPreview,
  type ExactScanIdentity, type ScanArchiveGeneration,
} from "./cloudflareScanArchive";

type Row = Record<string, unknown>;

function resolveArchive(primary: PrivateDatabase, generation: ScanArchiveGeneration): PrivateDatabase | null {
  const source = generation === "previous" ? previousScanDb() : generation === "legacy" ? legacyScanDb() : null;
  return source && source !== primary ? source : null;
}

// Nested archive pointers are not a valid historical payload. Do not recurse
// through arbitrary generations or fall back after a missing/corrupt body.
async function loadArchiveBody(scanId: string, stored: string, source: PrivateDatabase): Promise<string | null> {
  return isScanArchivePointer(stored) ? null : readStoredReportJson(scanId, stored, source, reportObjectBucket());
}

/**
 * Callers must already have resolved the exact report's access relation.
 * A generation pointer is validated against its authoritative metadata row
 * (not the marker's self-claimed identity). Existing inline/chunk/object
 * reports continue down the same reader without another metadata lookup.
 */
export async function readGenerationReportJson(scanId: string, stored: string, db: PrivateDatabase): Promise<string | null> {
  if (!isScanArchivePointer(stored)) return readStoredReportJson(scanId, stored, db, reportObjectBucket());
  const metadata = await db.prepare(`
    SELECT scan_id,extension_id,version,artifact_sha256,report_json
    FROM app_scan_reports WHERE scan_id=? LIMIT 1
  `).bind(scanId).first<ExactScanIdentity & { report_json: string }>();
  if (!metadata || metadata.report_json !== stored) return null;
  const archive = await readArchivedScanReport(stored, metadata, generation => resolveArchive(db, generation), loadArchiveBody);
  return archive?.reportJson ?? null;
}

/** Only after an authorized, digest-bound current metadata row was selected. */
export function readGenerationArchivedPreview(db: PrivateDatabase, stored: string, expected: ExactScanIdentity,
  path: string, decodePreview: (row: Row) => Promise<Row | null>): Promise<Row | null> {
  return readArchivedScanPreview(stored, expected, path, generation => resolveArchive(db, generation), loadArchiveBody, decodePreview);
}

/**
 * Used only for old exact links whose scan ID is absent in the authoritative
 * fresh metadata database. Query both configured archives for identity first;
 * an ambiguous ID cannot grant access in either. A backend error propagates
 * instead of being interpreted as absence. ACL checks still run on the one
 * selected generation before loading any report bytes.
 */
export async function uniqueHistoricalScanDb(primary: PrivateDatabase, scanId: string): Promise<PrivateDatabase | null> {
  if (!scanId) return null;
  const previous = resolveArchive(primary, "previous");
  const legacy = resolveArchive(primary, "legacy");
  // Before the cutover, the existing single legacy source still works. A
  // declared fresh generation (or newly installed previous binding) requires
  // both historical bindings for an unpointed ID, so a missing source cannot
  // hide an ambiguous collision. Explicit pointers never use this fallback.
  if ((runtimeEnv("ABSCISSA_FRESH_SCAN_GENERATION") === "1" || previous) && (!previous || !legacy || previous === legacy)) return null;
  const sources = [previous, legacy];
  let found: PrivateDatabase | null = null;
  const seen = new Set<PrivateDatabase>();
  for (const source of sources) {
    if (!source || seen.has(source)) continue;
    seen.add(source);
    if (!await source.prepare("SELECT 1 FROM app_scan_reports WHERE scan_id=?").bind(scanId).first()) continue;
    if (found) return null;
    found = source;
  }
  return found;
}
