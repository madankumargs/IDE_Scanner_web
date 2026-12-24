import { createHash } from "node:crypto";

export const SCAN_ARCHIVE_FORMAT = "abscissa-scan-archive-v1";
export const hashArchiveText = content => createHash("sha256").update(content).digest("hex");
export const archiveDigest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const generations = ["previous", "legacy"];
export function archiveObject(value) { return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }

export function archiveIdentity(value) {
  const row = archiveObject(value);
  if (typeof row.scan_id !== "string" || !row.scan_id || row.scan_id.length > 180
    || typeof row.extension_id !== "string" || !row.extension_id || row.extension_id.length > 220
    || typeof row.version !== "string" || !row.version || row.version.length > 140
    || !archiveDigest(row.artifact_sha256)) return null;
  return { scan_id: row.scan_id, extension_id: row.extension_id, version: row.version, artifact_sha256: row.artifact_sha256 };
}
export function sameArchiveIdentity(left, right) {
  const a = archiveIdentity(left);
  const b = archiveIdentity(right);
  return Boolean(a && b && a.scan_id === b.scan_id && a.extension_id.toLowerCase() === b.extension_id.toLowerCase()
    && a.version === b.version && a.artifact_sha256 === b.artifact_sha256);
}
function exactBundle(reportJson, expected) {
  try {
    const bundle = archiveObject(JSON.parse(reportJson));
    const entries = Array.isArray(bundle.extensions) ? bundle.extensions : Object.values(archiveObject(bundle.extensions));
    if (entries.length !== 1) return null;
    const detail = archiveObject(entries[0]);
    const artifact = archiveObject(detail.artifact_identity);
    if (typeof (artifact.extension_id || detail.extension_id) !== "string"
      || String(artifact.extension_id || detail.extension_id).toLowerCase() !== expected.extension_id.toLowerCase()
      || String(artifact.version || detail.version || "") !== expected.version
      || String(artifact.sha256 || detail.artifact_sha256 || "").toLowerCase() !== expected.artifact_sha256) return null;
    return detail;
  } catch { return null; }
}
export function createScanArchivePointer(generation, expected, reportJson) {
  const exact = archiveIdentity(expected);
  if (!generations.includes(generation) || !exact || !exactBundle(reportJson, exact)) throw new Error("Archive report identity is invalid.");
  return { format: SCAN_ARCHIVE_FORMAT, generation, ...exact, report_sha256: hashArchiveText(reportJson) };
}
function markerObject(value) {
  try { return archiveObject(typeof value === "string" ? JSON.parse(value) : value); }
  catch { return {}; }
}
export function isScanArchivePointer(value) { return markerObject(value).format === SCAN_ARCHIVE_FORMAT; }
export function parseScanArchivePointer(value) {
  const row = markerObject(value);
  const exact = archiveIdentity(row);
  if (Object.keys(row).length !== 7 || row.format !== SCAN_ARCHIVE_FORMAT || !generations.includes(row.generation)
    || !exact || !archiveDigest(row.report_sha256)) return null;
  return { format: SCAN_ARCHIVE_FORMAT, generation: row.generation, ...exact, report_sha256: row.report_sha256 };
}

/** Same exact-byte and artifact identity contract in application and CLI readers. */
export function verifyArchivedScanBody(pointerValue, expected, reportJson) {
  const pointer = parseScanArchivePointer(pointerValue);
  if (!pointer || !sameArchiveIdentity(pointer, expected) || typeof reportJson !== "string"
    || hashArchiveText(reportJson) !== pointer.report_sha256) return null;
  return exactBundle(reportJson, pointer);
}
