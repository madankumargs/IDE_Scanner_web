import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  decodeReportObject, encodeReportObject, readReportObject, stageReportObject,
} from "./cloudflare-report-object-storage.mjs";
import {
  DURABLE_REPORT_CHUNK_BYTES, DURABLE_REPORT_SHARD_PAYLOAD_CAP, durableReportShardName, createDurableReportShard,
} from "./durable-report-object-storage.mjs";
import { createSqliteDurableArchiveFixture } from "./durable-report-object-storage.fixture.mjs";

const fixtures = [];
function local(options) {
  const fixture = createSqliteDurableArchiveFixture(options);
  fixtures.push(fixture);
  return fixture;
}
afterEach(() => {
  while (fixtures.length) fixtures.pop().close();
});

describe("private SQLite-backed Durable Object bucket rehearsal", () => {
  it("reuses the current gzip/digest marker contract for reports and individual previews", async () => {
    const { bucket, getShard } = local();
    const report = JSON.stringify({ extension: "example.extension", files: [{ path: "main.js" }] });
    const preview = JSON.stringify("const fixture = true;");
    for (const payload of [report, preview]) {
      const marker = await stageReportObject(bucket, payload);
      expect(marker).toEqual(encodeReportObject(payload).marker);
      expect(await readReportObject(bucket, marker)).toBe(payload);
      expect(durableReportShardName(marker.key)).toBe("report-archive-v1-" + marker.sha256[0]);
      const previous = getShard(durableReportShardName(marker.key)).archive.capacity();
      await expect(stageReportObject(bucket, payload)).resolves.toEqual(marker);
      expect(getShard(durableReportShardName(marker.key)).archive.capacity()).toEqual(previous);
    }
  });

  it("preserves the first valid compression of the same raw evidence and rejects a conflicting key", async () => {
    const { bucket } = local();
    const payload = JSON.stringify({ findings: Array.from({ length: 100 }, (_, i) => ({ id: i, summary: "fixture evidence" })) });
    const { marker, body } = encodeReportObject(payload);
    await bucket.put(marker.key, body);
    const first = Buffer.from(await (await bucket.get(marker.key)).arrayBuffer());
    const alternate = gzipSync(Buffer.from(payload), { level: 1 });
    await bucket.put(marker.key, alternate);
    expect(Buffer.from(await (await bucket.get(marker.key)).arrayBuffer())).toEqual(first);
    await expect(bucket.put(marker.key, encodeReportObject(JSON.stringify({ altered: true })).body)).rejects.toThrow(/integrity/i);
    expect(await readReportObject(bucket, marker)).toBe(payload);
  });

  it("stores larger compressed reports in ordered 2 MiB chunks and fails closed on missing chunks", async () => {
    const { bucket, getShard } = local();
    // Random synthetic bytes prevent a giant repeated string from
    // compressing into one tiny object; no real report/customer data.
    const payload = JSON.stringify({ fixture: randomBytes(3 * 1024 * 1024).toString("base64") });
    const { marker, body } = encodeReportObject(payload);
    expect(body.length).toBeGreaterThan(DURABLE_REPORT_CHUNK_BYTES);
    await expect(stageReportObject(bucket, payload)).resolves.toEqual(marker);
    const { db } = getShard(durableReportShardName(marker.key));
    const header = db.prepare("SELECT chunk_count,body FROM report_objects WHERE object_key=?").get(marker.key);
    expect(header.chunk_count).toBe(Math.ceil(body.length / DURABLE_REPORT_CHUNK_BYTES));
    expect(header.body).toBeNull();
    expect(await readReportObject(bucket, marker)).toBe(payload);
    db.prepare("DELETE FROM report_object_chunks WHERE object_key=? AND chunk_index=1").run(marker.key);
    await expect(bucket.get(marker.key)).rejects.toThrow(/integrity/i);
    await expect(bucket.put(marker.key, body)).rejects.toThrow(/integrity/i);
  });

  it("rejects a changed inline compressed body and never overwrites it", async () => {
    const { bucket, getShard } = local();
    const { marker, body } = encodeReportObject(JSON.stringify({ fixture: "immutable" }));
    await bucket.put(marker.key, body);
    const { db } = getShard(durableReportShardName(marker.key));
    const corrupted = Buffer.from(body);
    corrupted[corrupted.length - 1] ^= 0xff;
    db.prepare("UPDATE report_objects SET body=? WHERE object_key=?").run(corrupted, marker.key);
    await expect(readReportObject(bucket, marker)).rejects.toThrow(/integrity/i);
    await expect(bucket.put(marker.key, body)).rejects.toThrow(/integrity/i);
    expect(Buffer.from(db.prepare("SELECT body FROM report_objects WHERE object_key=?").get(marker.key).body)).toEqual(corrupted);
  });

  it("rejects an inline object with an unexpected chunk and preserves bytes", async () => {
    const { bucket, getShard } = local();
    const { marker, body } = encodeReportObject(JSON.stringify({ fixture: "inline" }));
    await bucket.put(marker.key, body);
    const { db } = getShard(durableReportShardName(marker.key));
    db.prepare("INSERT INTO report_object_chunks(object_key,chunk_index,body) VALUES(?,?,?)").run(marker.key, 0, Buffer.from("extra"));
    await expect(bucket.get(marker.key)).rejects.toThrow(/integrity/i);
    await expect(bucket.put(marker.key, body)).rejects.toThrow(/integrity/i);
  });

  it("blocks new writes with undercounted ledger in memory and after cold start", async () => {
    const { bucket, getShard } = local();
    const original = encodeReportObject(JSON.stringify({ fixture: "prior" }));
    await bucket.put(original.marker.key, original.body);
    const name = durableReportShardName(original.marker.key);
    const { db, storage } = getShard(name);
    db.exec("UPDATE report_archive_capacity SET payload_bytes=0,object_count=0");
    let other;
    for (let i=0;i<100;i++) {
      const candidate=encodeReportObject(JSON.stringify({ other: i }));
      if (durableReportShardName(candidate.marker.key)===name) { other=candidate; break; }
    }
    expect(other).toBeDefined();
    await expect(bucket.put(other.marker.key,other.body)).rejects.toThrow(/ledger mismatch/);
    const restarted=createDurableReportShard(storage,name);
    await expect(restarted.putReportObject(other.marker.key,other.body)).rejects.toThrow(/ledger mismatch/);
    expect(await readReportObject(bucket,original.marker)).toBe(JSON.stringify({ fixture: "prior" }));
  });

  it("fails closed on the logical payload guardrail and keeps existing evidence readable", async () => {
    const json = JSON.stringify({ original: "keep me" });
    const original = encodeReportObject(json);
    const { bucket, getShard } = local({ maxPayloadBytes: original.body.length });
    await bucket.put(original.marker.key, original.body);
    // Find another valid report assigned to the same shard.
    let other;
    for (let i = 0; i < 100; i++) {
      const candidate = encodeReportObject(JSON.stringify({ other: i }));
      if (durableReportShardName(candidate.marker.key) === durableReportShardName(original.marker.key)) { other = candidate; break; }
    }
    expect(other).toBeDefined();
    await expect(bucket.put(other.marker.key, other.body)).rejects.toMatchObject({ status: 507 });
    const shard = getShard(durableReportShardName(original.marker.key));
    expect(shard.archive.capacity()).toMatchObject({ payloadBytes: original.body.length, objectCount: 1 });
    expect(await bucket.get(other.marker.key)).toBeNull();
    expect(await readReportObject(bucket, original.marker)).toBe(json);
  });

  it("rolls back object writes which exceed physical shard headroom", async () => {
    const { bucket, getShard } = local({ maxPhysicalBytes: 32_768 });
    const payload = JSON.stringify({ fixture: randomBytes(256 * 1024).toString("base64") });
    const { marker, body } = encodeReportObject(payload);
    await expect(bucket.put(marker.key, body)).rejects.toMatchObject({ status: 507 });
    const shard = getShard(durableReportShardName(marker.key));
    expect(shard.archive.capacity()).toMatchObject({ payloadBytes: 0, objectCount: 0 });
    expect(await bucket.get(marker.key)).toBeNull();
  });

  it("rolls back partial object/chunk inserts on an injected SQL failure", async () => {
    const fixture = local();
    const { bucket, getShard } = fixture;
    const payload = JSON.stringify({ fixture: randomBytes(3 * 1024 * 1024).toString("base64") });
    const { marker, body } = encodeReportObject(payload);
    fixture.failWrites(/INSERT INTO report_object_chunks/);
    await expect(bucket.put(marker.key, body)).rejects.toThrow(/Injected SQLite/);
    const shard = getShard(durableReportShardName(marker.key));
    expect(shard.archive.capacity()).toMatchObject({ payloadBytes: 0, objectCount: 0 });
    expect(await bucket.get(marker.key)).toBeNull();
  });

  it("blocks new writes with a missing capacity ledger without deleting or losing readable objects", async () => {
    const { bucket, getShard } = local();
    const payload = JSON.stringify({ fixture: "keep me" });
    const { marker, body } = encodeReportObject(payload);
    await bucket.put(marker.key, body);
    const shard = getShard(durableReportShardName(marker.key));
    shard.db.exec("DELETE FROM report_archive_capacity");
    expect(await readReportObject(bucket, marker)).toBe(payload);
    let other;
    for (let i = 0; i < 100; i++) {
      const candidate = encodeReportObject(JSON.stringify({ missingLedger: i }));
      if (durableReportShardName(candidate.marker.key) === durableReportShardName(marker.key)) { other = candidate; break; }
    }
    expect(other).toBeDefined();
    await expect(bucket.put(other.marker.key, other.body)).rejects.toThrow(/ledger unavailable/);
    expect(await readReportObject(bucket, marker)).toBe(payload);
  });

  it("does not acknowledge storage failures; exact retry reuses the durable object after sync recovery", async () => {
    const fixture = local();
    const payload = JSON.stringify({ fixture: "sync" });
    const marker = encodeReportObject(payload).marker;
    fixture.failSync();
    await expect(stageReportObject(fixture.bucket, payload)).rejects.toThrow(/sync failure/);
    // A caller never receives a marker to commit in D1 while durability
    // sync is failing, even if the storage transaction already committed.
    await expect(stageReportObject(fixture.bucket, payload)).rejects.toThrow(/sync failure/);
    fixture.failSync(false);
    await expect(stageReportObject(fixture.bucket, payload)).resolves.toEqual(marker);
    expect(fixture.getShard(durableReportShardName(marker.key)).archive.capacity()).toMatchObject({ objectCount: 1 });
  });

  it("rejects arbitrary keys, wrong shard RPCs, malformed gzip and unbounded data", async () => {
    const { bucket, getShard } = local();
    const { marker, body } = encodeReportObject(JSON.stringify({ fixture: "one" }));
    expect(() => durableReportShardName("https://example.test/private")).toThrow();
    await expect(bucket.get("../report")).rejects.toThrow();
    const wrongShard = "report-archive-v1-" + (marker.sha256[0] === "0" ? "1" : "0");
    await expect(getShard(wrongShard).archive.putReportObject(marker.key, body)).rejects.toThrow(/shard/);
    await expect(bucket.put(marker.key, Buffer.from("garbage"))).rejects.toThrow(/integrity/i);
    expect(decodeReportObject(marker, body)).toBe(JSON.stringify({ fixture: "one" }));
    expect(DURABLE_REPORT_SHARD_PAYLOAD_CAP).toBe(200_000_000);
  });
});
