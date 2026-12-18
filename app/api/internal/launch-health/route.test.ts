import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/publicationHealth", () => ({ getPublicationHealth: vi.fn().mockResolvedValue({ healthy: true, reasons: [], active_release: null, current_report_count: 1, newest_scan_at: new Date().toISOString(), runner_status: "available", runner_last_seen_at: new Date().toISOString(), scan_failure_rate: 0, notification_failure_rate: 0 }) }));
import { getPublicationHealth } from "@/lib/publicationHealth";
import { GET } from "./route";

const previous = process.env.LAUNCH_HEALTH_SECRET;
afterEach(() => { if (previous === undefined) delete process.env.LAUNCH_HEALTH_SECRET; else process.env.LAUNCH_HEALTH_SECRET = previous; });

describe("launch health authorization", () => {
  it("accepts the bearer credential and the protected automation header", async () => {
    process.env.LAUNCH_HEALTH_SECRET = "health-secret";
    await expect(GET(new Request("http://localhost", { headers: { Authorization: "Bearer health-secret" } })).then((response) => response.status)).resolves.toBe(200);
    await expect(GET(new Request("http://localhost", { headers: { "x-guardrails-health-token": "health-secret" } })).then((response) => response.status)).resolves.toBe(200);
  });
  it("rejects a missing or mismatched credential", async () => {
    process.env.LAUNCH_HEALTH_SECRET = "health-secret";
    await expect(GET(new Request("http://localhost")).then((response) => response.status)).resolves.toBe(401);
    await expect(GET(new Request("http://localhost", { headers: { "x-guardrails-health-token": "wrong-secret" } })).then((response) => response.status)).resolves.toBe(401);
  });
});

it("reports a quota failure until the next UTC midnight without leaking SQL", async () => {
  process.env.LAUNCH_HEALTH_SECRET = "health-secret";
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-31T22:34:56Z"));
    vi.mocked(getPublicationHealth).mockRejectedValueOnce(new Error("query details", {
      cause: new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit.")
    }));
    const response = await GET(new Request("http://localhost", { headers: { Authorization: "Bearer health-secret" } }));
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("Fri, 01 Jan 2027 00:00:00 GMT");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toMatchObject({ healthy:false, code:"d1_read_limit", retry_at:"2027-01-01T00:00:00.000Z" });
    expect(JSON.stringify(body)).not.toContain("query details");
  } finally { vi.useRealTimers(); }
});

it("keeps unrelated failures unavailable without a false reset time", async () => {
  process.env.LAUNCH_HEALTH_SECRET = "health-secret";
  vi.mocked(getPublicationHealth).mockRejectedValueOnce(new Error("unexpected database error"));
  const response = await GET(new Request("http://localhost", { headers: { Authorization: "Bearer health-secret" } }));
  expect(response.status).toBe(503);
  expect(response.headers.has("retry-after")).toBe(false);
  expect(await response.json()).toEqual({error:"Launch health unavailable."});
});
