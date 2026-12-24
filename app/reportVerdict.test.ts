import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import PublicSecuritySummary from "./PublicSecuritySummary";
import AnalysisReport from "./ExtensionDossier";
import type { CatalogExtension } from "@/lib/productData";

const extension = { id: "org.app", display_name: "App", publisher: "org", registry: "vs-marketplace", icon_url: "", publisher_verified: false };
const scan = {
  id: "s1", extension_id: extension.id, version: "1", artifact_sha256: "a".repeat(64),
  analysis_status: "complete", decision: "allow", coverage_percent: 99,
  decision_reason: "Approved upstream", scanner_build: "build-test", ruleset_version: "rules-test",
  scanned_at: "2026-08-02T10:00:00Z", analysis_coverage: { analyzed_executable_files: ["private-path.js"] },
} as const;

it("keeps the public verdict and coverage together without leaking dossier fields", () => {
  const html = renderToStaticMarkup(createElement(PublicSecuritySummary, {
    extension: extension as CatalogExtension, version: "1", versions: [], scan, signedIn: false,
  }));
  expect(html).toMatch(/Incomplete.*99%.*<\/header>/);
  expect(html).not.toMatch(/Approved upstream|private-path|build-test|rules-test/);
});

it.each([
  [undefined, "Incomplete", "Unconfirmed"],
  [{ required_providers_complete: true }, "Allow", "Completed"],
] as const)("requires analyzer confirmation for a public allow at full coverage (%j)", (analysis_coverage, label, status) => {
  const html = renderToStaticMarkup(createElement(PublicSecuritySummary, {
    extension: extension as CatalogExtension, version: "1", versions: [], signedIn: false,
    scan: { ...scan, coverage_percent: 100, analysis_coverage },
  }));
  expect(html).toContain(`<strong>${label}</strong>`);
  expect(html).toContain(`Coverage · 100% · Required analyzers · ${status}`);
});

it("shows exact provenance and no reassurance in an empty dossier", () => {
  const html = renderToStaticMarkup(createElement(AnalysisReport, { data: {
    extension, id: extension.id, version: "1", versions: [], scan: { ...scan, coverage_percent: 100 },
    files: [], findings: [], dependencies: [],
  } }));
  for (const value of ["Decision tree", "Incomplete", "No file records", extension.id, extension.registry,
    scan.artifact_sha256, scan.scanned_at, scan.scanner_build, scan.ruleset_version]) expect(html).toContain(value);
  expect(html).not.toMatch(/Approved upstream|No actionable findings were recorded|Monitor this release/);
});

it("retains actionable warnings even if the stored decision says allow", () => {
  const html = renderToStaticMarkup(createElement(AnalysisReport, { data: {
    extension, id: extension.id, version: "1", versions: [], scan: { ...scan, coverage_percent: 100 },
    files: [{ path: "index.js" }], findings: [{ rule_id: "policy", actionability: "block", severity: "HIGH" }], dependencies: [],
  } }));
  expect(html).toContain("Block this release");
  expect(html).not.toContain("The scanner allows");
});

function dossier(scores: Record<string, unknown>, findings: Record<string,unknown>[] = []) {
  return renderToStaticMarkup(createElement(AnalysisReport, { signedIn: true, data: {
    extension, id: extension.id, version: "1", versions: [], scan: { ...scan, coverage_percent: 100,
      analysis_coverage: { required_providers_complete: true }, ...scores },
    files: [{ path: "index.js" }], findings, dependencies: [],
  } }));
}
it("keeps independent observed zero and maximum values", () => {
  const html = dossier({ risk_score: 0, malware_score: 100 });
  expect(html).toMatch(/Operational risk.*0\/100.*Malware evidence.*100\/100/);
  expect(html.match(/<meter/g)).toHaveLength(2);
});
it.each([undefined, null, -1, 101, NaN, ""])("omits missing or invalid scores %s", risk_score => {
  const html = dossier({ risk_score });
  expect(html).toMatch(/Operational risk.*Not reported.*Malware evidence.*Not reported/);
  expect(html).not.toContain("<meter");
});
it("ranks a blocking finding ahead of reviews, with only three previews", () => {
  const html = dossier({}, ["first","second","third","blocking"].map(rule_id => ({
    rule_id, summary: rule_id, actionability: rule_id === "blocking" ? "block" : "review", severity: "HIGH"
  })));
  expect(html.match(/data-finding=/g)).toHaveLength(3);
  expect(html).toMatch(/Why this outcome.*blocking.*first.*second/);
});
