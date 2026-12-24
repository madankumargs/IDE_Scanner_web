import { revealCloudflareTarget } from "@/lib/notificationTargetEnvelope";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticated: vi.fn(),
  role: vi.fn(),
  encrypt: vi.fn(),
  configured: vi.fn(),
  emailConfigured: vi.fn(),
  single: vi.fn(),
  from: vi.fn(),
  entitlement: vi.fn(),
  state: vi.fn(),
  saveState: vi.fn(),
}));
vi.mock("@/lib/cloudflareWorkspace", () => ({ getWorkspaceState: mocks.state, saveState: mocks.saveState }));
vi.mock("@/lib/auth", () => ({ authenticated: mocks.authenticated }));
vi.mock("@/lib/teams", () => ({ requireTeamRole: mocks.role }));
vi.mock("@/lib/notificationCrypto", () => ({
  encryptTarget: mocks.encrypt,
  outboundNotificationsConfigured: mocks.configured,
}));
vi.mock("@/lib/emailNotification", () => ({
  emailDeliveryConfigured: mocks.emailConfigured,
  isNotificationEmail: (value: string) => value === "security@example.com",
}));
vi.mock("@/lib/supabase", () => ({ serviceDb: () => ({ from: mocks.from }) }));
vi.mock("@/lib/entitlements", () => ({ requireEntitlement: mocks.entitlement, EntitlementError: class EntitlementError extends Error {} }));
import { GET, POST } from "./route";

