import { describe, expect, it } from "vitest";
import { presentPublicResults } from "./publicExtensionPresentation";
import type { PublicListResult } from "./publicExtensionResults";

describe("public extension result presentation", () => {
  it("puts failures and input problems first, then unreviewed and pass, preserving line order", () => {
    const results: PublicListResult[] = [
      { line: 1, status: "pass", reason: "" },
      { line: 2, status: "unreviewed", reason: "" },
      { line: 3, status: "unavailable", reason: "" },
      { line: 4, status: "fail", reason: "" },
      { line: 5, status: "invalid", reason: "" },
      { line: 6, status: "pass", reason: "" },
    ];
    const { ordered, counts } = presentPublicResults(results);
    expect(ordered.map(result => result.line)).toEqual([3, 4, 5, 2, 1, 6]);
    expect(counts).toEqual({ pass: 2, fail: 1, unreviewed: 1, invalid: 1, unavailable: 1 });
    expect(results.map(result => result.line)).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it("includes zero counts for an empty list", () => {
    expect(presentPublicResults([])).toEqual({
      ordered: [], counts: { pass: 0, fail: 0, unreviewed: 0, invalid: 0, unavailable: 0 },
    });
  });
});
