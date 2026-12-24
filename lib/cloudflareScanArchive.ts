import { createHash } from "node:crypto";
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
const hash = (content: string) => createHash("sha256").update(content).digest("hex");
const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function identity(value: Row): ExactScanIdentity | null {
  if (typeof value.scan_id !== "string" || !value.scan_id || value.scan_id.length > 180
    || typeof value.extension_id !== "string" || !value.extension_id || value.extension_id.length > 220
    || typeof value.version !== "string" || !value.version || value.version.length > 140
    || !digest(value.artifact_sha256)) return null;
  return { scan_id: value.scan_id, extension_id: value.extension_id, version: value.version, artifact_sha256: value.artifact_sha256 };
}
function asObject(value: unknown): Row { return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {}; }
function sameIdentity(left: ExactScanIdentity, right: ExactScanIdentity) {
  return left.scan_id === right.scan_id && left.extension_id.toLowerCase() === right.extension_id.toLowerCase()
    && left.version === right.version && left.artifact_sha256 === right.artifact_sha256;
}
function exactBundle(reportJson: string, expected: ExactScanIdentity): Row | null {
  try {
    const bundle = asObject(JSON.parse(reportJson));
    const entries = Array.isArray(bundle.extensions) ? bundle.extensions : Object.values(asObject(bundle.extensions));
    if (entries.length !== 1) return null;
    const detail = asObject(entries[0]);
    const artifact = asObject(detail.artifact_identity);
    if (typeof (artifact.extension_id || detail.extension_id) !== "string"
      || String(artifact.extension_id || detail.extension_id).toLowerCase() !== expected.extension_id.toLowerCase()
      || String(artifact.version || detail.version || "") !== expected.version
      || String(artifact.sha256 || detail.artifact_sha256 || "").toLowerCase() !== expected.artifact_sha256) return null;
    return detail;
  } catch { return null; }
}

/** Only an offline verified migration creates these source-specific pointers. */
export function createScanArchivePointer(generation: ScanArchiveGeneration, expected: ExactScanIdentity, reportJson: string): ScanArchivePointer {
  const exact = identity(expected);
  if ((generation !== "previous" && generation !== "legacy") || !exact || !exactBundle(reportJson, exact)) {
    throw new Error("Archive report identity is invalid.");
  }
  return { format: "abscissa-scan-archive-v1", generation, ...exact, report_sha256: hash(reportJson) };
}
export function parseScanArchivePointer(value: string): ScanArchivePointer | null {
  try {
    const row = asObject(JSON.parse(value));
    const exact = identity(row);
    if (row.format !== "abscissa-scan-archive-v1" || (row.generation !== "previous" && row.generation !== "legacy")
      || !exact || !digest(row.report_sha256)) return null;
    return { format: row.format, generation: row.generation, ...exact, report_sha256: row.report_sha256 };
  } catch { return null; }
}

/**
 * The fresh metadata row and its authorized caller are authoritative.
 * Resolve exactly one explicitly named, read-only historical generation;
 * never try the other archive after a missing, corrupt or unauthorized row.
 * Backend errors propagate: a failed primary/archive read is not a miss.
 */
export async function readArchivedScanReport(pointerValue: string, expected: ExactScanIdentity, resolve: ArchiveResolver, load: ReportLoader) {
  const pointer = parseScanArchivePointer(pointerValue);
  const exact = identity(expected);
  if (!pointer || !exact || !sameIdentity(pointer, exact)) return null;
  const db = resolve(pointer.generation);
  if (!db) return null;
  const row = await db.prepare(`
    SELECT scan_id,extension_id,version,artifact_sha256,report_json FROM app_scan_reports
    WHERE scan_id=? AND lower(extension_id)=lower(?) AND version=? AND artifact_sha256=?
    LIMIT 1
  `).bind(pointer.scan_id, pointer.extension_id, pointer.version, pointer.artifact_sha256).first<Row>();
  if (!row || !row.report_json) return null;
  const sourceIdentity = identity(row);
  if (!sourceIdentity || !sameIdentity(sourceIdentity, pointer)) return null;
  const reportJson = await load(pointer.scan_id, String(row.report_json), db);
  const detail = reportJson && hash(reportJson) === pointer.report_sha256 ? exactBundle(reportJson, pointer) : null;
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
  const inventory = asObject(archive.detail.artifact_inventory);
  const candidates = Array.isArray(inventory.source_previews) ? inventory.source_previews.map(asObject) : [];
  const preview = candidates.find(row => row.path === path);
  if (!preview || typeof preview.content !== "string" || !digest(preview.content_sha256) || hash(preview.content) !== preview.content_sha256) return null;
  return { content: preview.content, content_sha256: preview.content_sha256, truncated: Boolean(preview.truncated) };
}
