import { archiveDigest as digest, archiveIdentity, archiveObject as asObject, createScanArchivePointer as createPointer, hashArchiveText as hash, isScanArchivePointer, parseScanArchivePointer as parsePointer, sameArchiveIdentity, verifyArchivedScanBody } from "../scripts/scan-archive-pointer-v1.mjs";
export { isScanArchivePointer };
import type { PrivateDatabase } from "./cloudflarePrivate";

export type ScanArchiveGeneration = "previous" | "legacy";
export type ExactScanIdentity = { scan_id: string; extension_id: string; version: string; artifact_sha256: string };
export type ScanArchivePointer = ExactScanIdentity & {
  format: "abscissa-scan-archive-v1";
  generation: ScanArchiveGeneration;
  report_sha256: string;
};
type Row = Record<string, unknown>;
type ArchiveResolver = (generation: ScanArchiveGeneration) => PrivateDatabase | null | undefined;
type ReportLoader = (scanId: string, storedJson: string, db: PrivateDatabase) => Promise<string | null>;
/** Only an offline verified migration creates these source-specific pointers. */
export function createScanArchivePointer(generation: ScanArchiveGeneration, expected: ExactScanIdentity, reportJson: string): ScanArchivePointer {
  return createPointer(generation, expected, reportJson) as ScanArchivePointer;
}
export function parseScanArchivePointer(value: string): ScanArchivePointer | null {
  return parsePointer(value) as ScanArchivePointer | null;
}

/**
 * The fresh metadata row and its authorized caller are authoritative.
 * Resolve exactly one explicitly named, read-only historical generation;
 * never try the other archive after a missing, corrupt or unauthorized row.
 * Backend errors propagate: a failed primary/archive read is not a miss.
 */
export async function readArchivedScanReport(pointerValue: string, expected: ExactScanIdentity, resolve: ArchiveResolver, load: ReportLoader) {
  const pointer = parseScanArchivePointer(pointerValue);
  const exact = archiveIdentity(expected);
  if (!pointer || !exact || !sameArchiveIdentity(pointer, exact)) return null;
  const db = resolve(pointer.generation);
  if (!db) return null;
  const row = await db.prepare(`
    SELECT scan_id,extension_id,version,artifact_sha256,report_json FROM app_scan_reports
    WHERE scan_id=? AND lower(extension_id)=lower(?) AND version=? AND artifact_sha256=?
    LIMIT 1
  `).bind(pointer.scan_id, pointer.extension_id, pointer.version, pointer.artifact_sha256).first<Row>();
  if (!row || !row.report_json) return null;
  if (!sameArchiveIdentity(row, pointer)) return null;
  const reportJson = await load(pointer.scan_id, String(row.report_json), db);
  const detail = reportJson ? verifyArchivedScanBody(pointer, exact, reportJson) as Row | null : null;
  if (!reportJson || !detail) return null;
  return { reportJson, detail, db, pointer };
}

/** Caller must already have authorized the fresh exact report and digest. */
export async function readArchivedScanPreview(pointerValue: string, expected: ExactScanIdentity, path: string,
  resolve: ArchiveResolver, load: ReportLoader, decodePreview?: (stored: Row) => Promise<Row | null>) {
  if (!path || path.length > 300 || path.includes("\\") || path.split("/").some(part => !part || part === "." || part === "..")) return null;
  const archive = await readArchivedScanReport(pointerValue, expected, resolve, load);
  if (!archive) return null;
  let stored: Row | null;
  try { stored = await archive.db.prepare(`
    SELECT content,content_sha256,truncated FROM app_scan_report_previews WHERE scan_id=? AND path=? LIMIT 1
  `).bind(archive.pointer.scan_id, path).first<Row>(); }
  catch (error) {
    if (!/no such table: (?:main\.)?app_scan_report_previews\b/i.test(String(error))) throw error;
    stored = null;
  }
  if (stored) {
    const exact = decodePreview ? await decodePreview(stored) : stored;
    if (!exact || typeof exact.content !== "string" || !digest(exact.content_sha256)
      || hash(exact.content) !== exact.content_sha256) return null;
    return exact;
  }
  // Historical pre-preview-table report bodies can contain the verified
  // source snapshot. Do not substitute a newer report or unverified file.
  const inventory = asObject(archive.detail.artifact_inventory) as Row;
  const candidates: Row[] = Array.isArray(inventory.source_previews) ? inventory.source_previews.map(value => asObject(value) as Row) : [];
  const preview = candidates.find(row => row.path === path);
  if (!preview || typeof preview.content !== "string" || !digest(preview.content_sha256) || hash(preview.content) !== preview.content_sha256) return null;
  return { content: preview.content, content_sha256: preview.content_sha256, truncated: Boolean(preview.truncated) };
}
