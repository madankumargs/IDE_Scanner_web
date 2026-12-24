import { afterEach, describe, expect, it, vi } from "vitest";
import { revealCloudflareTarget } from "./notificationTargetEnvelope";
import { reconcileCloudflareBadgeHealth } from "./cloudflareBadgeHealth";

const NOW = "2026-09-16T10:00:00.000Z";
const LATER = "2026-09-16T16:00:00.000Z";
function watch(extensionId = "Publisher.Extension", registry = "vs-marketplace", version = "1.2.3") {
  return { extension_id: extensionId, registry, baseline_version: version, last_observed_version: version };
}

function database({
  watchlist = [watch()],
  rawState,
  teams,
}: {
  watchlist?: Array<Record<string, unknown>>;
  rawState?: string;
  teams?: Array<{ team_id: string; state_json: string }>;
} = {}) {
  const teamRows = teams ?? [{ team_id: "team-1", state_json: rawState ?? JSON.stringify({ watchlist, release_events: [], audit: [] }) }];
  const deliveries: unknown[][] = [];
  const updates: Array<{ team: string; state: { watchlist: Array<Record<string, unknown>>; release_events: Array<Record<string, unknown>>; audit: Array<Record<string, unknown>>; monitoring: Record<string, unknown> } }> = [];
  const db = {
    prepare: vi.fn((query: string) => ({
      bind: vi.fn((...values: unknown[]) => ({
        all: vi.fn().mockResolvedValue({ results: query.includes("FROM app_team_state") ? teamRows : [] }),
        first: vi.fn().mockResolvedValue(null),
        run: vi.fn(async () => {
          if (query.startsWith("INSERT OR IGNORE INTO app_notification_deliveries")) deliveries.push(values);
          if (query.startsWith("UPDATE app_team_state")) updates.push({ team: String(values[2]), state: JSON.parse(String(values[0])) });
          return { success: true, meta: { changes: 1 } };
        }),
      })),
    })),
  } as unknown as D1Database;
  return { db, updates, deliveries };
}

function marketplaceResponse(input: RequestInfo | URL, init: RequestInit | undefined, version: string) {
  expect(String(input)).toContain("marketplace.visualstudio.com");
  const filters = JSON.parse(String(init?.body)).filters as Array<{ criteria: Array<{ filterType: number; value: string }> }>;
  return {
    ok: true,
    json: async () => ({ results: filters.map(filter => {
      const id = filter.criteria.find(item => item.filterType === 7)!.value;
      const [publisherName, ...name] = id.split(".");
      return { extensions: [{ publisher: { publisherName }, extensionName: name.join("."), versions: [{ version }] }] };
    }) }),
  };
}

