import { isConcreteVersion } from "./marketplaceVersion";
import { buildPermissionPassport } from "./permissionPassport";

export type ComparisonSelection = { id: string; version: string; scanId: string; sha256: string; registry: string };
type Summary = {
  extension: { id: string; registry: string; display_name?: string; publisher?: string; publisher_verified?: boolean; latest_version?: string };
  version: { version: string };
  scan: Record<string, unknown> | null;
};
const validId = /^[a-z0-9_-]{1,128}\.[a-z0-9_.-]{1,128}$/i;
const hash = /^[a-f0-9]{64}$/i;
const scan = /^[a-z0-9_-]{1,200}$/i;
const registries = new Set(["vs-marketplace", "openvsx", "unknown"]);

export function validComparisonId(id: string) { return validId.test(id); }

export function parseComparisonSelections(values: string[]): ComparisonSelection[] {
  if (values.length < 2 || values.length > 3) throw new Error("Select two or three extensions.");
  const seen = new Set<string>();
  return values.map(value => {
    if (value.length > 700) throw new Error("Invalid selection.");
    let row: ComparisonSelection;
    try { row = JSON.parse(value) as ComparisonSelection; } catch { throw new Error("Invalid selection."); }
    if (!row || typeof row.id !== "string" || !validId.test(row.id) ||
      typeof row.version !== "string" || !isConcreteVersion(row.version) ||
      typeof row.scanId !== "string" || !scan.test(row.scanId) ||
      typeof row.sha256 !== "string" || !hash.test(row.sha256) || !registries.has(row.registry)) throw new Error("Each selection needs an exact release and scan.");
    const key = row.id.toLowerCase();
    if (seen.has(key)) throw new Error("Select different extensions.");
    seen.add(key);
    return { id: row.id, version: row.version, scanId: row.scanId, sha256: row.sha256, registry: row.registry };
  });
}

export function comparisonHref(items: ComparisonSelection[]) {
  const params = new URLSearchParams();
  items.forEach(item => params.append("item", JSON.stringify(item)));
  return `/compare/extensions?${params}`;
}

/** The summary's completion flag is a projection of publication membership.
 * Registry identity must come from the artifact, never the catalog default. */
export function comparisonFromSummary(summary: Summary, requestedId: string, requestedVersion?: string, pin?: ComparisonSelection) {
  const scan = summary.scan;
  if (!scan || String(summary.extension.id).toLowerCase() !== requestedId.toLowerCase() ||
    String(scan.extension_id).toLowerCase() !== requestedId.toLowerCase() ||
    typeof scan.version !== "string" || scan.version !== summary.version.version ||
    (requestedVersion && scan.version !== requestedVersion) ||
    typeof scan.id !== "string" || !/^[a-z0-9_-]{1,200}$/i.test(scan.id) ||
    typeof scan.artifact_sha256 !== "string" || !hash.test(scan.artifact_sha256)) return null;
  const identity = scan.artifact_identity && typeof scan.artifact_identity === "object"
    ? scan.artifact_identity as Record<string, unknown> : {};
  const registry = identity.registry === "vs-marketplace" || identity.registry === "openvsx" ? identity.registry : "unknown";
  if (registry !== "unknown" && summary.extension.registry !== registry) return null;
  const selection: ComparisonSelection = { id: String(scan.extension_id), version: scan.version,
    scanId: scan.id, sha256: scan.artifact_sha256, registry };
  if (pin && (pin.id.toLowerCase() !== selection.id.toLowerCase() || pin.version !== selection.version ||
    pin.scanId !== selection.scanId || pin.sha256.toLowerCase() !== selection.sha256.toLowerCase() || pin.registry !== registry)) return null;
  const coverage = scan.analysis_coverage && typeof scan.analysis_coverage === "object"
    ? scan.analysis_coverage as Record<string, unknown> : {};
  const status = coverage.required_providers_complete === false ? "incomplete"
    : coverage.required_providers_complete === true && scan.analysis_status === "complete" ? "complete" : null;
  const column = projectComparisonColumn(selection, {
    ...scan, scan_id: scan.id, registry, analysis_status: status,
    display_name: summary.extension.display_name, publisher: summary.extension.publisher,
    publisher_verified: summary.extension.publisher_verified,
    latest_version: summary.extension.latest_version,
  });
  return { selection, column };
}

