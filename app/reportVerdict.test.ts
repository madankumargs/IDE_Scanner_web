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