describe("Cloudflare badge health reconciliation", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("checks already-indexed Marketplace watches against upstream rather than a stale published mirror", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => marketplaceResponse(input, init, "1.2.4"));
    vi.stubGlobal("fetch", fetcher);
    const { db, updates } = database();
    await expect(reconcileCloudflareBadgeHealth(db, NOW)).resolves.toEqual({ teams_checked: 1, teams_changed: 1, releases_detected: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(vi.mocked(db.prepare).mock.calls.some(([query]) => query.includes("registry_section_chunks"))).toBe(false);
    const state = updates[0].state;
    expect(state.watchlist).toEqual([expect.objectContaining({ last_observed_version: "1.2.4", baseline_version: "1.2.3", last_registry_checked_at: NOW })]);
    expect(state.release_events).toEqual([expect.objectContaining({
      extension_id: "Publisher.Extension", registry: "vs-marketplace", target_version: "1.2.4", state: "release_detected",
    })]);
    expect(state.audit).toEqual([expect.objectContaining({ action: "team_release_detected", actor_id: null })]);
    expect(state.monitoring).toMatchObject({ status: "healthy", checked_count: 1 });
    const second = database({ rawState: JSON.stringify(state) });
    await expect(reconcileCloudflareBadgeHealth(second.db, LATER)).resolves.toMatchObject({ releases_detected: 0 });
    expect(second.updates[0].state.release_events).toHaveLength(1);
  });

  it("seals newly queued release targets and does not advance the watch if a key is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => marketplaceResponse(input, init, "1.2.4")));
    const rawState = JSON.stringify({ watchlist: [watch()], channels: [{ id: "channel-1", kind: "generic_webhook", target: "https://example.com/fake-hook" }] });
    const { db, updates, deliveries } = database({ rawState });
    await expect(reconcileCloudflareBadgeHealth(db, NOW)).resolves.toMatchObject({ releases_detected: 0 });
    expect(updates[0].state.watchlist[0]).toMatchObject({ last_observed_version: "1.2.3", pending_observed_version: "1.2.4" });
    expect(updates[0].state.monitoring).toMatchObject({ status: "degraded", deferred_notification_target_count: 1 });
    expect(deliveries).toHaveLength(0);
    await expect(reconcileCloudflareBadgeHealth(db, NOW, "fake-badge-test-key")).resolves.toMatchObject({ releases_detected: 1 });
    expect(deliveries).toHaveLength(1);
    expect(String(deliveries[0][3])).not.toContain("fake-hook");
    expect(revealCloudflareTarget(String(deliveries[0][3]), "fake-badge-test-key")).toBe("https://example.com/fake-hook");
  });

  it("does not let a malformed notification envelope block another workspace's release observation", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => marketplaceResponse(input, init, "1.2.4")));
    const { db, updates, deliveries } = database({ teams: [
      { team_id: "affected", state_json: JSON.stringify({ watchlist: [watch()], channels: [{ id: "bad", kind: "generic_webhook", target: "gr-target:v2.fixture-secret" }] }) },
      { team_id: "healthy", state_json: JSON.stringify({ watchlist: [watch()], channels: [{ id: "good", kind: "generic_webhook", target: "https://example.com/good" }] }) },
    ] });
    await expect(reconcileCloudflareBadgeHealth(db, NOW, "fake-badge-test-key")).resolves.toMatchObject({ teams_checked: 2, releases_detected: 1 });
    expect(updates.find(row => row.team === "affected")?.state.watchlist[0]).toMatchObject({ last_observed_version: "1.2.3", pending_observed_version: "1.2.4" });
    expect(updates.find(row => row.team === "affected")?.state.monitoring).toMatchObject({ status: "degraded", deferred_notification_target_count: 1 });
    expect(JSON.stringify(updates.find(row => row.team === "affected")?.state.monitoring)).not.toContain("fixture-secret");
    expect(updates.find(row => row.team === "healthy")?.state.watchlist[0]).toMatchObject({ last_observed_version: "1.2.4" });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0][1]).toBe("healthy");
  });

  it("records a healthy metadata check for an unchanged upstream version without a release event", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => marketplaceResponse(input, init, "1.2.3")));
    const { db, updates } = database();
    await expect(reconcileCloudflareBadgeHealth(db, NOW)).resolves.toEqual({ teams_checked: 1, teams_changed: 0, releases_detected: 0 });
    expect(updates[0].state.monitoring).toMatchObject({ status: "healthy", last_checked_at: NOW, checked_count: 1 });
    expect(updates[0].state.watchlist[0].last_registry_checked_at).toBe(NOW);
  });

  it("never treats a cached version as fresh when upstream is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("registry unavailable")));
    const { db, updates } = database({ watchlist: [{ ...watch(), last_registry_checked_at: "2026-09-15T12:00:00.000Z" }] });
    await expect(reconcileCloudflareBadgeHealth(db, NOW)).resolves.toMatchObject({ releases_detected: 0 });
    expect(updates[0].state.monitoring).toMatchObject({ status: "degraded", unavailable_count: 1, checked_count: 0 });
    expect(updates[0].state.watchlist[0]).toMatchObject({ last_observed_version: "1.2.3", last_registry_checked_at: "2026-09-15T12:00:00.000Z", last_registry_attempt_at: NOW });
  });

  it("checks Open VSX dotted names by their own exact provider identity", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain("open-vsx.org/api/eclipse/assistant.tools");
      return { ok: true, json: async () => ({ namespace: "eclipse", name: "assistant.tools", version: "3.0.0" }) };
    }));
    const { db, updates } = database({ watchlist: [watch("eclipse.assistant.tools", "openvsx", "2.0.0")] });
    await expect(reconcileCloudflareBadgeHealth(db, NOW)).resolves.toMatchObject({ releases_detected: 1 });
    expect(updates[0].state.watchlist[0]).toMatchObject({ last_observed_version: "3.0.0" });
    expect(updates[0].state.release_events[0].registry).toBe("openvsx");
  });

  it("keeps Marketplace changes while reporting Open VSX lookup failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("open-vsx.org")) throw new Error("registry unavailable");
      return marketplaceResponse(input, init, "1.2.4");
    }));
    const { db, updates } = database({ watchlist: [watch(), watch("eclipse.assistant", "openvsx", "2.0.0")] });
    await expect(reconcileCloudflareBadgeHealth(db, NOW)).resolves.toMatchObject({ releases_detected: 1 });
    expect(updates[0].state.monitoring).toMatchObject({ status: "degraded", unavailable_count: 1, checked_count: 1 });
    expect(updates[0].state.release_events).toEqual([expect.objectContaining({ extension_id: "Publisher.Extension", target_version: "1.2.4" })]);
    expect(updates[0].state.watchlist[1].last_registry_checked_at).toBeUndefined();
  });

  it("does not accept an unexpected extension or nonconcrete release from the provider", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ results: [
        { extensions: [{ publisher: { publisherName: "wrong" }, extensionName: "extension", versions: [{ version: "9.0.0" }] }] },
        { extensions: [{ publisher: { publisherName: "publisher" }, extensionName: "other", versions: [{ version: "latest" }] }] },
      ] }),
    }));
    const { db, updates } = database({ watchlist: [watch(), watch("publisher.other")] });
    await expect(reconcileCloudflareBadgeHealth(db, NOW)).resolves.toMatchObject({ releases_detected: 0 });
    expect(updates[0].state.monitoring).toMatchObject({ status: "degraded", checked_count: 0, unavailable_count: 2 });
  });

  it("does not confuse identical IDs from separate providers and deduplicates same-provider IDs across teams", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("open-vsx.org")) return { ok: true, json: async () => ({ namespace: "publisher", name: "extension", version: "4.0.0" }) };
      expect(JSON.parse(String(init?.body)).filters).toHaveLength(1);
      return marketplaceResponse(input, init, "2.0.0");
    });
    vi.stubGlobal("fetch", fetcher);
    const { db, updates } = database({ teams: [
      { team_id: "a", state_json: JSON.stringify({ watchlist: [watch("Publisher.Extension")] }) },
      { team_id: "b", state_json: JSON.stringify({ watchlist: [watch("publisher.extension")] }) },
      { team_id: "c", state_json: JSON.stringify({ watchlist: [watch("publisher.extension", "openvsx")] }) },
    ] });
    await expect(reconcileCloudflareBadgeHealth(db, NOW)).resolves.toMatchObject({ releases_detected: 3 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(updates.map(({ state }) => state.watchlist[0].last_observed_version)).toEqual(["2.0.0", "2.0.0", "4.0.0"]);
  });

  it("batches and rotates deferred Marketplace identities instead of starving them", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const batches: string[][] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const ids = JSON.parse(String(init?.body)).filters.map((filter: { criteria: Array<{ value: string }> }) => filter.criteria[0].value);
      batches.push(ids);
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve(); inFlight--;
      return marketplaceResponse(input, init, "1.2.3");
    }));
    const watchlist = Array.from({ length: 82 }, (_, i) => watch(`publisher.extension-${String(i).padStart(3, "0")}`));
    const first = database({ watchlist });
    await reconcileCloudflareBadgeHealth(first.db, NOW);
    expect(batches.map(batch => batch.length)).toEqual([20, 20, 20, 20]);
    expect(maxInFlight).toBeLessThanOrEqual(3);
    const state = first.updates[0].state;
    expect(state.monitoring).toMatchObject({ status: "degraded", checked_count: 80, deferred_count: 2 });
    expect(state.watchlist.slice(80).every((item: Record<string, unknown>) => !item.last_registry_attempt_at)).toBe(true);
    const second = database({ rawState: JSON.stringify(state) });
    batches.length = 0;
    await reconcileCloudflareBadgeHealth(second.db, LATER);
    expect(batches[0].slice(0, 2)).toEqual(["publisher.extension-080", "publisher.extension-081"]);
    expect(second.updates[0].state.watchlist.slice(80).every((item: Record<string, unknown>) => item.last_registry_checked_at === LATER)).toBe(true);
  });

  it("defers excess release-event writes without advancing the watched version, then resumes them first", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => marketplaceResponse(input, init, "1.2.4")));
    const first = database({ watchlist: Array.from({ length: 10 }, (_, i) => watch(`publisher.extension-${i}`)) });
    await expect(reconcileCloudflareBadgeHealth(first.db, NOW)).resolves.toMatchObject({ releases_detected: 8 });
    const state = first.updates[0].state;
    expect(state.release_events).toHaveLength(8);
    expect(state.monitoring).toMatchObject({ status: "degraded", deferred_release_count: 2 });
    expect(state.watchlist.slice(8).every(item => item.last_observed_version === "1.2.3" && item.pending_observed_version === "1.2.4")).toBe(true);
    const second = database({ rawState: JSON.stringify(state) });
    await expect(reconcileCloudflareBadgeHealth(second.db, LATER)).resolves.toMatchObject({ releases_detected: 2 });
    expect(second.updates[0].state.release_events).toHaveLength(10);
    expect(second.updates[0].state.watchlist.every(item => item.last_observed_version === "1.2.4" && !item.pending_observed_version)).toBe(true);
  });

  it("bounds Open VSX request count and concurrency", async () => {
    const calls: string[] = [];
    let pending = 0;
    let peak = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      const [, , namespace, name] = path.split("/");
      calls.push(name);
      pending++; peak = Math.max(peak, pending);
      await Promise.resolve(); pending--;
      return { ok: true, json: async () => ({ namespace, name, version: "1.2.3" }) };
    }));
    const { db, updates } = database({ watchlist: Array.from({ length: 10 }, (_, i) => watch(`eclipse.extension-${i}`, "openvsx")) });
    await reconcileCloudflareBadgeHealth(db, NOW);
    expect(calls).toHaveLength(8);
    expect(peak).toBeLessThanOrEqual(3);
    expect(updates[0].state.monitoring).toMatchObject({ status: "degraded", checked_count: 8, deferred_count: 2 });
  });

  it("reports unbound legacy registry source as unknown instead of treating it as Marketplace", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const { db, updates } = database({ watchlist: [{ extension_id: "publisher.extension", baseline_version: "1.2.3" }] });
    await reconcileCloudflareBadgeHealth(db, NOW);
    expect(fetcher).not.toHaveBeenCalled();
    expect(updates[0].state.monitoring).toMatchObject({ status: "unknown", unknown_source_count: 1, checked_count: 0 });
  });

  it("establishes an initial observation without inventing a release change or baseline report", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => marketplaceResponse(input, init, "1.2.4")));
    const { db, updates } = database({ watchlist: [{ extension_id: "publisher.extension", registry: "vs-marketplace", monitoring_state: "baseline_pending" }] });
    await expect(reconcileCloudflareBadgeHealth(db, NOW)).resolves.toMatchObject({ releases_detected: 0 });
    expect(updates[0].state.watchlist[0]).toMatchObject({ last_observed_version: "1.2.4", last_registry_checked_at: NOW, monitoring_state: "baseline_pending" });
    expect(updates[0].state.watchlist[0].baseline_scan_id).toBeUndefined();
  });

  it.each(["{", "null", "[]"])("does not overwrite invalid workspace state %s", async (rawState) => {
    const { db, updates } = database({ rawState });
    await expect(reconcileCloudflareBadgeHealth(db)).rejects.toThrow("Workspace state is invalid");
    expect(updates).toEqual([]);
  });
});
