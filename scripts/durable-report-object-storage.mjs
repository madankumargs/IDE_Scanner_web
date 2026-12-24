import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import {
  decodeReportObject, REPORT_OBJECT_FORMAT, MAX_REPORT_BYTES, MAX_COMPRESSED_BYTES,
} from "./cloudflare-report-object-storage.mjs";

/**
 * PRIVATE storage adapter rehearsal only. No Worker entry-point export,
 * namespace, public route or production binding is established here.
 *
 * The existing D1 scan/report access check must authorize an exact report
 * before the Worker invokes this bucket. A content hash is not a credential.
 */
export const DURABLE_REPORT_SHARD_COUNT = 16;
export const DURABLE_REPORT_SHARD_PAYLOAD_CAP = 200_000_000;
export const DURABLE_REPORT_SHARD_PHYSICAL_CAP = 250_000_000;
export const DURABLE_REPORT_CHUNK_BYTES = 2 * 1024 * 1024;
export const DURABLE_REPORT_SHARD_OBJECT_CAP = 10_000;
const PREFIX = "report-archive-v1-";
const KEY_PATTERN = /^reports\/v1\/([a-f0-9]{64})\.json\.gz$/;
const HEX = /^[a-f0-9]{64}$/;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

export class DurableReportArchiveError extends Error {
  constructor(message = "Private report archive unavailable.", status = 503) {
    super(message);
    this.status = status;
  }
}

