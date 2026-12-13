type RecordData = Record<string, unknown>;

function object(value: unknown): RecordData {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordData : {};
}

function key(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function registryKey(value: unknown) {
  return key(value).replaceAll("-", "");
}

function analyzersCompleted(scan: RecordData, coverage: RecordData) {
  if (scan.analysis_status !== "complete" || (coverage.status != null && coverage.status !== "complete")
    || coverage.required_providers_complete === false) return false;
  const completed = coverage.completed_required_providers;
  if (Array.isArray(coverage.required_providers) && Array.isArray(completed)
    && coverage.required_providers.some(name => !completed.includes(name))) return false;
  return [coverage.providers, scan.provider_coverage].every(source =>
    Object.values(object(source)).every(value => {
      const provider = object(value);
      return !["failed", "error", "incomplete", "timeout"].includes(key(provider.status))
        && !(Number(provider.error_count) > 0);
    }));
}

// Public summaries may omit the inventory. A supplied empty dossier is explicit evidence.
export function reportVerdict(scan: RecordData, id: string, version: string, registry: unknown, files?: number, groups: { actionability: string }[] = []) {
  const identity = object(scan.artifact_identity);
  const digest = key(scan.artifact_sha256);
  const source = registryKey(identity.registry ?? registry);
  const signature = object(identity.signature);
  const artifact = Boolean(key(scan.id) && key(id) && key(version) && source && !["unknown", "registry not reported"].includes(source)
    && key(scan.extension_id) === key(id) && scan.version === version
    && /^[a-f0-9]{64}$/.test(digest)
    && (identity.extension_id == null || key(identity.extension_id) === key(id))
    && (identity.version == null || identity.version === version)
    && (identity.sha256 == null || key(identity.sha256) === digest)
    && (!registryKey(registry) || registryKey(registry) === source)
    && identity.original_registry_artifact !== false && identity.verified !== false
    && signature.metadata_matches_artifact !== false
    && object(signature.package_integrity).matched !== false);
  const coverage = object(scan.analysis_coverage);
  const analyzed = coverage.analyzed_executable_files;
  const empty = files === 0 || coverage.discovered_files === 0 || object(scan.artifact_inventory).file_count === 0
    || (Array.isArray(analyzed) && analyzed.length === 0);
  const measurements = [coverage.executable_file_coverage_percent, scan.coverage_percent, coverage.coverage_percent]
    .filter(value => value != null);
  const percent = measurements.length && measurements.every(value => typeof value === "number" && value >= 0 && value <= 100)
    ? Math.min(...measurements.map(Number)) : undefined;
  const coverageText = empty ? "No file records"
    : percent !== undefined ? percent + "%" : "Not reported";
  const completed = analyzersCompleted(scan, coverage);
  const complete = scan.decision !== "incomplete" && scan.public_outcome !== "incomplete"
    && artifact && completed && !empty && percent === 100;
  const block = groups.some(group => group.actionability === "block") || scan.decision === "block" || ["confirmed_threat", "preventive_block"].includes(key(scan.public_outcome));
  const review = groups.length > 0 || scan.decision === "review" || scan.public_outcome === "investigate";
  const decision = block ? "block" : !complete ? "incomplete"
    : review ? "review" : scan.decision === "allow" ? "allow" : "incomplete";
  function explain() {
    if (decision === "block") {
      return complete
        ? "Block this release because the scanner flagged a policy violation."
        : "Block this release because a policy warning remains despite incomplete analysis.";
    }
    if (decision === "review") return "Review the flagged behavior before using this release.";
    if (decision === "allow") return "The scanner allows this release because the completed analysis found no blocking or review issues.";
    if (review) return "Analysis is incomplete and the flagged behavior still needs review.";
    if (!artifact) return "The verdict is incomplete because the package identity could not be confirmed.";
    if (!completed) return "The verdict is incomplete because analysis did not finish successfully.";
    if (empty || percent !== 100) return "The verdict is incomplete because full file coverage was not established.";
    return "The scanner returned an incomplete decision.";
  }
  const reason = explain();
  return { registry: key(identity.registry) || key(registry), artifact, completed, complete, coverageText, decision, reason };
}

export type ReportVerdict = ReturnType<typeof reportVerdict>;