export function projectComparisonColumn(pin: ComparisonSelection, item: Record<string, unknown>) {
  const registry = item.registry === "vs-marketplace" || item.registry === "openvsx" ? item.registry : "unknown";
  if (String(item.extension_id).toLowerCase() !== pin.id.toLowerCase() || item.version !== pin.version ||
    item.scan_id !== pin.scanId || String(item.artifact_sha256).toLowerCase() !== pin.sha256.toLowerCase() ||
    registry !== pin.registry) throw new Error("The published scan does not match this selection.");
  const assessment = item.capability_assessment && typeof item.capability_assessment === "object"
    ? item.capability_assessment as Record<string, unknown> : {};
  const matched = Array.isArray(assessment.matched) ? assessment.matched.filter((v): v is string => typeof v === "string") : [];
  const passport = buildPermissionPassport({ extensionId: pin.id, version: pin.version,
    scan: { id: pin.scanId, artifact_sha256: pin.sha256, capability_assessment: { matched } } });
  const notice = item.report_notice && typeof item.report_notice === "object" ? item.report_notice as Record<string, unknown> : null;
  const latest = typeof item.latest_version === "string" && isConcreteVersion(item.latest_version) ? item.latest_version : null;
  const verdict = typeof item.decision === "string" && ["allow", "review", "block", "incomplete"].includes(item.decision) ? item.decision : null;
  const coverage = item.coverage_percent;
  const analysisStatus = typeof item.analysis_status === "string" && ["complete", "incomplete", "failed"].includes(item.analysis_status) ? item.analysis_status : null;
  const freshness: { state: "unknown" | "current" | "newer_available" | "different_latest"; latestVersion: string | null } = {
    state: !latest ? "unknown" : latest === pin.version ? "current" : isLaterStableVersion(latest, pin.version) ? "newer_available" : "different_latest", latestVersion: latest,
  };
  return { pin, passport, displayName: String(item.display_name || pin.id), publisher: String(item.publisher || "Unknown"),
    verdict, coveragePercent: typeof coverage === "number" && Number.isFinite(coverage) && coverage >= 0 && coverage <= 100 ? coverage : null,
    analysisStatus, freshness,
    publisherVerified: typeof item.publisher_verified === "boolean" ? item.publisher_verified : null,
    scannedAt: typeof item.scanned_at === "string" ? item.scanned_at : null,
    scannerBuild: typeof item.scanner_build === "string" ? item.scanner_build : null,
    rulesetVersion: typeof item.ruleset_version === "string" ? item.ruleset_version : null,
    notice: notice ? { state: String(notice.state || "unknown"), note: String(notice.public_note || "") } : null,
    assessmentCurrent: item.assessment_current === true };
}

export type ComparisonColumn = ReturnType<typeof projectComparisonColumn>;

// Only order unambiguous stable three-part versions.
function isLaterStableVersion(candidate: string, selected: string) {
  const parse = (value: string) => /^\d+\.\d+\.\d+$/.test(value) ? value.split(".").map(Number) : null;
  const a = parse(candidate), b = parse(selected);
  if (!a || !b || ![...a, ...b].every(Number.isSafeInteger)) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

export function compareProvenance(columns: Array<{ scannerBuild: string | null; rulesetVersion: string | null }>) {
  if (columns.length < 2) return [];
  const warnings: string[] = [];
  const known = (value: string | null) => Boolean(value?.trim() && !["unknown", "unavailable", "none", "n/a"].includes(value.trim().toLowerCase()));
  for (const [field, label] of [["scannerBuild", "Scanner builds"], ["rulesetVersion", "Rulesets"]] as const) {
    const values = columns.map(column => column[field]);
    if (new Set(values.filter(known)).size > 1) warnings.push(`${label} differ.`);
    if (values.some(value => !known(value))) warnings.push(field === "scannerBuild" ? "Scanner provenance is incomplete." : "Ruleset provenance is incomplete.");
  }
  return warnings;
}