function reject(message = "Private report archive failed integrity verification.") {
  throw new DurableReportArchiveError(message);
}
function keyDigest(key) {
  if (typeof key !== "string" || !KEY_PATTERN.test(key)) reject("Invalid private report archive key.");
  return KEY_PATTERN.exec(key)[1];
}
export function durableReportShardName(key) {
  return PREFIX + keyDigest(key)[0];
}
function bytes(value) {
  if (!(value instanceof Uint8Array) && !(value instanceof ArrayBuffer)) reject();
  return Buffer.from(value);
}
function exactBuffer(value) {
  return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
}
function bounded(value, max) {
  return Number.isSafeInteger(value) && value > 0 && value <= max;
}
function checkedBody(value) {
  const body = bytes(value);
  if (!bounded(body.length, MAX_COMPRESSED_BYTES)) reject();
  return body;
}
function validateCandidate(key, input) {
  const sha256 = keyDigest(key);
  const compressed = checkedBody(input);
  let raw;
  try {
    raw = gunzipSync(compressed, { maxOutputLength: MAX_REPORT_BYTES + 64 * 1024 });
  } catch { reject(); }
  if (!bounded(raw.length, MAX_REPORT_BYTES) || hash(raw) !== sha256) reject();
  let json;
  try {
    json = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
    JSON.parse(json);
  } catch { reject(); }
  return { key, sha256, rawBytes: raw.length, compressedSha: hash(compressed), compressed, json };
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS report_objects(
    object_key TEXT PRIMARY KEY NOT NULL,
    raw_sha256 TEXT NOT NULL,
    raw_bytes INTEGER NOT NULL,
    compressed_sha256 TEXT NOT NULL,
    compressed_bytes INTEGER NOT NULL,
    chunk_count INTEGER NOT NULL,
    body BLOB
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS report_object_chunks(
    object_key TEXT NOT NULL REFERENCES report_objects(object_key),
    chunk_index INTEGER NOT NULL,
    body BLOB NOT NULL,
    PRIMARY KEY(object_key, chunk_index)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS report_archive_capacity(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    payload_bytes INTEGER NOT NULL CHECK(payload_bytes>=0),
    object_count INTEGER NOT NULL CHECK(object_count>=0)
  )`,
];

/**
 * Small SQL storage contract shared by the local SQLite rehearsal and a
 * future private SQLite-backed Durable Object RPC implementation:
 * storage.sql.exec(...).toArray(), storage.sql.databaseSize,
 * storage.transactionSync(callback), storage.sync().
 */
export function createDurableReportShard(storage, shardName, {
  maxPayloadBytes = DURABLE_REPORT_SHARD_PAYLOAD_CAP,
  maxPhysicalBytes = DURABLE_REPORT_SHARD_PHYSICAL_CAP,
} = {}) {
  if (!new RegExp("^" + PREFIX + "[a-f0-9]$").test(shardName)
    || !bounded(maxPayloadBytes, DURABLE_REPORT_SHARD_PAYLOAD_CAP)
    || !bounded(maxPhysicalBytes, DURABLE_REPORT_SHARD_PHYSICAL_CAP)
    || typeof storage?.sql?.exec !== "function" || typeof storage?.transactionSync !== "function"
    || typeof storage?.sync !== "function") reject("Invalid private archive shard configuration.");
  const sql = storage.sql;
  const rows = (statement, ...values) => sql.exec(statement, ...values).toArray();
  const first = (statement, ...values) => rows(statement, ...values)[0] ?? null;
  const capacityRow = () => first("SELECT payload_bytes,object_count FROM report_archive_capacity WHERE singleton=1");

  let expectedLedger = null;
  // A brand-new shard initializes its ledger. Never reset a missing ledger
  // from a nonempty shard; that would allow an unsafe capacity underestimate.
  storage.transactionSync(() => {
    for (const statement of SCHEMA) sql.exec(statement);
    if (!capacityRow()
      && !first("SELECT object_key FROM report_objects LIMIT 1")
      && !first("SELECT object_key FROM report_object_chunks LIMIT 1")) {
      sql.exec("INSERT INTO report_archive_capacity(singleton,payload_bytes,object_count) VALUES(1,0,0)");
    }
    // Reconcile at most cap+1 metadata rows on object initialization.
    // The indexed header scan never materializes evidence bodies. Do not
    // silently repair a disagreement; leave existing reads available.
    const ledger = capacityRow();
    const measured = first(`SELECT COUNT(*) AS object_count,
        COALESCE(SUM(CASE WHEN compressed_bytes BETWEEN 1 AND ? THEN compressed_bytes ELSE 0 END),0) AS payload_bytes,
        COALESCE(SUM(CASE WHEN compressed_bytes BETWEEN 1 AND ? THEN 0 ELSE 1 END),0) AS invalid_count
      FROM (SELECT compressed_bytes FROM report_objects LIMIT ?)`, MAX_COMPRESSED_BYTES, MAX_COMPRESSED_BYTES, DURABLE_REPORT_SHARD_OBJECT_CAP + 1);
    if (ledger && measured && Number.isSafeInteger(ledger.payload_bytes) && ledger.payload_bytes >= 0
      && Number.isSafeInteger(ledger.object_count) && ledger.object_count >= 0
      && measured.invalid_count === 0 && measured.object_count <= DURABLE_REPORT_SHARD_OBJECT_CAP
      && ledger.object_count === measured.object_count && ledger.payload_bytes === measured.payload_bytes) {
      expectedLedger = { payloadBytes: ledger.payload_bytes, objectCount: ledger.object_count };
    }
  });

  function checkShard(key) {
    const sha256 = keyDigest(key);
    if (durableReportShardName(key) !== shardName) reject("Report key does not belong to this private shard.");
    return sha256;
  }

  function load(key) {
    const sha256 = checkShard(key);
    const row = first("SELECT raw_sha256,raw_bytes,compressed_sha256,compressed_bytes,chunk_count,body FROM report_objects WHERE object_key=?", key);
    if (!row) {
      if (first("SELECT chunk_index FROM report_object_chunks WHERE object_key=? LIMIT 1", key)) reject();
      return null;
    }
    if (row.raw_sha256 !== sha256 || !bounded(row.raw_bytes, MAX_REPORT_BYTES)
      || !HEX.test(String(row.compressed_sha256 || "")) || !bounded(row.compressed_bytes, MAX_COMPRESSED_BYTES)
      || !Number.isSafeInteger(row.chunk_count) || row.chunk_count < 0) reject();
    let body;
    if (row.chunk_count === 0) {
      if (row.compressed_bytes > DURABLE_REPORT_CHUNK_BYTES
        || first("SELECT chunk_index FROM report_object_chunks WHERE object_key=? LIMIT 1", key)) reject();
      body = checkedBody(row.body);
    } else {
      const expectedCount = Math.ceil(row.compressed_bytes / DURABLE_REPORT_CHUNK_BYTES);
      if (row.body !== null || row.compressed_bytes <= DURABLE_REPORT_CHUNK_BYTES
        || row.chunk_count !== expectedCount || expectedCount > Math.ceil(MAX_COMPRESSED_BYTES / DURABLE_REPORT_CHUNK_BYTES)) reject();
      const chunks = rows("SELECT chunk_index,body FROM report_object_chunks WHERE object_key=? ORDER BY chunk_index LIMIT ?", key, expectedCount + 1);
      if (chunks.length !== expectedCount) reject();
      const parts = chunks.map((chunk, index) => {
        const expectedBytes = Math.min(DURABLE_REPORT_CHUNK_BYTES, row.compressed_bytes - index * DURABLE_REPORT_CHUNK_BYTES);
        const part = bytes(chunk.body);
        if (chunk.chunk_index !== index || part.length !== expectedBytes) reject();
        return part;
      });
      body = Buffer.concat(parts, row.compressed_bytes);
    }
    if (body.length !== row.compressed_bytes || hash(body) !== row.compressed_sha256) reject();
    return { sha256, rawBytes: row.raw_bytes, body };
  }

  function capacity() {
    const row = capacityRow();
    const physicalBytes = sql.databaseSize;
    if (!row || !Number.isSafeInteger(row.payload_bytes) || row.payload_bytes < 0
      || !Number.isSafeInteger(row.object_count) || row.object_count < 0
      || !Number.isSafeInteger(physicalBytes) || physicalBytes < 0) {
      reject("Private archive capacity ledger unavailable; new writes blocked.");
    }
    return { payloadBytes: row.payload_bytes, objectCount: row.object_count, physicalBytes };
  }

  return {
    /** Future internal RPC method; existing codec rechecks exact raw hash. */
    async readReportObject(key) {
      const loaded = load(key);
      if (!loaded) return null;
      // The D1 pointer may be established after a retry sees an existing
      // object. Require durable sync before acknowledging that exact read.
      await storage.sync();
      return { size: loaded.body.length, bytes: exactBuffer(loaded.body) };
    },

    /**
     * Immutable append. Strongly consistent SQL transaction includes header,
     * chunks and capacity ledger. Never overwrite or delete prior evidence.
     */
    async putReportObject(key, input) {
      checkShard(key);
      const candidate = validateCandidate(key, input);
      const created = storage.transactionSync(() => {
        const existing = load(key);
        if (existing) {
          const marker = { format: REPORT_OBJECT_FORMAT, sha256: existing.sha256, key, bytes: existing.rawBytes };
          if (decodeReportObject(marker, existing.body) !== candidate.json) reject();
          // Different gzip encodings may legitimately have identical raw
          // evidence. Preserve the first durably verified compressed body.
          return false;
        }

        const previous = capacity();
        if (!expectedLedger || previous.payloadBytes !== expectedLedger.payloadBytes
          || previous.objectCount !== expectedLedger.objectCount) {
          reject("Private archive capacity ledger mismatch; new writes blocked.");
        }
        const projected = previous.payloadBytes + candidate.compressed.length;
        if (projected > maxPayloadBytes || previous.physicalBytes >= maxPhysicalBytes
          || previous.objectCount >= DURABLE_REPORT_SHARD_OBJECT_CAP) {
          throw new DurableReportArchiveError("Private archive shard capacity exhausted; existing evidence preserved.", 507);
        }
        const chunkCount = candidate.compressed.length > DURABLE_REPORT_CHUNK_BYTES
          ? Math.ceil(candidate.compressed.length / DURABLE_REPORT_CHUNK_BYTES) : 0;
        sql.exec(`INSERT INTO report_objects(object_key,raw_sha256,raw_bytes,compressed_sha256,compressed_bytes,chunk_count,body)
                  VALUES(?,?,?,?,?,?,?)`, key, candidate.sha256, candidate.rawBytes, candidate.compressedSha,
          candidate.compressed.length, chunkCount, chunkCount ? null : exactBuffer(candidate.compressed));
        for (let index = 0; index < chunkCount; index++) {
          const start = index * DURABLE_REPORT_CHUNK_BYTES;
          sql.exec("INSERT INTO report_object_chunks(object_key,chunk_index,body) VALUES(?,?,?)",
            key, index, exactBuffer(candidate.compressed.subarray(start, start + DURABLE_REPORT_CHUNK_BYTES)));
        }
        sql.exec("UPDATE report_archive_capacity SET payload_bytes=?,object_count=? WHERE singleton=1", projected, previous.objectCount + 1);
        const after = capacity();
        if (after.payloadBytes !== projected || after.objectCount !== previous.objectCount + 1) reject();
        if (after.physicalBytes > maxPhysicalBytes) {
          // Abort the whole transaction. Do not truncate, move, or delete data
          // to force space, and never commit a partial object's pointer.
          throw new DurableReportArchiveError("Private archive shard capacity exhausted; existing evidence preserved.", 507);
        }
        const stored = load(key);
        if (!stored || stored.rawBytes !== candidate.rawBytes || !stored.body.equals(candidate.compressed)) reject();
        return { payloadBytes: projected, objectCount: previous.objectCount + 1 };
      });
      if (created) expectedLedger = created;
      // A failing sync leaves no published D1 pointer. A later exact retry
      // can reuse a durably verified object rather than overwrite it.
      await storage.sync();
      return { created: Boolean(created) };
    },

    // Only for a trusted local/staging operator, not a public API.
    capacity,
  };
}

/**
 * Adapter for the existing content-addressed object codec. Future namespace
 * stubs expose the private RPC methods above. There is no public fetch route
 * and no fallback to another shard or backend on missing/corrupt content.
 */
export function createDurableReportBucket(namespace) {
  if (typeof namespace?.getByName !== "function") reject("Private archive binding unavailable.");
  const stubFor = key => namespace.getByName(durableReportShardName(key));
  return {
    async get(key) {
      const stored = await stubFor(key).readReportObject(key);
      if (stored === null) return null;
      const body = checkedBody(stored?.bytes);
      if (stored.size !== body.length) reject();
      return { size: body.length, arrayBuffer: async () => exactBuffer(body) };
    },
    async put(key, input) {
      const body = checkedBody(input);
      await stubFor(key).putReportObject(key, exactBuffer(body));
    },
  };
}
