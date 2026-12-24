import { describe, expect, it } from "vitest";
import { defaultMarketplacePageCount } from "./marketplace-pagination.mjs";
import { fetchMarketplacePages, mergeRankedCandidates, selectCandidateWindow } from "./candidate-discovery.mjs";

function candidate(index, overrides = {}) {
  return {
    extensionId: `example.extension-${index}`,
    version: "1.0.0",
    rank: index + 1,
    source: "marketplace",
    ...overrides,
  };
}

describe("ranked candidate windows", () => {
  it("discovers through the final 10,000-extension window in bounded batches", async () => {
    const offset = 9900;
    const count = 100;
    let inFlight = 0;
    let maxInFlight = 0;
    const pages = await fetchMarketplacePages(defaultMarketplacePageCount(offset + count), async page => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      inFlight--;
      return Array.from({ length: 100 }, (_, index) => candidate((page - 1) * 100 + index));
    });
    expect(pages).toHaveLength(10_000);
    expect(maxInFlight).toBe(4);
    const ranked = mergeRankedCandidates([], pages);
    const first = selectCandidateWindow(ranked, 0, count);
    const next = selectCandidateWindow(ranked, count, count);
    const last = selectCandidateWindow(ranked, offset, count);
    expect(new Set([...first, ...next, ...last].map(item => item.extensionId)).size).toBe(300);
    expect(last[0].extensionId).toBe("example.extension-9900");
    expect(last[99].extensionId).toBe("example.extension-9999");
  });

  it("rejects an incomplete tail window before any queue writes", () => {
    expect(() => selectCandidateWindow([candidate(0), candidate(1)], 1, 2))
      .toThrow(/only 1 are available/);
  });

  it("protects provider identity, advances Marketplace versions and deduplicates case-insensitive IDs", () => {
    const catalog = [
      candidate(0, { extensionId: "Example.Extension-0", source: "d1-catalog", registry: "vs-marketplace" }),
      candidate(1, { source: "d1-catalog", registry: "openvsx" }),
      candidate(2, { source: "d1-catalog" }),
    ];
    const marketplace = [
      candidate(0, { version: "2.0.0" }),
      candidate(0, { version: "3.0.0", rank: 101 }),
      candidate(1, { version: "2.0.0" }),
      candidate(2, { version: "2.0.0" }),
    ];
    const result = mergeRankedCandidates(catalog, marketplace);
    expect(result).toHaveLength(3);
    expect(result[0]).toMatchObject({ extensionId: "Example.Extension-0", version: "2.0.0" });
    expect(result[1].version).toBe("1.0.0");
    expect(result[2].version).toBe("1.0.0");
  });

  it("keeps an exact selected release set (including two versions of one ID) in refresh mode", () => {
    const exact = [candidate(0), candidate(0, { version: "0.9.0" })];
    expect(selectCandidateWindow(exact, 0, 2)).toEqual(exact);
  });

  it("retries transient errors within a budget, but not permanent failures", async () => {
    let attempts = 0;
    const sleeps = [];
    const data = await fetchMarketplacePages(1, async () => {
      attempts++;
      if (attempts < 3) throw Object.assign(new Error("limited"), { status: 429, retryAfterMs: 10 });
      return [candidate(0)];
    }, { sleep: async ms => sleeps.push(ms) });
    expect(data).toHaveLength(1);
    expect(attempts).toBe(3);
    expect(sleeps).toEqual([10, 10]);

    attempts = 0;
    await expect(fetchMarketplacePages(1, async () => {
      attempts++;
      throw Object.assign(new Error("forbidden"), { status: 403 });
    }, { sleep: async () => {} })).rejects.toThrow("forbidden");
    expect(attempts).toBe(1);

    attempts = 0;
    await expect(fetchMarketplacePages(1, async () => {
      attempts++;
      throw Object.assign(new Error("unavailable"), { status: 503 });
    }, { sleep: async () => {} })).rejects.toThrow("unavailable");
    expect(attempts).toBe(3);
  });
});
