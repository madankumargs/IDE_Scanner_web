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

/**
 * No executable candidates is valid for data-only extensions, but an absent
 * candidate list is not proof. Never confuse an empty package with data-only.
 * @param {Record<string, unknown>} scan
 * @param {Record<string, unknown>} coverage
 * @param {number} [files]
 */
export function missingFileEvidence(scan, coverage, files) {
  const inventory = object(scan.artifact_inventory);
  const analyzed = coverage.analyzed_executable_files;
  const dataOnly = Array.isArray(coverage.executable_candidates) && coverage.executable_candidates.length === 0
    && typeof coverage.discovered_files === "number" && Number.isInteger(coverage.discovered_files) && coverage.discovered_files > 0
    && !(Array.isArray(coverage.declared_entrypoints) && coverage.declared_entrypoints.length)
    && !(Array.isArray(coverage.missing_entrypoints) && coverage.missing_entrypoints.length);
  return files === 0 || coverage.discovered_files === 0 || inventory.file_count === 0
    || (Array.isArray(inventory.files) && inventory.files.length === 0)
    || (Array.isArray(analyzed) && analyzed.length === 0 && !dataOnly);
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
  if (missingFileEvidence(scan, coverage)) {
    result.discovered_files = 0;
  }
  return result;
}

/** Preserve only the identity facts consumed by the report verdict, not raw signature metadata.
 * @param {Record<string, unknown>} identity
 */
export function compactArtifactIdentity(identity) {
  /** @type {Record<string, unknown>} */
  const result = { registry: identity.registry, target_platform: identity.target_platform };
  for (const field of ["extension_id", "version", "sha256"]) {
    const value = identity[field];
    if (value != null) result[field] = typeof value === "string" ? value : "";
  }
  for (const field of ["original_registry_artifact", "verified", "registry_integrity_mismatch"]) {
    if (typeof identity[field] === "boolean") result[field] = identity[field];
  }
  const signature = object(identity.signature);
  const integrity = object(signature.package_integrity);
  /** @type {Record<string, unknown>} */
  const checks = {};
  if (typeof signature.metadata_matches_artifact === "boolean") checks.metadata_matches_artifact = signature.metadata_matches_artifact;
  if (typeof integrity.matched === "boolean") checks.package_integrity = { matched: integrity.matched };
  if (integrity.metadata_mismatch === true) checks.package_integrity = { ...(checks.package_integrity || {}), metadata_mismatch: true };
  if (Object.keys(checks).length) result.signature = checks;
  return result;
}
