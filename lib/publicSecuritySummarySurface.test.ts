import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const summary = readFileSync(
  new URL("../app/PublicSecuritySummary.tsx", import.meta.url),
  "utf8",
);
const callout = readFileSync(
  new URL("../app/PublicAnalysisCallout.tsx", import.meta.url),
  "utf8",
);

describe("public security summary auth boundary", () => {
  it("links directly to published exact reports without a session round trip", () => {
    expect(summary).toContain("<PublicAnalysisCallout");
    expect(callout).not.toContain('fetch("/api/auth/session"');
    expect(callout).not.toContain("Checking sign-in…");
    expect(callout).toContain("publicAnalysisAction");
    expect(callout).toContain('<a className={ui.primary} href={action.href}>');
  });

  it("uses the canonical Deep Scan control for an unscanned exact version", () => {
    expect(callout).toContain("<DeepScanButton");
    expect(callout).toContain("extensionId={extensionId}");
    expect(callout).toContain("version={version}");
  });
});