describe("team notification channel configuration", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("MONITORING_ENCRYPTION_KEY", "fake-cloudflare-route-key");
    mocks.state.mockResolvedValue({ channels: [], deliveries: [], digest_deliveries: [] });
    mocks.saveState.mockResolvedValue(undefined);
    mocks.authenticated.mockResolvedValue({ user: { id: "owner" } });
    mocks.role.mockResolvedValue("owner");
    mocks.entitlement.mockResolvedValue({ allowed: true });
    mocks.configured.mockReturnValue(true);
    mocks.emailConfigured.mockReturnValue(true);
    mocks.encrypt.mockReturnValue("encrypted");
    mocks.single.mockResolvedValue({
      data: {
        id: "11111111-1111-4111-8111-111111111111",
        kind: "generic_webhook",
      },
      error: null,
    });
    mocks.from.mockReturnValue({
      insert: () => ({ select: () => ({ single: mocks.single }) }),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("ok", { status: 200 })),
    );
  });

  it("rejects local generic targets before opening a server-side connection", async () => {
    const response = await POST(
      new Request("http://localhost", {
        method: "POST",
        body: JSON.stringify({
          kind: "generic_webhook",
          webhook_url: "https://127.0.0.1/hook",
          label: "Internal",
          minimum_severity: "MEDIUM",
        }),
      }),
      { params: Promise.resolve({ id: "team-1" }) },
    );
    expect(response.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("validates and encrypts an HTTPS generic webhook before storing it", async () => {
    const response = await POST(
      new Request("http://localhost", {
        method: "POST",
        body: JSON.stringify({
          kind: "generic_webhook",
          webhook_url: "https://hooks.example.com/guardrails",
          label: "Security relay",
          minimum_severity: "HIGH",
        }),
      }),
      { params: Promise.resolve({ id: "team-1" }) },
    );
    expect(response.status).toBe(201);
    expect(mocks.encrypt).toHaveBeenCalledWith(
      "https://hooks.example.com/guardrails",
    );
    expect(fetch).toHaveBeenCalledWith(
      "https://hooks.example.com/guardrails",
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("loads channel health and recent delivery outcomes without returning targets", async () => {
    mocks.from.mockImplementation((table: string) =>
      table === "team_notification_channels"
        ? {
            select: () => ({
              eq: () => ({
                order: vi
                  .fn()
                  .mockResolvedValue({
                    data: [
                      { id: "channel-1", label: "Slack", last_error: null },
                    ],
                    error: null,
                  }),
              }),
            }),
          }
        : {
            select: () => ({
              eq: () => ({
                order: () => ({
                  limit: vi
                    .fn()
                    .mockResolvedValue({
                      data: [
                        {
                          id: "delivery-1",
                          channel_id: "channel-1",
                          status: "sent",
                        },
                      ],
                      error: null,
                    }),
                }),
              }),
            }),
          },
    );
    const response = await GET(new Request("http://localhost"), {
      params: Promise.resolve({ id: "team-1" }),
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      configured: true,
      channels: [{ id: "channel-1" }],
      deliveries: [{ status: "sent" }],
    });
    expect(JSON.stringify(body)).not.toContain("target_encrypted");
  });

  it("encrypts a new Cloudflare Jira target and returns only channel metadata", async () => {
    mocks.authenticated.mockResolvedValue({ user: { id: "owner" }, provider: "cloudflare" });
    const response = await POST(new Request("http://localhost", { method: "POST", body: JSON.stringify({
      kind: "jira_cloud", jira_site: "https://acme.atlassian.net", jira_email: "test@example.com",
      jira_api_token: "fixture-only-fake-token", jira_project_key: "SEC", label: "Jira"
    }) }), { params: Promise.resolve({ id: "team-1" }) });
    expect(response.status).toBe(201);
    const stored = mocks.saveState.mock.calls[0][1].channels[0];
    expect(stored.target).toMatch(/^gr-target:v1\./);
    expect(JSON.stringify(stored)).not.toContain("fixture-only-fake-token");
    expect(JSON.parse(revealCloudflareTarget(stored.target, "fake-cloudflare-route-key"))).toMatchObject({ api_token: "fixture-only-fake-token" });
    const output = await response.json();
    expect(output).toMatchObject({ kind: "jira_cloud", label: "Jira" });
    expect(output).not.toHaveProperty("target");
    expect(JSON.stringify(output)).not.toContain("fixture-only-fake-token");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("allowlists Cloudflare health metadata and redacts stored legacy error contents", async () => {
    mocks.authenticated.mockResolvedValue({ user: { id: "owner" }, provider: "cloudflare" });
    const privateValue = "fixture-private-value";
    mocks.state.mockResolvedValue({
      channels: [{ id: "channel-1", kind: "jira_cloud", target: privateValue, target_encrypted: "gr-target:v1.fixture", last_error: privateValue }],
      deliveries: [{ id: "delivery-1", status: "failed", target: privateValue, last_error: privateValue }],
      digest_deliveries: [{ id: "digest-1", status: "failed", channel_count: 1, target: privateValue, last_error: privateValue }],
    });
    const response = await GET(new Request("http://localhost"), { params: Promise.resolve({ id: "team-1" }) });
    expect(response.status).toBe(200);
    const output = await response.json();
    expect(output.channels[0]).toMatchObject({ id: "channel-1", last_error: expect.stringContaining("failed") });
    expect(output.deliveries[0]).toMatchObject({ id: "delivery-1", status: "failed" });
    expect(output.digest_deliveries[0]).toMatchObject({ id: "digest-1", channel_count: 1 });
    expect(JSON.stringify(output)).not.toContain(privateValue);
    expect(JSON.stringify(output)).not.toContain("gr-target:v1.");
    expect(output.channels[0]).not.toHaveProperty("target");
    expect(output.deliveries[0]).not.toHaveProperty("target");
  });

  it("connects email using its own target field without requiring a webhook URL", async () => {
    const response = await POST(
      new Request("http://localhost", {
        method: "POST",
        body: JSON.stringify({
          kind: "email_resend",
          email: "security@example.com",
          label: "Security email",
          minimum_severity: "HIGH",
        }),
      }),
      { params: Promise.resolve({ id: "team-1" }) },
    );
    expect(response.status).toBe(201);
    expect(mocks.encrypt).toHaveBeenCalledWith("security@example.com");
    expect(fetch).not.toHaveBeenCalled();
  });
});
