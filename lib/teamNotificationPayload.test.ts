import { describe, expect, it } from "vitest";
import { genericWebhookMessage, isSafeWebhookUrl, isSlackWebhookUrl } from "@/lib/teamNotificationPayload";

describe("team webhook payload", () => {
  it("uses a versioned artifact URL without exposing team metadata", () => {
    expect(genericWebhookMessage({ id: "alert", kind: "review_required", extension_id: "GitHub.copilot", version: "1.388.0", title: "Review", summary: "Evidence changed" })).toMatchObject({ event: "guardrails.monitoring_alert", artifact: { extension_id: "GitHub.copilot", version: "1.388.0", report_url: expect.stringContaining("/extensions/GitHub.copilot/versions/1.388.0") } });
  });
  it("rejects local and credential-bearing webhook targets", () => {
    expect(isSafeWebhookUrl("https://hooks.example.com/guardrails")).toBe(true);
    expect(isSafeWebhookUrl("http://hooks.example.com/guardrails")).toBe(false);
    expect(isSafeWebhookUrl("https://127.0.0.1/hook")).toBe(false);
    expect(isSafeWebhookUrl("https://user:pass@hooks.example.com/hook")).toBe(false);
    expect(isSafeWebhookUrl("https://[::1]/hook")).toBe(false);
    expect(isSafeWebhookUrl("https://[::ffff:127.0.0.1]/hook")).toBe(false);
    expect(isSafeWebhookUrl("https://localhost./hook")).toBe(false);
    expect(isSafeWebhookUrl("https://private.internal/hook")).toBe(false);
  });
  it("accepts only an exact Slack webhook URL without URL credentials, port, query or fragment", () => {
    expect(isSlackWebhookUrl("https://hooks.slack.com/services/A/B/token")).toBe(true);
    for (const value of ["https://user:pass@hooks.slack.com/services/A/B/token", "https://hooks.slack.com:443/services/A/B/token", "https://hooks.slack.com/services/A/B/token?x=1", "https://hooks.slack.com/services/A/B/token#x", "https://127.0.0.1/services/A/B/token"]) expect(isSlackWebhookUrl(value)).toBe(false);
  });
});
