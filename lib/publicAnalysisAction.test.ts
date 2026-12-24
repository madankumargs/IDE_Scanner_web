import { describe, expect, it } from "vitest";
import { publicAnalysisAction } from "@/lib/publicAnalysisAction";

describe("public analysis action", () => {
  const input = {
    extensionId: "mhutchie.git-graph",
    version: "1.30.0",
    fullAnalysisHref: "/extensions/mhutchie.git-graph/versions/1.30.0/scans/scan-1",
    scanned: true,
  };

  it("takes a signed-in user directly to the full report", () => {
    expect(publicAnalysisAction({ ...input, signedIn: true })).toEqual({
      href: input.fullAnalysisHref,
      label: "Open Full Analysis",
      requiresSignIn: false,
    });
  });

  it("opens the attested full report to a signed-out visitor", () => {
    expect(publicAnalysisAction({ ...input, signedIn: false })).toEqual({
      href: input.fullAnalysisHref,
      label: "Open Full Analysis",
      requiresSignIn: false,
    });
  });
});
