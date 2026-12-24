import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";

// A private, content-addressed storage format shared by the Worker and
// publication tooling. The database remains the authority for scan identity,
// authorization and release membership. An object key is never a credential.
export const REPORT_OBJECT_FORMAT = "abscissa-report-gzip-v1";
export const MAX_REPORT_BYTES = 16 * 1024 * 1024;
export const MAX_COMPRESSED_BYTES = 16 * 1024 * 1024;
const keyFor = (sha256) => `reports/v1/${sha256}.json.gz`;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * Validate the marker before any I/O. No caller-supplied URLs or arbitrary
 * keys are permitted. A pointer is valid only with an exact raw byte count.
 */
export function parseReportObjectMarker(value) {
  let marker;
  try {
    marker = typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    return null;
  }
  if (!marker || typeof marker !== "object" || Array.isArray(marker)
    || marker.format !== REPORT_OBJECT_FORMAT
    || typeof marker.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(marker.sha256)
    || marker.key !== keyFor(marker.sha256)
    || !Number.isSafeInteger(marker.bytes) || marker.bytes < 1 || marker.bytes > MAX_REPORT_BYTES) return null;
  return { format: REPORT_OBJECT_FORMAT, sha256: marker.sha256, key: marker.key, bytes: marker.bytes };
}

/** Compress UTF-8 JSON without dropping any report evidence. */
export function encodeReportObject(reportJson) {
  if (typeof reportJson !== "string") throw new Error("Report payload must be JSON text.");
  const raw = Buffer.from(reportJson, "utf8");
  if (raw.length === 0 || raw.length > MAX_REPORT_BYTES) throw new Error("Report payload exceeds storage bounds.");
  // Prevent storing a string whose UTF-8 encoding silently repairs invalid
  // surrogate pairs, or a non-JSON string which cannot become a report.
  if (raw.toString("utf8") !== reportJson) throw new Error("Invalid report text encoding.");
  JSON.parse(reportJson);
  const sha256 = hash(raw);
  const body = gzipSync(raw, { level: 6 });
  if (body.length > MAX_COMPRESSED_BYTES) throw new Error("Compressed report exceeds storage bounds.");
  return {
    marker: { format: REPORT_OBJECT_FORMAT, sha256, key: keyFor(sha256), bytes: raw.length },
    body,
  };
}

/**
 * Exact integrity verification. Never return partial/corrupt/oversized
 * output, including gzip bombs. Bounds are enforced before decompression.
 */
export function decodeReportObject(markerValue, compressed) {
  const marker = parseReportObjectMarker(markerValue);
  if (!marker || !(compressed instanceof Uint8Array) || compressed.byteLength < 1
    || compressed.byteLength > MAX_COMPRESSED_BYTES) return null;
  try {
    // Workerd may reserve gzip output in blocks beyond the final byte length.
    // Permit a bounded allocation margin, not extra accepted data. The exact
    // length and SHA checks below still reject decompression bombs or tampering.
    const raw = gunzipSync(compressed, { maxOutputLength: marker.bytes + 64 * 1024 });
    if (raw.byteLength !== marker.bytes || hash(raw) !== marker.sha256) return null;
    const json = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
    JSON.parse(json);
    return json;
  } catch {
    return null;
  }
}

/**
 * R2-compatible private bucket contract: get(key) returns null or an
 * object with size and arrayBuffer(); put(key, body) writes bytes.
 * Missing or invalid bodies fail closed; backend errors propagate so callers
 * cannot mistake storage outages for successful reads.
 * Authorization must already have been resolved using the database.
 */
export async function readReportObject(bucket, markerValue) {
  const marker = parseReportObjectMarker(markerValue);
  if (!marker) return null;
  const object = await bucket.get(marker.key);
  if (!object || !Number.isSafeInteger(object.size) || object.size < 1
    || object.size > MAX_COMPRESSED_BYTES) return null;
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.byteLength !== object.size) return null;
  return decodeReportObject(marker, bytes);
}

/**
 * Prepare an immutable object before committing a database pointer. A retry
 * for the same JSON can reuse a verified existing object. A conflicting or
 * unreadable object fails rather than silently replacing evidence.
 *
 * The caller must append the pointer, report metadata and completed job
 * transition in one D1 transaction, only after this returns. A racing
 * callback may leave an unreferenced object; do not delete it automatically
 * because another job may reference it. Reconcile offline after rollout.
 */
export async function stageReportObject(bucket, reportJson) {
  const { marker, body } = encodeReportObject(reportJson);
  const existing = await bucket.get(marker.key);
  if (existing) {
    if (!Number.isSafeInteger(existing.size) || existing.size < 1 || existing.size > MAX_COMPRESSED_BYTES) {
      throw new Error("Stored report object failed integrity verification.");
    }
    const bytes = new Uint8Array(await existing.arrayBuffer());
    if (bytes.byteLength !== existing.size || decodeReportObject(marker, bytes) !== reportJson) {
      throw new Error("Stored report object failed integrity verification.");
    }
    return marker;
  }
  await bucket.put(marker.key, body);
  if (await readReportObject(bucket, marker) !== reportJson) {
    throw new Error("Stored report object failed durability verification.");
  }
  return marker;
}
