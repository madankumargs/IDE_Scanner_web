import { sealCloudflareTarget } from "@/lib/notificationTargetEnvelope";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CHANNEL_ID = "11111111-1111-4111-8111-111111111111";
const mocks = vi.hoisted(() => ({
  authenticated: vi.fn(),
  role: vi.fn(),
  deliver: vi.fn(),
  from: vi.fn(),
  maybeSingle: vi.fn(),
  update: vi.fn(),
  state: vi.fn(),
  saveState: vi.fn(),
  deliverTarget: vi.fn(),
}));
vi.mock("@/lib/cloudflareWorkspace", () => ({ getWorkspaceState: mocks.state, saveState: mocks.saveState }));
vi.mock("@/lib/cloudflareDeepScan", () => ({ cloudflarePrivateAvailable: () => true }));
vi.mock("@/lib/auth", () => ({ authenticated: mocks.authenticated }));
vi.mock("@/lib/teams", () => ({ requireTeamRole: mocks.role }));
vi.mock("@/lib/teamNotificationDelivery", () => ({
  deliverTeamChannelTest: mocks.deliver,
  deliverTeamChannelTestTarget: mocks.deliverTarget,
}));
vi.mock("@/lib/supabase", () => ({ serviceDb: () => ({ from: mocks.from }) }));
import { POST } from "./route";

const context = {
  params: Promise.resolve({ id: "team-1", channelId: CHANNEL_ID }),
};

describe("team channel test delivery", () => {
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(() => {
    vi.stubEnv("MONITORING_ENCRYPTION_KEY", "fake-cloudflare-test-key");
    mocks.state.mockResolvedValue({ channels: [] });
    mocks.saveState.mockResolvedValue(undefined);
    mocks.deliverTarget.mockResolvedValue({ provider: "Slack", delivered_at: "2026-08-06T15:00:00.000Z" });
    vi.clearAllMocks();
    mocks.authenticated.mockResolvedValue({ user: { id: "owner" } });
    mocks.role.mockResolvedValue("owner");
    mocks.maybeSingle.mockResolvedValue({
      data: {
        id: CHANNEL_ID,
        kind: "slack_webhook",
        target_encrypted: "encrypted",
        enabled: true,
      },
      error: null,
    });
    mocks.deliver.mockResolvedValue({
      provider: "Slack",
      delivered_at: "2026-08-06T15:00:00.000Z",
    });
    const selectChain = { eq: vi.fn(() => selectTeamChain) };
    const selectTeamChain = {
      eq: vi.fn(() => ({ maybeSingle: mocks.maybeSingle })),
    };
    const updateTeamChain = { eq: vi.fn().mockResolvedValue({ error: null }) };
    const updateChain = { eq: vi.fn(() => updateTeamChain) };
    mocks.from.mockReturnValue({
      select: vi.fn(() => selectChain),
      update: vi.fn(() => updateChain),
    });
  });

  it("requires an owner or administrator and sends the stored channel a real test", async () => {
    const response = await POST(
      new Request("http://localhost", { method: "POST" }),
      context,
    );
    expect(response.status).toBe(200);
    expect(mocks.role).toHaveBeenCalledWith("team-1", "owner", [
      "owner",
      "admin",
    ]);
    expect(mocks.deliver).toHaveBeenCalledWith(
      expect.objectContaining({ id: CHANNEL_ID, kind: "slack_webhook" }),
    );
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      provider: "Slack",
    });
  });

  it("records provider failures without exposing the encrypted target", async () => {
    mocks.deliver.mockRejectedValue(new Error("Slack returned HTTP 403."));
    const response = await POST(
      new Request("http://localhost", { method: "POST" }),
      context,
    );
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body).toEqual({ error: "Slack returned HTTP 403." });
    expect(JSON.stringify(body)).not.toContain("encrypted");
  });

  it.each([false, true])("sends a configured legacy or encrypted target only at the authorized boundary (sealed=%s)", async (encrypted) => {
    mocks.authenticated.mockResolvedValue({ user: { id: "owner" }, provider: "cloudflare" });
    const target = "https://hooks.slack.com/services/T000/B000/fixture";
    mocks.state.mockResolvedValue({ channels: [{ id: CHANNEL_ID, kind: "slack_webhook", target: encrypted ? sealCloudflareTarget(target, "fake-cloudflare-test-key") : target }] });
    const response = await POST(new Request("http://localhost", { method: "POST" }), context);
    expect(response.status).toBe(200);
    expect(mocks.deliverTarget).toHaveBeenCalledWith({ kind: "slack_webhook", target });
    expect(await response.json()).not.toHaveProperty("target");
  });

  it.each(["missing-key", "invalid-envelope", "provider-error"])("fails closed or redacts sensitive failures: %s", async (mode) => {
    mocks.authenticated.mockResolvedValue({ user: { id: "owner" }, provider: "cloudflare" });
    const target = "https://hooks.slack.com/services/T000/B000/fake-secret";
    mocks.state.mockResolvedValue({ channels: [{ id: CHANNEL_ID, kind: "slack_webhook", target: mode === "invalid-envelope" ? "gr-target:v2.fake" : target }] });
    if (mode === "missing-key") vi.stubEnv("MONITORING_ENCRYPTION_KEY", "");
    mocks.deliverTarget.mockRejectedValue(new Error(target));
    const response = await POST(new Request("http://localhost", { method: "POST" }), context);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "The notification test failed or target is unavailable." });
    expect(mocks.saveState.mock.calls[0][1].channels[0].last_error).not.toContain("fake-secret");
    expect(mocks.deliverTarget).toHaveBeenCalledTimes(mode === "provider-error" ? 1 : 0);
  });

  it("does not test a disabled channel", async () => {
    mocks.maybeSingle.mockResolvedValue({
      data: { id: CHANNEL_ID, enabled: false },
      error: null,
    });
    const response = await POST(
      new Request("http://localhost", { method: "POST" }),
      context,
    );
    expect(response.status).toBe(409);
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
});
