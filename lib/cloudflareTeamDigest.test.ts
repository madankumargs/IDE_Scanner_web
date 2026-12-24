import { beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.hoisted(() => vi.fn());
vi.mock("@/lib/cloudflarePrivate", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/cloudflarePrivate")>()), saveWorkspaceState: save }));

import { revealCloudflareTarget, sealCloudflareTarget } from "./notificationTargetEnvelope";
const TEST_KEY = "fake-digest-test-key";
import { queueCloudflareTeamDigests } from "./cloudflareTeamDigest";

describe("Cloudflare team digest queue", () => {
  beforeEach(() => save.mockReset().mockResolvedValue(undefined));

  it("queues one opt-in digest per channel and records the period", async () => {
    const inserts: unknown[][] = [];
    const db = { prepare: vi.fn(() => ({ all: vi.fn().mockResolvedValue({ results: [{ team_id: "team-1", state_json: JSON.stringify({ watchlist: [{ extension_id: "publisher.extension" }], release_events: [{ extension_id: "publisher.extension", target_version: "1.2.4", created_at: "2026-09-14T00:00:00Z" }], alerts: [], decisions: [], channels: [{ id: "channel-1", kind: "generic_webhook", target: "https://example.com/hook" }], preferences: { weekly_digest: true, digest_weekday: 1, digest_hour_utc: 9 }, digest_deliveries: [] }) }] }), bind: vi.fn((...values: unknown[]) => ({ first: vi.fn().mockResolvedValue(null), run: vi.fn(() => { inserts.push(values); return Promise.resolve({ success: true }); }) })) })) } as never;
    const result = await queueCloudflareTeamDigests(db, "2026-09-14T10:00:00.000Z", TEST_KEY);
    expect(result).toEqual({ teams_checked: 1, queued: 1, deferred_invalid_targets: 0 });
    expect(inserts[0]).toContain("generic_webhook");
    expect(String(inserts[0]?.[3])).not.toContain("example.com");
    expect(revealCloudflareTarget(String(inserts[0]?.[3]), TEST_KEY)).toBe("https://example.com/hook");
    expect(String(inserts[0]?.[4])).toContain('"provider":"generic_webhook"');
    expect(save).toHaveBeenCalledWith("team-1", expect.objectContaining({ digest_deliveries: [expect.objectContaining({ status: "pending" })] }), expect.any(String));
  });

  it("accepts a stored sealed webhook and refuses to queue it without the key", async () => {
    const target = sealCloudflareTarget("https://example.com/fixture", TEST_KEY);
    const inserts: unknown[][] = [];
    const db = { prepare: () => ({ all: async () => ({ results: [{ team_id: "team-1", state_json: JSON.stringify({ preferences: { weekly_digest: true }, channels: [{ id: "sealed", kind: "generic_webhook", target }] }) }] }), bind: (...values: unknown[]) => ({ first: async () => null, run: async () => { inserts.push(values); return { success: true }; } }) }) } as never;
    await expect(queueCloudflareTeamDigests(db, "2026-09-14T10:00:00.000Z")).rejects.toThrow("not configured");
    expect(inserts).toHaveLength(0);
    expect(save).not.toHaveBeenCalled();
    await expect(queueCloudflareTeamDigests(db, "2026-09-14T10:00:00.000Z", TEST_KEY)).resolves.toMatchObject({ queued: 1 });
    expect(inserts[0]?.[3]).toBe(target);
  });

  it("isolates malformed targets and leaves their digest incomplete while other channels and teams proceed", async () => {
    const invalid = "gr-target:v2.fixture-secret";
    const teams = [
      { team_id: "affected", state_json: JSON.stringify({ preferences: { weekly_digest: true }, channels: [
        { id: "bad", kind: "generic_webhook", target: invalid },
        { id: "good", kind: "generic_webhook", target: "https://example.com/good" },
      ] }) },
      { team_id: "healthy", state_json: JSON.stringify({ preferences: { weekly_digest: true }, channels: [{ id: "channel-2", kind: "generic_webhook", target: "https://example.com/other" }] }) },
    ];
    const inserted: unknown[][] = [];
    const db = { prepare: () => ({
      all: async () => ({ results: teams }),
      bind: (...values: unknown[]) => ({
        first: async () => inserted.some(row => row[9] === values[1]) ? { id: "exists" } : null,
        run: async () => { inserted.push(values); return { success: true }; },
      }),
    }) } as never;
    await expect(queueCloudflareTeamDigests(db, "2026-09-14T10:00:00.000Z", TEST_KEY)).resolves.toEqual({ teams_checked: 2, queued: 2, deferred_invalid_targets: 1 });
    expect(inserted.map(row => row[1])).toEqual(["affected", "healthy"]);
    expect(JSON.stringify(inserted)).not.toContain("fixture-secret");
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("healthy", expect.any(Object), expect.any(String));
    await expect(queueCloudflareTeamDigests(db, "2026-09-14T10:00:00.000Z", TEST_KEY)).resolves.toMatchObject({ queued: 0, deferred_invalid_targets: 1 });
    expect(inserted).toHaveLength(2);
  });

  it("does not mask database quota or retryable infrastructure errors as target failures", async () => {
    const quota = new Error("D1 row-read limit fixture");
    const db = { prepare: () => ({ all: async () => ({ results: [{ team_id: "team-1", state_json: JSON.stringify({ preferences: { weekly_digest: true }, channels: [{ id: "valid", kind: "generic_webhook", target: "https://example.com/hook" }] }) }] }), bind: () => ({ first: async () => { throw quota; } }) }) } as never;
    await expect(queueCloudflareTeamDigests(db, "2026-09-14T10:00:00.000Z", TEST_KEY)).rejects.toThrow(quota);
    expect(save).not.toHaveBeenCalled();
  });

  it("retains monitoring and policy evidence when recording a digest", async () => {
    const original = JSON.stringify({ preferences: { weekly_digest: true, digest_weekday: 1, digest_hour_utc: 9 }, channels: [{ id: "email-1", kind: "email_resend", target: "reviewer@example.test" }], monitoring: { status: "healthy", last_checked_at: "2026-09-14T09:00:00Z" }, capability_policy: { version: 7 }, capability_graph: { id: "graph-1" } });
    const db = { prepare: () => ({ all: async () => ({ results: [{ team_id: "team-1", state_json: original }] }), bind: () => ({ first: async () => null, run: async () => ({ success: true }) }) }) } as never;
    await queueCloudflareTeamDigests(db, "2026-09-14T10:00:00.000Z", TEST_KEY);
    expect(save).toHaveBeenCalledWith("team-1", expect.objectContaining({ monitoring: { status: "healthy", last_checked_at: "2026-09-14T09:00:00Z" }, capability_policy: { version: 7 }, capability_graph: { id: "graph-1" } }), original);
  });
});
