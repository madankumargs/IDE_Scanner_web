import { describe, expect, it } from "vitest";
import { classifyD1ScanQueueError, isD1ProviderError, scanQueueFailureResponse } from "./d1ScanQueueError";

describe("D1 scan queue error classification", () => {
  it("prioritizes explicit storage capacity, even with ambiguous quota code", () => {
    expect(classifyD1ScanQueueError({ code: 7500, message: "Exceeded maximum DB size" })).toBe("storage_capacity");
    expect(classifyD1ScanQueueError(new Error("Your account has exceeded D1's maximum account storage limit, please contact Cloudflare to raise your limit"))).toBe("storage_capacity");
    expect(classifyD1ScanQueueError(new Error("daily row read limit", { cause: new Error("SQLITE_FULL") }))).toBe("storage_capacity");
  });

  it("never infers a daily quota from code 7500 alone", () => {
    expect(classifyD1ScanQueueError({ code: 7500 })).toBe("unclassified");
    expect(classifyD1ScanQueueError("D1 row-read failed but no limit was reported")).toBe("unclassified");
  });

  it("recognizes bounded D1 provenance without treating code 7500 as a quota class",()=>{
    expect(isD1ProviderError({code:7500})).toBe(true);
    expect(classifyD1ScanQueueError({code:7500})).toBe("unclassified");
    expect(isD1ProviderError(new Error("wrapper",{cause:{cause:{code:"7500"}}}))).toBe(true);
    expect(isD1ProviderError("D1_ERROR")).toBe(true);
    expect(isD1ProviderError(new Error("SQLITE_FULL"))).toBe(true);
    expect(isD1ProviderError(new Error("Free tier daily row writes limit reached"))).toBe(true);
    expect(isD1ProviderError(new Error("Invalid advisory D1_ERROR cites SQLITE_FULL and exceeded maximum DB size"))).toBe(false);
  });

  it("does not inspect beyond its bounded cause chain or serialize cyclic data",()=>{
    const deep={cause:{cause:{cause:{cause:{code:7500}}}}};
    expect(isD1ProviderError(deep)).toBe(false);
    const cycle: {cause?:unknown}={};cycle.cause=cycle;
    expect(isD1ProviderError(cycle)).toBe(false);
    expect(isD1ProviderError("x".repeat(2048)+"D1_ERROR")).toBe(false);
  });

  it("honors UTC reset only for explicitly temporary quota", () => {
    const now = new Date("2026-12-24T23:00:00Z");
    expect(scanQueueFailureResponse("daily_read_quota", now)).toMatchObject({ status: 429, headers: { "Retry-After": "3600" } });
    expect(scanQueueFailureResponse("daily_write_quota", now)).toMatchObject({ status: 429, headers: { "Retry-After": "3600" } });
    expect(scanQueueFailureResponse("storage_capacity", now).headers).not.toHaveProperty("Retry-After");
    expect(scanQueueFailureResponse("unclassified", now).status).toBe(503);
  });
});
