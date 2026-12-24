import { describe, expect, it } from "vitest";
import {
  buildDualRegistryManifest, discoverDualRegistryMetadata, encodeDualRegistryManifest,
  DUAL_REGISTRY_SCHEMA, DISCOVERY_PAGE_SIZE,
} from "./dual-registry-discovery.mjs";

const marketplaceRow = (index, overrides = {}) => ({
  publisher: { publisherName: "market" }, extensionName: `extension-${index}`,
  versions: [{ version: "1.0.0" }], ...overrides,
});
const openRow = (index, overrides = {}) => ({
  namespace: "vsx", name: `extension-${index}`, version: "1.0.0", ...overrides,
});
const mpResponse = rows => ({ results: [{ extensions: rows }] });
const openResponse = (rows, totalSize, offset = 0) => ({ extensions: rows, totalSize, offset });

function fixtureTransport(marketplace, openvsx, trace = []) {
  let active = 0;
  let peak = 0;
  const fetcher = async (input, init) => {
    const url = new URL(input);
    const isMarketplace = url.hostname === "marketplace.visualstudio.com";
    const page = isMarketplace ? JSON.parse(init.body).filters[0].pageNumber
      : Number(url.searchParams.get("offset")) / DISCOVERY_PAGE_SIZE + 1;
    if (isMarketplace) {
      const filter = JSON.parse(init.body).filters[0];
      expect(filter).toMatchObject({ pageSize: 100, sortBy: 4, sortOrder: 2 });
      expect(filter.criteria).toContainEqual({ filterType: 8, value: "Microsoft.VisualStudio.Code" });
      expect(JSON.parse(init.body).flags).toBe(545);
    } else {
      expect(url.hostname).toBe("open-vsx.org");
      expect(url.pathname).toBe("/api/-/search");
      expect(url.searchParams.get("size")).toBe("100");
      expect(url.searchParams.get("sortBy")).toBe("downloadCount");
      expect(url.searchParams.get("sortOrder")).toBe("desc");
      expect(url.searchParams.get("includeAllVersions")).toBe("false");
    }
    trace.push([isMarketplace ? "vs-marketplace" : "openvsx", page]);
    active++;
    peak = Math.max(peak, active);
    await Promise.resolve();
    active--;
    const payload = (isMarketplace ? marketplace : openvsx)[page - 1];
    if (!payload) return { ok: false, status: 400 };
    return { ok: true, json: async () => payload };
  };
  return { fetcher, peak: () => peak };
}

