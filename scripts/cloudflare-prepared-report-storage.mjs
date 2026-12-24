import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { REPORT_OBJECT_FORMAT, MAX_REPORT_BYTES, MAX_COMPRESSED_BYTES } from "./cloudflare-report-object-storage.mjs";
import { REPORT_COMPACTION_VERSION } from "./report-compaction-v1.mjs";
import {
  PREPARED_REPORT_OBJECT_FORMAT, MAX_PREPARED_RAW_BYTES, MAX_PREPARED_COMPRESSED_BYTES, MAX_PREPARED_PREVIEWS,
} from "./prepared-report-protocol-v1.mjs";

export class PreparedReportStorageUnavailable extends Error {
  constructor(message = "Prepared report object storage is temporarily unavailable.") {
    super(message);
    this.status = 503;
  }
}
const reject = () => { throw new Error("Prepared report objects do not match the validated compact report."); };
const hash = raw => createHash("sha256").update(raw).digest("hex");
function keysMatch(value, keys) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)));
}
function exactRaw(body, raw) {
  try {
    // Workerd reserves additional gzip output blocks. The exact byte check
    // still enforces the canonical payload length; no decompressed data is
    // accepted on the basis of client-supplied sizes or hashes.
    const decoded = gunzipSync(body, { maxOutputLength: raw.length + 64 * 1024 });
    return decoded.byteLength === raw.length && decoded.equals(raw);
  } catch { return false; }
}

/** Server-derived compact report and preview strings are the only authority. */
export function verifyPreparedReportObjects(payload, reportJson, expectedPreviews) {
  if (!keysMatch(payload, ["format", "compaction", "report", "previews"])
    || payload.format !== PREPARED_REPORT_OBJECT_FORMAT || payload.compaction !== REPORT_COMPACTION_VERSION
    || !Array.isArray(payload.previews) || payload.previews.length !== expectedPreviews.length
    || payload.previews.length > MAX_PREPARED_PREVIEWS) reject();
  let total = 0;
  function verify(entry, expected, path) {
    if (!keysMatch(entry, path === undefined ? ["raw_sha256", "raw_bytes", "gzip_base64"] : ["path", "raw_sha256", "raw_bytes", "gzip_base64"])
      || (path !== undefined && entry.path !== path)) reject();
    const raw = Buffer.from(expected, "utf8");
    if (raw.length < 1 || raw.length > Math.min(MAX_REPORT_BYTES, MAX_PREPARED_RAW_BYTES)
      || raw.toString("utf8") !== expected) reject();
    const sha256 = hash(raw);
    if (entry.raw_sha256 !== sha256 || entry.raw_bytes !== raw.length
      || typeof entry.gzip_base64 !== "string" || !entry.gzip_base64.length
      || entry.gzip_base64.length > Math.ceil(MAX_PREPARED_COMPRESSED_BYTES / 3) * 4
      || entry.gzip_base64.length % 4 !== 0) reject();
    const body = Buffer.from(entry.gzip_base64, "base64");
    total += body.length;
    if (!body.length || total > MAX_PREPARED_COMPRESSED_BYTES
      || body.toString("base64") !== entry.gzip_base64 || !exactRaw(body, raw)) reject();
    return { marker: { format: REPORT_OBJECT_FORMAT, sha256, key: `reports/v1/${sha256}.json.gz`, bytes: raw.length }, body, raw };
  }
  const report = verify(payload.report, reportJson);
  const previews = expectedPreviews.map((preview, index) =>
    verify(payload.previews[index], JSON.stringify(preview.content), preview.path));
  return { report, previews };
}

// Keep this private; callers cannot supply a supposedly pre-verified marker
// to bypass the canonical validation above.
async function persistVerifiedObject(bucket, entry) {
  function matches(bytes) {
    return bytes.equals(entry.body) || exactRaw(bytes, entry.raw);
  }
  async function fetchBody() {
    const object = await bucket.get(entry.marker.key);
    if (!object) return null;
    if (!Number.isSafeInteger(object.size) || object.size < 1 || object.size > MAX_COMPRESSED_BYTES) {
      throw new PreparedReportStorageUnavailable();
    }
    const bytes = Buffer.from(await object.arrayBuffer());
    if (bytes.length !== object.size) throw new PreparedReportStorageUnavailable();
    return bytes;
  }
  try {
    const existing = await fetchBody();
    if (existing) {
      // An older object with a different gzip encoding is reusable only if
      // its exact raw content matches. Never overwrite conflicting evidence.
      if (!matches(existing)) throw new PreparedReportStorageUnavailable("Existing report object failed integrity verification.");
      return entry.marker;
    }
    await bucket.put(entry.marker.key, entry.body);
    const committed = await fetchBody();
    // Exact compressed read-back proves durability without a second gzip
    // decompression when the provider retained the validated candidate bytes.
    if (!committed || !matches(committed)) throw new PreparedReportStorageUnavailable("Report object failed durability verification.");
    return entry.marker;
  } catch (error) {
    if (error instanceof PreparedReportStorageUnavailable) throw error;
    throw new PreparedReportStorageUnavailable();
  }
}

export async function stagePreparedReportObjects(bucket, payload, reportJson, expectedPreviews) {
  // Validate the entire set, including all metadata and preview bytes, before
  // any object read/write. The caller then atomically stores returned pointers
  // with report identity and completed job state in D1.
  const verified = verifyPreparedReportObjects(payload, reportJson, expectedPreviews);
  const report = await persistVerifiedObject(bucket, verified.report);
  const previews = [];
  for (const preview of verified.previews) previews.push(await persistVerifiedObject(bucket, preview));
  return { report, previews };
}
