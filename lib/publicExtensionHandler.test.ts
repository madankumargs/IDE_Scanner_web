import { describe, expect, it, vi } from "vitest";
import { handlePublicExtensionList } from "./publicExtensionHandler";
import type { GateResult } from "./gateLookup";

function request(text: string) {
  return new Request("https://example.test/api/public/extension-list", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }),
  });
}
function deps() {
  return {
    limit: vi.fn(async () => "allowed" as const),
    reserve: vi.fn(async () => "reserved" as const),
    begin: vi.fn(async () => ({ generation: "test" })),
    verify: vi.fn(async () => {}),
    now: () => new Date("2026-01-01T23:59:59Z"),
    lookup: vi.fn(async (check: { extension: string; version: string }): Promise<GateResult> => ({
      ...check, verdict: "unreviewed", reason: "No exact analysis.", checked: {}, report: null,
      decision: null, severity: null, public_outcome: null, coverage_percent: 0, scan_id: null,
      relationship_review: { declared: 0, scanned: 0, required: false },
    })),
  };
}

describe("internal public extension handler", () => {
  it("reserves unique units for the UTC day before any read", async () => {
    const d = deps();
    const response = await handlePublicExtensionList(request("a.b@1\nA.B@1\nc.d@2"), d);
    expect(response.status).toBe(200);
    expect(d.reserve).toHaveBeenCalledExactlyOnceWith({ day: "2026-01-01", units: 2 });
    expect(d.lookup).toHaveBeenCalledTimes(2);
    expect(d.reserve.mock.invocationCallOrder[0]).toBeLessThan(d.begin.mock.invocationCallOrder[0]);
    expect(d.verify).toHaveBeenCalledExactlyOnceWith(await d.begin.mock.results[0].value);
  });
  it("fails closed when the account-wide reservation is exhausted or unavailable", async () => {
    for (const [reservation, status] of [["exhausted", 429], ["unavailable", 503]] as const) {
      const d = deps();
      const response = await handlePublicExtensionList(request("a.b@1"), {
        ...d, reserve: async () => reservation,
      });
      expect(response.status).toBe(status);
      expect(d.begin).not.toHaveBeenCalled();
      expect(d.lookup).not.toHaveBeenCalled();
    }
    const d = deps();
    expect((await handlePublicExtensionList(request("a.b@1"), {
      ...d, reserve: async () => { throw new Error("offline"); },
    })).status).toBe(503);
    expect(d.begin).not.toHaveBeenCalled();
  });
  it("rejects oversized requests and fails closed on edge failure", async () => {
    const d = deps();
    expect((await handlePublicExtensionList(request(Array(31).fill("a.b@1").join("\n")), d)).status).toBe(400);
    expect((await handlePublicExtensionList(request("a".repeat(17000)), d)).status).toBe(413);
    expect((await handlePublicExtensionList(request("a.b@1"), {
      ...d, limit: async () => "unavailable",
    })).status).toBe(503);
    expect(d.reserve).not.toHaveBeenCalled();
    expect(d.lookup).not.toHaveBeenCalled();
  });
  it("discards results if the publication changes", async () => {
    const d = deps();
    const response = await handlePublicExtensionList(request("a.b@1"), {
      ...d, verify: async () => { throw new Error("changed"); },
    });
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty("results");
  });
  it("retains partial results while distinguishing backend errors from unreviewed", async () => {
    const d = deps();
    d.lookup.mockRejectedValueOnce(new Error("private backend detail"));
    const response = await handlePublicExtensionList(request("a.b@1\nc.d@2"), d);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.results.map((result: { status: string }) => result.status)).toEqual(["unavailable", "unreviewed"]);
    expect(JSON.stringify(body)).not.toContain("private backend detail");
  });
  it("returns unavailable for a complete backend outage", async () => {
    const d = deps();
    d.lookup.mockRejectedValueOnce(new Error("offline"));
    const response = await handlePublicExtensionList(request("a.b@1"), d);
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
