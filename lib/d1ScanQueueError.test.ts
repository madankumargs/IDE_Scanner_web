import { describe, expect, it } from "vitest";
import { classifyD1ScanQueueError, scanQueueFailureResponse } from "./d1ScanQueueError";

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

  it("honors UTC reset only for explicitly temporary quota", () => {
    const now = new Date("2026-12-24T23:00:00Z");
    expect(scanQueueFailureResponse("daily_read_quota", now)).toMatchObject({ status: 429, headers: { "Retry-After": "3600" } });
    expect(scanQueueFailureResponse("daily_write_quota", now)).toMatchObject({ status: 429, headers: { "Retry-After": "3600" } });
    expect(scanQueueFailureResponse("storage_capacity", now).headers).not.toHaveProperty("Retry-After");
    expect(scanQueueFailureResponse("unclassified", now).status).toBe(503);
  });
});
