import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import OverviewSection from "./OverviewSection";

const render = (risk?: number, malware?: number) => renderToStaticMarkup(createElement(OverviewSection, {
  decision: "review",
  scan: { id: "example", extension_id: "example", version: "1", artifact_sha256: "a".repeat(64), analysis_status: "complete", decision: "review", coverage_percent: 100, risk_score: risk, malware_score: malware },
  actionableGroups: [{ rule: "startup", summary: "Unexpected startup", severity: "HIGH", count: 1, occurrences: 1, locations: ["index.ts:5"], actionability: "review", evidenceClasses: ["strong"] }],
  capabilities: {}, noteGroups: [], onOpenAlerts() {}, onOpenCapabilities() {},
}));

it("explains why findings may exist without recorded capabilities", () => {
  const page = render();
  expect(page).toContain("Findings above may still describe behavior");
  expect(page).toContain('href="#coverage"');
});

it("ties the collapsed finding to its evidence panel and labels its severity", () => {
  const page = render();
  expect(page).toContain('aria-expanded="false"');
  const panel = page.match(/aria-controls="([^"]+)"/)?.[1];
  expect(panel).toBeTruthy();
  expect(page).toContain('id="' + panel + '"');
  expect(page).toContain('data-severity="HIGH"');
  expect(page).toContain("index.ts:5");
});

it.each([
  [0, 59, "low", "low"],
  [60, 60, "mid", "mid"],
  [80, 89, "high", "mid"],
  [100, 90, "high", "high"],
  [undefined, 0, "missing", "low"],
] as const)("labels visual bands independently for %s / %s", (risk, malware, first, second) => {
  const page = render(risk, malware);
  expect(Array.from(page.matchAll(/data-score-band="([^"]+)"/g), match => match[1])).toEqual([first, second]);
  expect(page.match(/role="tooltip"/g)).toHaveLength(2);
});
