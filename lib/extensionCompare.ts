import { isConcreteVersion } from "./marketplaceVersion";
import { buildPermissionPassport } from "./permissionPassport";

export type ComparisonSelection = { id: string; version: string; scanId: string; sha256: string; registry: string; platform: string };
const validId = /^[a-z0-9_-]{1,128}\.[a-z0-9_.-]{1,128}$/i;
const hash = /^[a-f0-9]{64}$/i;
const scan = /^[a-z0-9_-]{1,200}$/i;
const registries = new Set(["vs-marketplace", "openvsx"]);
const platform = /^[a-z0-9][a-z0-9_.-]{0,63}$/i;
export function validComparisonPin(row: ComparisonSelection) {
  return Boolean(row && typeof row.id === "string" && validId.test(row.id) &&
    typeof row.version === "string" && isConcreteVersion(row.version) &&
    typeof row.scanId === "string" && scan.test(row.scanId) &&
    typeof row.sha256 === "string" && hash.test(row.sha256) && registries.has(row.registry) &&
    typeof row.platform === "string" && platform.test(row.platform) &&
    !["unknown", "unspecified", "none", "null"].includes(row.platform.toLowerCase()));
}

export function validComparisonId(id: string) { return validId.test(id); }

export function parseComparisonSelections(values: string[]): ComparisonSelection[] {
  if (values.length < 2 || values.length > 3) throw new Error("Select two or three extensions.");
  const seen = new Set<string>();
  return values.map(value => {
    if (value.length > 700) throw new Error("Invalid selection.");
    let row: ComparisonSelection;
    try { row = JSON.parse(value) as ComparisonSelection; } catch { throw new Error("Invalid selection."); }
    if (!validComparisonPin(row)) throw new Error("Each selection needs an exact release, scan, registry and platform.");
    const key = row.id.toLowerCase();
    if (seen.has(key)) throw new Error("Select different extensions.");
    seen.add(key);
    return { id: row.id, version: row.version, scanId: row.scanId, sha256: row.sha256, registry: row.registry, platform: row.platform };
  });
}

export function comparisonHref(items: ComparisonSelection[]) {
  const params = new URLSearchParams();
  items.forEach(item => params.append("item", JSON.stringify(item)));
  return `/compare/extensions?${params}`;
}

/** Select an exact public membership row, including provider and target platform.
 * Ambiguous or contradictory rows are never substituted. */
export function comparisonFromMembership(rows: Record<string, unknown>[], id: string, version?: string, pin?: ComparisonSelection) {
  const results: Array<{ selection: ComparisonSelection; column: ComparisonColumn }> = [];
  for (const row of rows) {
    if (typeof row.extension_id !== "string" || typeof row.version !== "string" || typeof row.scan_id !== "string" ||
      typeof row.artifact_sha256 !== "string" || row.extension_id.toLowerCase() !== id.toLowerCase() ||
      (version && row.version !== version)) continue;
    const identity = row.artifact_identity && typeof row.artifact_identity === "object"
      ? row.artifact_identity as Record<string, unknown> : {};
    if (identity.verified === false || identity.original_registry_artifact === false || identity.registry_integrity_mismatch === true ||
      (identity.extension_id != null && String(identity.extension_id).toLowerCase() !== id.toLowerCase()) ||
      (identity.version != null && identity.version !== row.version) ||
      (identity.sha256 != null && String(identity.sha256).toLowerCase() !== String(row.artifact_sha256).toLowerCase()) ||
      (row.registry != null && row.registry !== identity.registry) ||
      (row.target_platform != null && row.target_platform !== identity.target_platform)) continue;
    const signature = identity.signature && typeof identity.signature === "object" ? identity.signature as Record<string, unknown> : {};
    const integrity = signature.package_integrity && typeof signature.package_integrity === "object" ? signature.package_integrity as Record<string, unknown> : {};
    if (signature.metadata_matches_artifact === false || integrity.matched === false) continue;
    const selection: ComparisonSelection = { id: row.extension_id, version: String(row.version || ""),
      scanId: String(row.scan_id || ""), sha256: String(row.artifact_sha256 || ""),
      registry: String(identity.registry || ""), platform: String(identity.target_platform || "") };
    if (!validComparisonPin(selection)) continue;
    if (pin && (selection.id.toLowerCase() !== pin.id.toLowerCase() || selection.version !== pin.version ||
      selection.scanId !== pin.scanId || selection.sha256.toLowerCase() !== pin.sha256.toLowerCase() ||
      selection.registry !== pin.registry || selection.platform !== pin.platform)) continue;
    const coverage = row.analysis_coverage && typeof row.analysis_coverage === "object" ? row.analysis_coverage as Record<string, unknown> : {};
    const incomplete = row.required_providers_complete === false || coverage.required_providers_complete === false ||
      (typeof row.coverage_percent === "number" && row.coverage_percent < 100);
    const column = projectComparisonColumn(selection, { ...row, registry: selection.registry,
      analysis_status: incomplete ? "incomplete" : null, assessment_current: false });
    results.push({ selection, column });
  }
  // A duplicated exact pin is ambiguous even if the rows happen to agree.
  return pin && results.length !== 1 ? [] : results.slice(0, 20);
}

/** The summary's completion flag is a projection of publication membership.
 * Registry identity must come from the artifact, never the catalog default. */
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
    noticeAvailability: "unavailable" as "available" | "unavailable",
    platform: pin.platform, source: "Public publication metadata", assessmentCurrent: false };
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
