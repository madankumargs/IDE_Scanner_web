import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { encodeReportObject } from "./cloudflare-report-object-storage.mjs";
import { hydrateReportRows, pageReportRows, REPORT_CHUNK_GROUP, REPORT_METADATA_PAGE } from "./cloudflare-report-pages.mjs";

describe("windowed exact report publication", () => {
  it("visits 10,000 distinct candidate identities without retaining decoded report bodies", async () => {
    const raw = JSON.stringify({ metadata: { fixture: true }, extensions: [] });
    const { marker, body } = encodeReportObject(raw);
    const pointer = JSON.stringify(marker);
    const chunked = JSON.stringify({ chunked: true, chunk_count: 2, sha256: createHash("sha256").update(raw).digest("hex") });
    const fetchPage = vi.fn(async (cursor, limit) => {
      const start = cursor ? Number(cursor) + 1 : 1;
      return Array.from({ length: Math.max(0, Math.min(limit, 10000 - start + 1)) }, (_, index) => {
        const id = start + index;
        return { scan_id: String(id), extension_id: `test.extension-${id}`, version: "1.0.0",
          report_json: id % 3 === 0 ? chunked : id % 3 === 1 ? pointer : raw };
      });
    });
    const fetchChunks = vi.fn(async ids => {
      expect(ids.length).toBeLessThanOrEqual(REPORT_CHUNK_GROUP);
      return ids.flatMap(scan_id => [{ scan_id, chunk_index: 0, content: raw.slice(0, 20) }, { scan_id, chunk_index: 1, content: raw.slice(20) }]);
    });
    let active = 0;
    const reader = { get: vi.fn(async key => {
      expect(key).toBe(marker.key);
      active++;
      expect(active).toBe(1);
      return { size: body.length, arrayBuffer: async () => { active--; return Uint8Array.from(body).buffer; } };
    }) };
    let count = 0;
    const projected = new Set();
    for await (const row of pageReportRows(fetchPage, row => Number(row.scan_id), fetchChunks, reader, (left, right) => left - right)) {
      expect(row.report_json).toBe(raw);
      expect(Number(row.scan_id)).toBe(++count);
      projected.add(row.extension_id);
    }
    expect(projected.size).toBe(10000);
    expect(fetchPage).toHaveBeenCalledTimes(10000 / REPORT_METADATA_PAGE + 1);
    expect(reader.get).toHaveBeenCalledTimes(3334);
    expect(active).toBe(0);
  });

  it("preserves missing-body failure, refuses overlong pages and detects a stalled metadata cursor", async () => {
    const { marker } = encodeReportObject("{}");
    const row = { scan_id: "one", report_json: JSON.stringify(marker) };
    const read = [];
    for await (const result of hydrateReportRows([row], () => [], { get: async () => null })) read.push(result.report_json);
    expect(read).toEqual([""]);
    const repeat = Array.from({ length: REPORT_METADATA_PAGE }, (_, n) => ({ scan_id: String(n + 1), report_json: "{}" }));
    const collect = async rows => { for await (const row of rows) expect(row.report_json).toBe("{}"); };
    await expect(collect(pageReportRows(() => repeat, row => Number(row.scan_id), () => [], undefined, (left, right) => left - right))).rejects.toThrow(/duplicate report scan identity|cursor did not advance/);
    const bodyRead = vi.fn();
    const unordered = [{ scan_id: "3", report_json: row.report_json }, { scan_id: "2", report_json: row.report_json }];
    await expect(collect(pageReportRows(() => unordered, row => Number(row.scan_id), () => [], { get: bodyRead }, (left, right) => left - right))).rejects.toThrow(/cursor did not advance/);
    expect(bodyRead).not.toHaveBeenCalled();
    await expect(collect(pageReportRows(() => [row, row], r => r.scan_id, () => [], { get: bodyRead }, (left, right) => left.localeCompare(right)))).rejects.toThrow(/duplicate report scan identity/);
    expect(bodyRead).not.toHaveBeenCalled();
    await expect(collect(pageReportRows(() => [...repeat, row], row => Number(row.scan_id), () => [], undefined, (left, right) => left - right))).rejects.toThrow(/Invalid report metadata page/);
  });
});
