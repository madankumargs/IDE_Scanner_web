import { describe, expect, it, vi } from "vitest";
import { gzipSync } from "node:zlib";
import {
  decodeReportObject,
  encodeReportObject,
  MAX_REPORT_BYTES,
  parseReportObjectMarker,
  readReportObject,
  stageReportObject,
} from "./cloudflare-report-object-storage.mjs";

const report = JSON.stringify({
  metadata: { scanner_build: "fixture" },
  extensions: [{ extension_id: "test.example", version: "1.0.0",
    evidence: { findings: Array.from({ length: 1_000 }, (_, i) => ({ path: `src/file-${i}.js`, details: "repeated evidence 🌐" })) } }],
});

function privateBucket() {
  const objects = new Map();
  return {
    objects,
    get: vi.fn(async (key) => {
      const body = objects.get(key);
      return body ? { size: body.byteLength, arrayBuffer: async () => Uint8Array.from(body).buffer } : null;
    }),
    put: vi.fn(async (key, body) => { objects.set(key, Uint8Array.from(body)); }),
  };
}

describe("content addressed private scan report storage", () => {
  it("compresses and restores the exact Unicode report", () => {
    const { marker, body } = encodeReportObject(report);
    expect(body.byteLength).toBeLessThan(marker.bytes / 3);
    expect(marker.bytes).toBe(Buffer.byteLength(report));
    expect(parseReportObjectMarker(JSON.stringify(marker))).toEqual(marker);
    expect(decodeReportObject(marker, body)).toBe(report);
    expect(encodeReportObject(report).marker).toEqual(marker);
    expect(encodeReportObject(JSON.stringify({ ...JSON.parse(report), changed: true })).marker.key).not.toBe(marker.key);
  });

  it("rejects arbitrary keys, malformed pointers, corrupt bodies and decompression bombs", async () => {
    const bucket = privateBucket();
    const { marker, body } = encodeReportObject(report);
    expect(await readReportObject(bucket, { ...marker, key: "other-object" })).toBeNull();
    expect(bucket.get).not.toHaveBeenCalled();
    expect(parseReportObjectMarker({ ...marker, bytes: MAX_REPORT_BYTES + 1 })).toBeNull();
    expect(decodeReportObject({ ...marker, bytes: 1 }, body)).toBeNull();
    expect(decodeReportObject(marker, body.subarray(0, body.length - 1))).toBeNull();
    expect(decodeReportObject(marker, gzipSync("different"))).toBeNull();
    expect(decodeReportObject(marker, gzipSync("x".repeat(marker.bytes + 1024)))).toBeNull();
    expect(() => encodeReportObject("not JSON")).toThrow();
  });

  it("does not return a pointer until the immutable body has been written and verified", async () => {
    const bucket = privateBucket();
    const marker = await stageReportObject(bucket, report);
    expect(await readReportObject(bucket, marker)).toBe(report);
    expect(await stageReportObject(bucket, report)).toEqual(marker);
    expect(bucket.put).toHaveBeenCalledTimes(1);
    bucket.objects.set(marker.key, gzipSync("different"));
    expect(await readReportObject(bucket, marker)).toBeNull();
    await expect(stageReportObject(bucket, report)).rejects.toThrow(/integrity/);
    expect(bucket.put).toHaveBeenCalledTimes(1);
  });

  it("does not mistake missing objects, failed writes, or transient reads for a report", async () => {
    const bucket = privateBucket();
    const { marker } = encodeReportObject(report);
    expect(await readReportObject(bucket, marker)).toBeNull();
    bucket.put.mockResolvedValueOnce(undefined);
    await expect(stageReportObject(bucket, report)).rejects.toThrow(/durability/);
    bucket.put.mockRejectedValueOnce(new Error("quota"));
    await expect(stageReportObject(bucket, report)).rejects.toThrow("quota");
    bucket.get.mockRejectedValueOnce(new Error("storage unavailable"));
    await expect(readReportObject(bucket, marker)).rejects.toThrow("storage unavailable");
  });

  it("refuses oversized objects without reading their bodies", async () => {
    const bucket = privateBucket();
    const { marker } = encodeReportObject(report);
    const arrayBuffer = vi.fn();
    bucket.get.mockResolvedValueOnce({ size: 20 * 1024 * 1024, arrayBuffer });
    expect(await readReportObject(bucket, marker)).toBeNull();
    expect(arrayBuffer).not.toHaveBeenCalled();
  });
});
