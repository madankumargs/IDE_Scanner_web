// Keep compact public summaries faithful to the same analyzer evidence used by
// the full dossier. Shared with the Node asset builder to avoid a second policy.
const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
const key = value => typeof value === "string" ? value.trim().toLowerCase() : "";

/** @param {Record<string, unknown>} scan @param {Record<string, unknown>} coverage */
export function analyzerCompletion(scan, coverage) {
  const required = coverage.required_providers;
  const completed = coverage.completed_required_providers;
  const providers = [coverage.providers, scan.provider_coverage].map(object);
  if (scan.analysis_status !== "complete" || (coverage.status != null && coverage.status !== "complete")
    || coverage.required_providers_complete === false
    || providers.some(source => Object.values(source).some(value => {
      const provider = object(value);
      return ["failed", "error", "incomplete", "timeout", "skipped", "pending"].includes(key(provider.status))
        || Number(provider.error_count) > 0;
    }))) return "Incomplete";
  if (Array.isArray(required) && required.length) {
    if (required.some(name => typeof name !== "string" || !name.trim())) return "Unconfirmed";
    if (Array.isArray(completed)) return required.every(name => completed.includes(name)) ? "Completed" : "Incomplete";
    if (required.every(name => providers.some(source =>
      ["complete", "completed", "success"].includes(key(object(source[name]).status))))) return "Completed";
  }
  return coverage.required_providers_complete === true ? "Completed" : "Unconfirmed";
}

/** @param {Record<string, unknown>} scan */
export function compactPublicCoverage(scan) {
  const coverage = object(scan.analysis_coverage);
  const completion = analyzerCompletion(scan, coverage);
  /** @type {Record<string, unknown>} */
  const result = {};
  // Unknown is intentionally absent, not inferred from the publication or score.
  if (completion !== "Unconfirmed") result.required_providers_complete = completion === "Completed";
  for (const field of ["executable_file_coverage_percent", "coverage_percent"]) {
    const value = coverage[field];
    if (value != null) {
      // Retain invalid measurements as an invalid sentinel. Dropping them
      // could promote contradictory evidence to a complete approval.
      result[field] = typeof value === "number" && Number.isFinite(value) ? value : -1;
    }
  }
  // Preserve negative evidence without publishing the file names.
  if (coverage.discovered_files === 0 || object(scan.artifact_inventory).file_count === 0
    || (Array.isArray(coverage.analyzed_executable_files) && coverage.analyzed_executable_files.length === 0)) {
    result.discovered_files = 0;
  }
  return result;
}
