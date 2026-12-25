import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  limit: vi.fn(), lookup: vi.fn(), begin: vi.fn(), verify: vi.fn(),
}));
vi.mock("@/lib/publicExtensionRateLimit", () => ({ checkPublicExtensionRateLimit: mocks.limit }));
vi.mock("@/lib/gateLookup", () => ({
  lookupGateVerdict: mocks.lookup, beginGateLookupSession: mocks.begin, assertGateLookupSessionCurrent: mocks.verify,
}));
import { POST } from "./route";

function request(text: string) {
  return new Request("https://example.test/api/public/extension-list", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }),
  });
}

beforeEach(() => {
  mocks.limit.mockReset().mockResolvedValue("allowed");
  mocks.begin.mockReset().mockResolvedValue({});
  mocks.verify.mockReset().mockResolvedValue(undefined);
  mocks.lookup.mockReset().mockResolvedValue({
    verdict: "unreviewed", reason: "No completed analysis.", checked: {}, report: null,
  });
});

describe("public extension-list POST", () => {
  it("returns public summary and never caches it", async () => {
    const response = await POST(request("a.b@1.2.3"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ results: [{ line: 1, status: "unreviewed" }] });
    expect(mocks.begin).toHaveBeenCalledWith(false, true);
    expect(mocks.lookup).toHaveBeenCalledWith({ extension: "a.b", version: "1.2.3" }, false,
      { allowCompatibilityReads: false, session: await mocks.begin.mock.results[0].value });
    expect(mocks.verify).toHaveBeenCalledTimes(1);
  });
  it("fails closed on limiter failure or exhaustion", async () => {
    mocks.limit.mockResolvedValueOnce("unavailable").mockResolvedValueOnce("limited");
    expect((await POST(request("a.b@1"))).status).toBe(503);
    const limited = await POST(request("a.b@1"));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect(mocks.lookup).not.toHaveBeenCalled();
  });
  it("rejects oversized bodies and line counts before lookup", async () => {
    expect((await POST(request("x".repeat(17000)))).status).toBe(413);
    expect((await POST(request(Array(31).fill("a.b@1").join("\n")))).status).toBe(400);
    expect(mocks.lookup).not.toHaveBeenCalled();
  });
  it("distinguishes backend outages from unreviewed releases", async () => {
    mocks.begin.mockRejectedValueOnce(new Error("offline"));
    expect((await POST(request("a.b@1"))).status).toBe(503);
    mocks.lookup.mockRejectedValueOnce(new Error("sensitive backend error"));
    const response = await POST(request("a.b@1"));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("sensitive backend error");
  });
  it("returns partial results when one lookup fails", async () => {
    mocks.lookup.mockRejectedValueOnce(new Error("offline"));
    const response = await POST(request("a.b@1\nc.d@2"));
    expect(response.status).toBe(200);
    expect((await response.json()).results.map((x: { status: string }) => x.status)).toEqual(["unavailable", "unreviewed"]);
    expect(mocks.lookup).toHaveBeenCalledTimes(2);
    expect(mocks.lookup.mock.calls[0][2].session).toBe(mocks.lookup.mock.calls[1][2].session);
  });
  it("rejects results if the publication changes", async () => {
    mocks.verify.mockRejectedValueOnce(new Error("generation changed"));
    const response = await POST(request("a.b@1"));
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty("results");
  });
});
