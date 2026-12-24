import { sealCloudflareTarget } from "./notificationTargetEnvelope";
const TEST_KEY = "fake-test-notification-key";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { cloudflareNotificationProvider, cloudflareNotificationRequest } from "./cloudflareNotificationDelivery";
import {
  MAX_NOTIFICATION_DELIVERY_ATTEMPTS,
  deliverCloudflareNotifications,
  notificationRetryAt,
} from "./cloudflareNotificationQueue";

function database(row: Record<string, unknown>) {
  const statements: Array<{ query: string; values: unknown[] }> = [];
  return {
    statements,
    prepare(query: string) {
      return {
        bind(...values: unknown[]) {
          statements.push({ query, values });
          return {
            all: async () => ({ results: query.startsWith("SELECT") ? [row] : [] }),
            run: async () => ({ results: [] }),
          };
        },
      };
    },
  };
}

describe("Cloudflare notification queue", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("leaves email and Jira attempts for the authenticated route while sending webhooks", async () => {
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => {
        exec(sql: string): void;
        close(): void;
        prepare(sql: string): {
          all(...values: string[]): Array<Record<string, unknown>>;
          run(...values: string[]): { changes: number };
        };
      };
    };
    const sqlite = new DatabaseSync(":memory:");
    onTestFinished(() => sqlite.close());
    sqlite.exec(`
      CREATE TABLE app_notification_deliveries (
        id TEXT PRIMARY KEY, kind TEXT, target TEXT, payload_json TEXT,
        status TEXT, attempts INTEGER, next_attempt_at TEXT, created_at TEXT,
        delivered_at TEXT, last_error TEXT
      );
    `);
    const now = "2026-12-13T09:00:00.000Z";
    const payload = JSON.stringify({ extension_id: "publisher.extension", target_version: "2.0.0" });
    const insert = sqlite.prepare("INSERT INTO app_notification_deliveries VALUES(?,?,?,?, 'pending',0,?,?,NULL,NULL)");
    insert.run("email", "email_resend", "test@example.com", payload, now, now);
    insert.run("jira", "jira_cloud", JSON.stringify({
      site: "https://acme.atlassian.net",
      email: "test@example.com",
      api_token: "test-token",
      project_key: "SEC",
    }), payload, now, now);
    insert.run("webhook", "generic_webhook", "https://example.com/hook", payload, now, now);
    insert.run("sealed-webhook", "generic_webhook", sealCloudflareTarget("https://example.com/sealed-hook", TEST_KEY), payload, now, now);
    insert.run("sealed-jira", "jira_cloud", sealCloudflareTarget(JSON.stringify({ site: "https://acme.atlassian.net", email: "test@example.com", api_token: "fake-jira-token", project_key: "SEC" }), TEST_KEY), payload, now, now);
    const db = {
      prepare(query: string) {
        const statement = sqlite.prepare(query);
        return {
          bind(...values: string[]) {
            return {
              all: async () => ({ results: statement.all(...values) }),
              run: async () => ({ meta: statement.run(...values) }),
            };
          },
        };
      },
    };
    const send = vi.fn(async (_destination: unknown, _request: RequestInit) => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", send);
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("NOTIFICATION_FROM_EMAIL", "alerts@example.com");

    await expect(deliverCloudflareNotifications(db as never, now, undefined, TEST_KEY)).resolves.toMatchObject({ attempted: 2, sent: 2 });
    expect(sqlite.prepare("SELECT id, status, attempts FROM app_notification_deliveries ORDER BY id").all()).toEqual([
      { id: "email", status: "pending", attempts: 0 },
      { id: "jira", status: "pending", attempts: 0 },
      { id: "sealed-jira", status: "pending", attempts: 0 },
      { id: "sealed-webhook", status: "sent", attempts: 1 },
      { id: "webhook", status: "sent", attempts: 1 },
    ]);

    const authenticatedDelivery = (kind: string, target: string, payload: unknown) =>
      cloudflareNotificationRequest(cloudflareNotificationProvider(kind, target, payload), target, payload);
    await expect(deliverCloudflareNotifications(db as never, now, authenticatedDelivery, TEST_KEY)).resolves.toMatchObject({ attempted: 3, sent: 3 });
    await expect(deliverCloudflareNotifications(db as never, now, authenticatedDelivery, TEST_KEY)).resolves.toMatchObject({ attempted: 0 });
    expect(send.mock.calls.filter(([destination]) => destination === "https://acme.atlassian.net/rest/api/3/issue")).toHaveLength(2);
    expect(send.mock.calls.some(([destination]) => destination === "https://example.com/sealed-hook")).toBe(true);
    const email = send.mock.calls.filter(([destination]) => destination === "https://api.resend.com/emails");
    expect(email).toHaveLength(1);
    expect(JSON.parse(String(email[0][1].body))).toMatchObject({
      to: ["test@example.com"],
      subject: "[GuardRails] Release change: publisher.extension@2.0.0",
    });
  });

  it("fails closed before reading or consuming attempts without a configured key", async () => {
    const db = database({ id: "legacy", target: "https://example.com/hook" });
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    await expect(deliverCloudflareNotifications(db as never)).rejects.toThrow("not configured");
    expect(db.statements).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("does not send invalid envelopes or persist provider error secrets", async () => {
    const send = vi.fn().mockRejectedValue(new Error("https://example.com/fake-secret"));
    vi.stubGlobal("fetch", send);
    const invalid = database({ id: "invalid", kind: "generic_webhook", target: "gr-target:v2.fake", payload_json: "{}", attempts: 0 });
    await expect(deliverCloudflareNotifications(invalid as never, undefined, undefined, TEST_KEY)).resolves.toMatchObject({ failed: 1 });
    expect(send).not.toHaveBeenCalled();
    const valid = database({ id: "valid", kind: "generic_webhook", target: sealCloudflareTarget("https://example.com/fake-secret", TEST_KEY), payload_json: "{}", attempts: 0 });
    await expect(deliverCloudflareNotifications(valid as never, undefined, undefined, TEST_KEY)).resolves.toMatchObject({ failed: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(valid.statements)).not.toContain("fake-secret");
  });

  it("defers an authentication failure without consuming attempts and still sends other due rows", async () => {
    const send = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", send);
    const rows = [
      { id: "wrong-key", kind: "generic_webhook", target: sealCloudflareTarget("https://example.com/hidden", "other-fake-key"), payload_json: "{}", attempts: 3 },
      { id: "healthy", kind: "generic_webhook", target: sealCloudflareTarget("https://example.com/hook", TEST_KEY), payload_json: "{}", attempts: 0 },
    ];
    const writes: Array<{ query: string; values: unknown[] }> = [];
    const db = { prepare: (query: string) => ({ bind: (...values: unknown[]) => ({
      all: async () => ({ results: rows }), run: async () => { writes.push({ query, values }); return {}; }
    }) }) } as never;
    await expect(deliverCloudflareNotifications(db, "2026-10-21T00:00:00.000Z", undefined, TEST_KEY)).resolves.toMatchObject({ sent: 1, failed: 0, deferred: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(writes[0].query).not.toContain("attempts");
    expect(writes[0].values).toEqual(["Notification target could not be authenticated.", "2026-10-21T00:30:00.000Z", "wrong-key"]);
    expect(writes[1].values).toContain("healthy");
  });

  it.each([
    ["generic_webhook", "https://127.0.0.1/private"],
    ["generic_webhook", "https://[::1]/private"],
    ["generic_webhook", "https://user:pass@example.com/hook"],
    ["slack_webhook", "https://hooks.slack.com/services/A/B/token?unexpected=1"],
    ["slack_webhook", "https://127.0.0.1/services/A/B/token"],
  ])("rejects unsafe %s targets before native delivery", async (kind, target) => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    for (const stored of [target, sealCloudflareTarget(target, TEST_KEY)]) {
      const db = database({ id: "unsafe", kind, target: stored, payload_json: "{}", attempts: 0 });
      await expect(deliverCloudflareNotifications(db as never, undefined, undefined, TEST_KEY)).resolves.toMatchObject({ sent: 0, failed: 1 });
      expect(JSON.stringify(db.statements)).not.toContain(target);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("propagates a D1 write failure rather than recording it as a provider failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 200 })));
    const statements: string[] = [];
    const quota = new Error("fixture D1 quota error");
    const row = { id: "valid", kind: "generic_webhook", target: "https://example.com/hook", payload_json: "{}", attempts: 0 };
    const db = { prepare: (query: string) => ({ bind: () => ({
      all: async () => ({ results: [row] }), run: async () => { statements.push(query); throw quota; },
    }) }) } as never;
    await expect(deliverCloudflareNotifications(db, undefined, undefined, TEST_KEY)).rejects.toThrow(quota);
    expect(statements).toEqual([expect.stringContaining("status='sent'")]);
  });

  it("uses bounded exponential backoff", () => {
    expect(notificationRetryAt(1, 0)).toBe("1970-01-01T00:02:00.000Z");
    expect(notificationRetryAt(99, 0)).toBe("1970-01-01T00:32:00.000Z");
  });

  it("moves a repeatedly failing delivery to the terminal dead-letter state", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("no", { status: 503 })));
    const db = database({
      id: "delivery-1",
      kind: "generic_webhook",
      target: "https://example.test/hook",
      payload_json: "{}",
      attempts: MAX_NOTIFICATION_DELIVERY_ATTEMPTS - 1,
    });
    const result = await deliverCloudflareNotifications(db as never, "2026-10-21T00:00:00.000Z", undefined, TEST_KEY);
    expect(result).toEqual({ attempted: 1, sent: 0, failed: 1, dead_lettered: 1, deferred: 0 });
    expect(db.statements.at(-1)?.values).toContain("dead_letter");
  });

  it("keeps transient failures retryable before the limit", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const db = database({
      id: "delivery-2",
      kind: "generic_webhook",
      target: "https://example.test/hook",
      payload_json: "{}",
      attempts: 0,
    });
    const result = await deliverCloudflareNotifications(db as never, "2026-10-21T00:00:00.000Z", undefined, TEST_KEY);
    expect(result.dead_lettered).toBe(0);
    expect(db.statements.at(-1)?.values).toContain("failed");
  });
});
