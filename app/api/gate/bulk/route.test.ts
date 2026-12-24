import { beforeEach, describe, expect, it, vi } from "vitest";

const { authenticatedByApiKey, lookupGateVerdict, isValidGateCheck, beginGateLookupSession, assertGateLookupSessionCurrent } = vi.hoisted(() => ({
  authenticatedByApiKey: vi.fn(),
  lookupGateVerdict: vi.fn(),
  isValidGateCheck: vi.fn(() => true),
  beginGateLookupSession:vi.fn(),assertGateLookupSessionCurrent:vi.fn(),
}));

vi.mock("@/lib/apiKeyAuth", () => ({ authenticatedByApiKey }));
vi.mock("@/lib/gateLookup", () => ({ lookupGateVerdict, isValidGateCheck, beginGateLookupSession, assertGateLookupSessionCurrent, GateLookupUnavailableError: class extends Error {} }));
import { GateLookupUnavailableError } from "@/lib/gateLookup";

import { POST } from "./route";

function request(checks: Array<{ extension: string; version: string }>) {
  return new Request("https://abscissa.dev/api/gate/bulk", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ checks }),
  });
}

describe("bulk gate reliability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authenticatedByApiKey.mockResolvedValue({ teamId: "team-1" });
    beginGateLookupSession.mockResolvedValue({generation:"generation-1"});assertGateLookupSessionCurrent.mockResolvedValue(undefined);
  });

  it("limits lookup fan-out while preserving input order", async () => {
    let active = 0;
    let peak = 0;
    lookupGateVerdict.mockImplementation(async (check) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active -= 1;
      return { extension: check.extension, version: check.version, verdict: "pass" };
    });
    const checks = Array.from({ length: 17 }, (_, index) => ({ extension: `publisher.extension${index}`, version: "1.0.0" }));
    const response = await POST(request(checks));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(peak).toBeLessThanOrEqual(4);
    expect(lookupGateVerdict.mock.calls.every(([, , options])=>options?.allowCompatibilityReads===false)).toBe(true);
    expect(body.results.map((item: { extension: string }) => item.extension)).toEqual(checks.map((item) => item.extension));
  });

  it("deduplicates 200 exact checks, pins one session, and keeps input order and casing",async()=>{
    const checks=Array.from({length:200},(_,i)=>({extension:i%2===0?"Publisher.One":"publisher.one",version:"1.0.0"}));
    lookupGateVerdict.mockImplementation(async check=>({...check,verdict:"pass"}));
    const response=await POST(request(checks)),body=await response.json();
    expect(response.status).toBe(200);expect(lookupGateVerdict).toHaveBeenCalledTimes(1);
    expect(beginGateLookupSession).toHaveBeenCalledTimes(1);expect(beginGateLookupSession).toHaveBeenCalledWith(false,true);
    expect(lookupGateVerdict.mock.calls[0][2].session).toEqual({generation:"generation-1"});
    expect(assertGateLookupSessionCurrent).toHaveBeenCalledTimes(1);expect(assertGateLookupSessionCurrent).toHaveBeenCalledWith({generation:"generation-1"});
    expect(body.results.map((row:{extension:string})=>row.extension)).toEqual(checks.map(row=>row.extension));
    expect(body.summary.pass).toBe(200);
  });
  it("drops every positive if the final pointer recheck fails after all notices",async()=>{
    lookupGateVerdict.mockResolvedValue({verdict:"pass"});
    assertGateLookupSessionCurrent.mockRejectedValue(new GateLookupUnavailableError());
    const response=await POST(request([{extension:"publisher.one",version:"1"},{extension:"publisher.two",version:"2"}]));
    expect(response.status).toBe(503);expect(lookupGateVerdict).toHaveBeenCalledTimes(2);
    expect(assertGateLookupSessionCurrent.mock.invocationCallOrder[0]).toBeGreaterThan(Math.max(...lookupGateVerdict.mock.invocationCallOrder));
    const body=await response.json();expect(body).not.toHaveProperty("results");
  });
  it("returns no policy result on unavailable canonical attestation", async () => {
    lookupGateVerdict.mockRejectedValue(new GateLookupUnavailableError());
    const response=await POST(request([{extension:"publisher.extension",version:"1.0.0"}]));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({error:expect.stringContaining("No policy result")});
  });

  it("returns an explicit retryable error when a lookup backend fails", async () => {
    lookupGateVerdict.mockRejectedValue(new Error("database unavailable"));
    const response = await POST(request([{ extension: "publisher.extension", version: "1.0.0" }]));
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringContaining("No policy result") });
    expect(response.status).toBe(502);
    expect(response.headers.get("retry-after")).toBe("30");
  });
});
