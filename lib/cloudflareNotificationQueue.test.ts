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

    await expect(deliverCloudflareNotifications(db as never, now)).resolves.toMatchObject({ attempted: 1, sent: 1 });
    expect(sqlite.prepare("SELECT id, status, attempts FROM app_notification_deliveries ORDER BY id").all()).toEqual([
      { id: "email", status: "pending", attempts: 0 },
      { id: "jira", status: "pending", attempts: 0 },
      { id: "webhook", status: "sent", attempts: 1 },
    ]);

    const authenticatedDelivery = (kind: string, target: string, payload: unknown) =>
      cloudflareNotificationRequest(cloudflareNotificationProvider(kind, target, payload), target, payload);
    await expect(deliverCloudflareNotifications(db as never, now, authenticatedDelivery)).resolves.toMatchObject({ attempted: 2, sent: 2 });
    await expect(deliverCloudflareNotifications(db as never, now, authenticatedDelivery)).resolves.toMatchObject({ attempted: 0 });
    const email = send.mock.calls.filter(([destination]) => destination === "https://api.resend.com/emails");
    expect(email).toHaveLength(1);
    expect(JSON.parse(String(email[0][1].body))).toMatchObject({
      to: ["test@example.com"],
      subject: "[GuardRails] Release change: publisher.extension@2.0.0",
    });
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
    const result = await deliverCloudflareNotifications(db as never, "2026-10-21T00:00:00.000Z");
    expect(result).toEqual({ attempted: 1, sent: 0, failed: 1, dead_lettered: 1 });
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
    const result = await deliverCloudflareNotifications(db as never, "2026-10-21T00:00:00.000Z");
    expect(result.dead_lettered).toBe(0);
    expect(db.statements.at(-1)?.values).toContain("failed");
  });
});