describe("provider-qualified metadata discovery rehearsal", () => {
  it("plans 10,000 distinct IDs across both providers, separately reporting 500 cross-provider collisions", async () => {
    const marketplace = Array.from({ length: 90 }, (_, page) => mpResponse(Array.from({ length: 100 }, (_, index) => marketplaceRow(page * 100 + index))));
    // First 500 IDs collide across providers, even at the same version. The
    // next 1700 are independent Open VSX identities discovered by pagination.
    const openvsx = Array.from({ length: 22 }, (_, page) => openResponse(
      Array.from({ length: 100 }, (_, index) => {
        const id = page * 100 + index;
        return openRow(id, id < 500 ? { namespace: "MARKET" } : {});
      }), 2200, page * 100,
    ));
    const trace = [];
    const { fetcher, peak } = fixtureTransport(marketplace, openvsx, trace);
    const sources = await discoverDualRegistryMetadata({ marketplacePages: 90, openVsxPages: 22, fetcher, sleep: async () => {} });
    const plan = buildDualRegistryManifest({ sources, observedAt: "2026-12-24T00:00:00.000Z" });
    expect(plan.schema_version).toBe(DUAL_REGISTRY_SCHEMA);
    expect(plan.queue_compatible).toBe(false);
    expect(plan.artifact_verified).toBe(false);
    expect(plan.summary).toMatchObject({
      observed_provider_identities: 11200,
      observed_distinct_extension_ids: 10700,
      observed_cross_provider_collision_ids: 500,
      selected_distinct_extension_ids: 10000,
      planning_target_met: true,
    });
    expect(plan.summary.selected_provider_coverage["vs-marketplace"]).toMatchObject({ observed_provider_identities: 9000, selectable_sample_count: 8500, selected_distinct_ids: 8500 });
    expect(plan.summary.selected_provider_coverage.openvsx).toMatchObject({ observed_provider_identities: 2200, selectable_sample_count: 1700, selected_distinct_ids: 1500 });
    expect(peak()).toBeLessThanOrEqual(3);
    expect(trace).toHaveLength(112);
    expect(trace.slice(90, 93)).toEqual([["openvsx", 1], ["openvsx", 2], ["openvsx", 3]]);
    // Balanced output windows include both provider ranks rather than
    // exhaust Marketplace first, without comparing installs/downloads.
    expect(plan.selected_provider_keys.slice(0, 100).some(key => key.startsWith("openvsx:"))).toBe(true);
    const same = plan.entries.filter(item => item.normalized_id === "market.extension-0");
    expect(same).toHaveLength(2);
    expect(same.map(item => item.registry)).toEqual(["vs-marketplace", "openvsx"]);
    expect(same.every(item => item.observed_cross_provider_collision && item.reported_latest_version === "1.0.0")).toBe(true);
    expect(plan.selected_provider_keys).not.toContain("vs-marketplace:market.extension-0");
    expect(plan.selected_provider_keys).not.toContain("openvsx:market.extension-0");
    expect(new Set(plan.selected_provider_keys.map(key => key.split(":")[1])).size).toBe(10000);
    const pinned = encodeDualRegistryManifest(plan);
    expect(pinned.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(encodeDualRegistryManifest(plan).sha256).toBe(pinned.sha256);
  });

  it("deduplicates same-source casing, quarantines conflicting versions and preserves unresolved cross-provider identity", async () => {
    const marketRows = [
      marketplaceRow(0), marketplaceRow(0, { publisher: { publisherName: "MARKET" } }),
      marketplaceRow(1), marketplaceRow(1, { versions: [{ version: "2.0.0" }] }),
      marketplaceRow(2),
      marketplaceRow(3),
      marketplaceRow(4, { versions: [{ version: "1.0.0", targetPlatform: "linux-x64" }, { version: "2.0.0", targetPlatform: "win32-x64" }] }),
    ];
    const openRows = [
      openRow(2, { namespace: "market", version: "latest" }),
      openRow(1), openRow(2), openRow(3),
    ];
    const { fetcher } = fixtureTransport([mpResponse(marketRows)], [openResponse(openRows, 4)]);
    const plan = buildDualRegistryManifest({ sources: await discoverDualRegistryMetadata({ marketplacePages: 1, openVsxPages: 1, fetcher, sleep: async () => {} }),
      targetDistinct: 4, minMarketplace: 1, minOpenVsx: 2 });
    const byKey = new Map(plan.entries.map(entry => [entry.provider_key, entry]));
    expect(byKey.get("vs-marketplace:market.extension-0")).toMatchObject({ occurrence_count: 2, reported_latest_version: "1.0.0", status: "metadata-observed" });
    expect(byKey.get("vs-marketplace:market.extension-1")).toMatchObject({ observed_versions: ["1.0.0","2.0.0"], reported_latest_version: null, status: "version-conflict" });
    expect(byKey.get("vs-marketplace:market.extension-2").observed_cross_provider_collision).toBe(true);
    expect(byKey.get("vs-marketplace:market.extension-4")).toMatchObject({ status: "version-conflict", reported_latest_version: null, platform_hints: ["linux-x64", "win32-x64"] });
    expect(byKey.get("openvsx:market.extension-2")).toMatchObject({ status: "unresolved", observed_cross_provider_collision: true });
    expect(plan.selected_provider_keys).not.toContain("vs-marketplace:market.extension-1");
    expect(plan.selected_provider_keys).not.toContain("vs-marketplace:market.extension-2");
    expect(plan.summary.planning_target_met).toBe(true);
  });

  it("cannot meet a dual-source coverage target using only Marketplace records", async () => {
    const { fetcher } = fixtureTransport([
      mpResponse(Array.from({ length: 10 }, (_, index) => marketplaceRow(index))),
    ], [openResponse([], 0)]);
    const plan = buildDualRegistryManifest({ sources: await discoverDualRegistryMetadata({ marketplacePages: 1, openVsxPages: 1, fetcher, sleep: async () => {} }),
      targetDistinct: 10, minMarketplace: 7, minOpenVsx: 2 });
    expect(plan.summary.selected_distinct_extension_ids).toBe(10);
    expect(plan.summary.selected_provider_coverage.openvsx.provider_shortfall).toBe(2);
    expect(plan.summary.planning_target_met).toBe(false);
  });

  it("flags pagination anomalies instead of silently claiming provider coverage", async () => {
    const { fetcher } = fixtureTransport([mpResponse([marketplaceRow(0)])],
      [openResponse([openRow(0)], 100), openResponse([openRow(0)], 100, 100)]);
    const sources = await discoverDualRegistryMetadata({ marketplacePages: 1, openVsxPages: 2, fetcher, sleep: async () => {} });
    expect(sources[1].anomalies.map(item => item.reason)).toEqual(expect.arrayContaining([
      "short-page-before-reported-total", "nonempty-page-after-short-or-terminal-page", "repeated-provider-result-page",
    ]));
    const plan = buildDualRegistryManifest({ sources, targetDistinct: 2, minMarketplace: 1, minOpenVsx: 1 });
    expect(plan.summary.selected_distinct_extension_ids).toBe(2);
    expect(plan.summary.planning_target_met).toBe(false);
  });

  it("stops extra page waves after an Open VSX terminal window", async () => {
    const trace = [];
    const { fetcher } = fixtureTransport([mpResponse([marketplaceRow(0)])], [
      openResponse([openRow(0)], 1),
      openResponse([], 1, 100),
      openResponse([], 1, 200),
    ], trace);
    const sources = await discoverDualRegistryMetadata({ marketplacePages: 1, openVsxPages: 20, fetcher, sleep: async () => {} });
    expect(sources[1].pages).toHaveLength(3);
    expect(sources[1].termination).toBe("short-page");
    expect(trace.filter(([provider]) => provider === "openvsx")).toHaveLength(3);
  });

  it("honors bounded transient retry and refuses permanent/malformed provider failures", async () => {
    let attempts = 0;
    const sleeps = [];
    const fetcher = async input => {
      const url = new URL(input);
      if (url.hostname === "marketplace.visualstudio.com" && ++attempts < 3) return { ok: false, status: 429, headers: { get: () => "1" } };
      return { ok: true, json: async () => url.hostname === "marketplace.visualstudio.com" ? mpResponse([marketplaceRow(0)]) : openResponse([openRow(0)], 1) };
    };
    await discoverDualRegistryMetadata({ marketplacePages: 1, openVsxPages: 1, fetcher, sleep: async delay => sleeps.push(delay) });
    expect(attempts).toBe(3);
    expect(sleeps).toEqual([1000,1000]);
    attempts = 0;
    await expect(discoverDualRegistryMetadata({ marketplacePages: 1, openVsxPages: 1, fetcher: async () => { attempts++; return { ok: false, status: 403 }; }, sleep: async () => {} })).rejects.toThrow(/403/);
    expect(attempts).toBe(1);
    await expect(discoverDualRegistryMetadata({ marketplacePages: 1, openVsxPages: 1,
      fetcher: async () => ({ ok: true, json: async () => ({}) }), sleep: async () => {} })).rejects.toThrow(/Unexpected Marketplace/);
  });
});
