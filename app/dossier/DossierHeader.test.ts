import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { reportVerdict } from "@/lib/reportVerdict";
import DossierHeader from "./DossierHeader";

function header(registry: string, coverage: Record<string, unknown> = {}) {
  const extension = { id: "demo.formatter", publisher: "demo", display_name: "Formatter", registry, publisher_verified: false, icon_url: "" };
  const scan = {
    id: "sample", extension_id: extension.id, version: "1", artifact_sha256: "a".repeat(64),
    decision: "review", analysis_status: "complete", coverage_percent: 100, analysis_coverage: coverage,
  } as const;
  const verdict = reportVerdict(scan, extension.id, scan.version, registry, 2);
  return renderToStaticMarkup(createElement(DossierHeader, {
    extension, id: extension.id, version: scan.version, scan, verdict, fileCount: 2,
  }));
}

it.each([
  ["vs-marketplace", "VS Marketplace"],
  ["openvsx", "Open VSX"],
  ["custom-platform", "custom-platform"],
  ["", "Registry not reported"],
])("renders the source label for %s", (registry, label) => {
  const html = header(registry);
  expect(html.split(">" + label + "<")).toHaveLength(2);
  expect(html).toContain(">demo<");
  if (label !== "VS Marketplace") expect(html).not.toContain("VS Marketplace");
});

it("shows actual executable file counts and only completed analyzers in the coverage tooltip", () => {
  const html = header("openvsx", {
    executable_candidates: ["a", "b", "c"], analyzed_executable_files: ["a", "c"],
    providers: { rule_engine: { status: "success" }, queued: { status: "pending" }, broken: { status: "complete", error_count: 1 } },
    completed_required_providers: ["syntax"],
  });
  expect(html).toContain('role="tooltip"');
  expect(html).toContain("Executable files analyzed: 2 · Skipped: 1");
  expect(html).toContain("Completed analyzers: syntax, rule engine");
  expect(html).not.toContain("queued");
  expect(html).not.toContain("broken");
});

it("does not infer skipped files or provider names from an aggregate percentage", () => {
  const html = header("openvsx", { required_providers_complete: true });
  expect(html).toContain("Files analyzed: 2 · Skipped: Not reported");
  expect(html).toContain("Completed analyzers: Not reported");
});
