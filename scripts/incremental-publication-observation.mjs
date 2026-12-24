import { createHash } from "node:crypto";
import { assertAccuracyGate } from "./accuracy-gate.mjs";
import { activeRegistryRowMismatch, publicCanonicalMismatch, singleExtensionDetail } from "./publication-canonical.mjs";
import { MAX_PUBLICATION_REPORTS } from "./publication-manifest.mjs";

const HASH = /^[a-f0-9]{64}$/;
const BUILD = /^[a-f0-9]{40}$/;
const MAX_BYTES = 512 * 1024 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]*\.[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const VERSION = /^[0-9][0-9A-Za-z.+-]{0,127}$/;
const PLATFORM = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SHA = value => typeof value === "string" ? value.toLowerCase() : "";

const sha256 = value => createHash("sha256").update(value).digest("hex");

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function registry(value) {
  if (value === "marketplace" || value === "vs-marketplace") return "vs-marketplace";
  return value === "openvsx" ? value : null;
}

function identity(value) {
  const row = object(value);
  const source = registry(row.registry);
  // Do not infer "universal" from a missing/implicit platform. The trusted
  // resolver must identify the exact registry artifact variant.
  if (!source || typeof row.extension_id !== "string" || !ID.test(row.extension_id)
    || typeof row.version !== "string" || !VERSION.test(row.version)
    || typeof row.target_platform !== "string" || !PLATFORM.test(row.target_platform)) {
    return null;
  }
  return {
    registry: source,
    extension_id: row.extension_id.toLowerCase(),
    version: row.version,
    target_platform: row.target_platform,
  };
}

function sameIdentity(left, right) {
  const a = identity(left);
  const b = identity(right);
  return Boolean(a && b && Object.keys(a).every(key => a[key] === b[key]));
}

function instant(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : null;
}

function normalizedInstant(value) {
  // Existing D1 timestamps may be ISO UTC with or without milliseconds.
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value)) return null;
  const normalized = value.endsWith("Z") && !value.includes(".") ? value.replace(/Z$/, ".000Z") : value;
  return instant(normalized);
}

function canonicalValue(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalValue(value[key])]));
  }
  throw new Error("Evidence identity must be canonical JSON data.");
}

export function canonicalEvidenceDigest(value) {
  return sha256(JSON.stringify(canonicalValue(value)));
}

/**
 * Hash a bounded stream of the exact bytes acquired by a trusted registry
 * resolver. No archive extraction or remote fetch is performed here.
 */
export async function hashObservedArtifact(chunks, { maxBytes = MAX_BYTES } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BYTES) {
    throw new Error("Artifact observation byte limit is invalid.");
  }
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of chunks) {
    if (!(chunk instanceof Uint8Array)) throw new Error("Artifact observation requires bytes, not decoded text.");
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new Error("Artifact observation exceeded its byte budget.");
    hash.update(chunk);
  }
  if (!bytes) throw new Error("Artifact observation is empty.");
  return { artifact_sha256: hash.digest("hex"), artifact_bytes: bytes };
}

/**
 * Create a verified-byte observation after the existing *trusted* scanner
 * registry acquisition path has confirmed latest version, exact provider,
 * platform, archive manifest identity, and package integrity. Those checks
 * are inputs from the authenticated worker, NOT flags accepted from a client.
 *
 * The returned metadata is a separate planning record. It is never a scan.
 */
export async function observeLatestArtifact({ requested, resolution, chunks, observedAt, artifactVerifiedAt = observedAt, maxBytes, now = Date.now() }) {
  if (!sameIdentity(requested, resolution)
    || resolution?.latest !== true
    || resolution?.registry_resolution_verified !== true
    || resolution?.archive_identity_verified !== true
    || typeof resolution?.source_evidence_id !== "string" || !resolution.source_evidence_id.trim()) {
    throw new Error("Artifact observation requires a verified exact latest registry resolution.");
  }
  const observed = instant(observedAt);
  const verified = instant(artifactVerifiedAt);
  if (observed === null || verified === null || verified < observed || !Number.isFinite(now) || verified > now) {
    throw new Error("Artifact observation timestamps are invalid.");
  }
  const integrity = object(resolution.registry_integrity);
  const packageIntegrity = object(integrity.package_integrity);
  const hash = await hashObservedArtifact(chunks, { maxBytes });
  if (!Object.keys(integrity).length || packageIntegrity.metadata_mismatch === true
    || (packageIntegrity.expected && SHA(packageIntegrity.expected) !== hash.artifact_sha256)
    || SHA(packageIntegrity.actual) !== hash.artifact_sha256) {
    throw new Error("Artifact observation registry integrity does not match the bytes.");
  }
  return {
    schema_version: 1,
    ...identity(requested),
    latest: true,
    verification_method: "exact-registry-download-sha256",
    source_evidence_id: resolution.source_evidence_id,
    observed_at: observedAt,
    artifact_verified_at: artifactVerifiedAt,
    registry_integrity_sha256: canonicalEvidenceDigest(integrity),
    ...hash,
  };
}

function isFresh(timestamp, now, maximumAge) {
  const ms = instant(timestamp);
  return ms !== null && ms <= now && now - ms <= maximumAge;
}

function result(status, reason) {
  return { status, reason };
}

/**
 * Evaluate a report reuse candidate WITHOUT authorizing publication, altering
 * timestamps, or relabeling evidence. Inputs must be hydrated from trusted
 * storage, active release membership, and authenticated observation/identity
 * producers; the caller must verify their provenance before this function.
 */
export function evaluateIncrementalReuse({
  latest,
  observation,
  target,
  sourceRelease,
  membership,
  reportRow,
  priorEvidence,
  accuracyGateBytes,
  currentIntelligence,
  now = Date.now(),
  maxObservationAgeMs,
}) {
  const current = object(target);
  const obs = object(observation);
  if (!Number.isFinite(now) || !Number.isSafeInteger(maxObservationAgeMs)
    || maxObservationAgeMs < 1 || maxObservationAgeMs > 30 * 24 * 60 * 60 * 1000) {
    throw new Error("A bounded observation age policy is required.");
  }
  if (!identity(latest)) return result("await-observation", "Latest registry release identity is unknown.");
  if (!sameIdentity(latest, obs) || obs.schema_version !== 1
    || obs.latest !== true || obs.verification_method !== "exact-registry-download-sha256"
    || typeof obs.source_evidence_id !== "string" || !obs.source_evidence_id.trim()
    || !HASH.test(SHA(obs.artifact_sha256)) || !HASH.test(SHA(obs.registry_integrity_sha256))
    || !Number.isSafeInteger(obs.artifact_bytes) || obs.artifact_bytes < 1 || obs.artifact_bytes > MAX_BYTES
    || !isFresh(obs.observed_at, now, maxObservationAgeMs)
    || !isFresh(obs.artifact_verified_at, now, maxObservationAgeMs)
    || instant(obs.artifact_verified_at) < instant(obs.observed_at)) {
    return result("scan-required", "Exact latest artifact bytes or fresh observation are not verified; obtain a new controlled scan.");
  }
  if (!BUILD.test(String(current.scanner_build || ""))
    || !current.policy_version || !current.ruleset_version || String(current.score_schema_version) !== "2"
    || !HASH.test(SHA(current.accuracy_gate_sha256)) || !HASH.test(SHA(current.policy_context_sha256))) {
    return result("publication-blocked", "Current scanner, policy, ruleset, score schema or trusted policy context is incomplete.");
  }
  const release = object(sourceRelease);
  const member = object(membership);
  const row = object(reportRow);
  const old = object(priorEvidence);
  if (!row.scan_id || !member.scan_id) return result("scan-required", "No prior immutable attested report for this release.");
  for (const field of ["scanner_build", "policy_version", "ruleset_version", "score_schema_version"]) {
    if (String(release[field] || "") !== String(current[field])) {
      return result("scan-required", "Scanner build, policy, ruleset or score schema has changed.");
    }
  }
  const count = Number(release.expected_reports);
  if (!release.id || !(release.active === 1 || release.active === true)
    || !Number.isSafeInteger(count) || count < 1 || count > MAX_PUBLICATION_REPORTS
    || count !== Number(release.report_count_at_activation) || count !== Number(release.release_report_count)
    || member.release_id !== release.id || member.scan_id !== row.scan_id
    || member.extension_id !== row.extension_id || member.version !== row.version
    || SHA(member.artifact_sha256) !== SHA(row.artifact_sha256)) {
    return result("publication-blocked", "The old report is not bound to a complete active release and exact immutable member.");
  }
  if (String(row.extension_id || "").toLowerCase() !== latest.extension_id.toLowerCase()
    || row.version !== latest.version || SHA(row.artifact_sha256) !== SHA(obs.artifact_sha256)) {
    return result("scan-required", "The latest release version or downloaded bytes differ from the old report.");
  }
  if (SHA(release.accuracy_gate_sha256) !== SHA(current.accuracy_gate_sha256)
    || !(accuracyGateBytes instanceof Uint8Array)
    || sha256(accuracyGateBytes) !== SHA(current.accuracy_gate_sha256)) {
    return result("publication-blocked", "Trusted accuracy gate bytes do not match both publication identities.");
  }
  try {
    const accuracyGate = JSON.parse(Buffer.from(accuracyGateBytes).toString("utf8"));
    assertAccuracyGate(accuracyGate, {
      scanner_build: current.scanner_build,
      policy_version: current.policy_version,
      ruleset_version: current.ruleset_version,
    });
    if (accuracyGate.corpus_id !== release.accuracy_gate_corpus_id || accuracyGate.corpus_version !== release.accuracy_gate_corpus_version) {
      return result("publication-blocked", "Accuracy gate corpus identity differs from the immutable release.");
    }
  } catch {
    return result("publication-blocked", "The trusted accuracy holdout gate is invalid.");
  }
  if (row.job_status !== "complete" || !["public_intelligence", "benchmark"].includes(row.scan_purpose)
    || row.expected_scanner_build !== current.scanner_build
    || old.scan_id !== row.scan_id || old.release_id !== release.id
    || typeof row.report_json !== "string"
    || !HASH.test(SHA(old.report_payload_sha256)) || sha256(row.report_json) !== SHA(old.report_payload_sha256)) {
    return result("publication-blocked", "Prior immutable report payload, public job or trusted policy context does not match.");
  }
  if (!HASH.test(SHA(old.policy_context_sha256)) || SHA(old.policy_context_sha256) !== SHA(current.policy_context_sha256)) {
    return result("scan-required", "Trusted policy execution context is unknown or changed.");
  }
  const scanned = normalizedInstant(row.created_at);
  if (scanned === null || scanned > now || scanned > instant(obs.artifact_verified_at)) {
    return result("publication-blocked", "Original scan timestamp is invalid or later than the observation.");
  }

  let bundle;
  try { bundle = object(JSON.parse(row.report_json)); }
  catch { return result("publication-blocked", "Original report payload is invalid JSON."); }
  const metadata = object(bundle.metadata);
  const detail = singleExtensionDetail(bundle.extensions);
  const reportIdentity = object(detail.artifact_identity);
  if (!sameIdentity(latest, reportIdentity) || reportIdentity.original_registry_artifact !== true) {
    return result("scan-required", "The old report is not from the same registry and exact platform variant.");
  }
  const canonicalMismatch = publicCanonicalMismatch({
    reportedSchemaVersion: metadata.schema_version,
    detail, metadata, expectedScannerBuild: current.scanner_build,
    expectedExtensionId: row.extension_id, expectedVersion: row.version,
  });
  const activeMismatch = activeRegistryRowMismatch({ row, detail, metadata, release });
  const rules = object(bundle.rules);
  if (canonicalMismatch || activeMismatch || rules.policy_version !== metadata.policy_version
    || rules.ruleset_version !== metadata.ruleset_version || !Array.isArray(rules.rules) || !rules.rules.length) {
    return result("publication-blocked", canonicalMismatch || activeMismatch || "Canonical report rule identity is incomplete.");
  }
  // Provider metadata can change without changing the package bytes. Compare
  // the exact verified registry integrity record as well; missing legacy
  // metadata is never treated as a match.
  try {
    const signature = object(reportIdentity.signature);
    if (!Object.keys(signature).length || canonicalEvidenceDigest(signature) !== SHA(obs.registry_integrity_sha256)) {
      return result("scan-required", "Registry integrity evidence changed or could not be matched.");
    }
  } catch {
    return result("publication-blocked", "Original registry integrity evidence cannot be verified.");
  }

  const intelligence = object(metadata.intelligence_snapshot);
  const advisory = object(intelligence.extension_advisories);
  const registrySnapshot = object(intelligence.registry);
  const dependencyProvider = object(object(detail.analysis_coverage?.providers).dependency_intelligence);
  const intel = object(currentIntelligence);
  if (advisory.status !== "completed" || registrySnapshot.status !== "completed" || dependencyProvider.status !== "completed"
    || !HASH.test(SHA(advisory.sha256)) || !HASH.test(SHA(registrySnapshot.sha256))
    || SHA(dependencyProvider.snapshot_sha256) !== SHA(registrySnapshot.sha256)
    || intel.registry_status !== "completed" || intel.extension_advisories_status !== "completed"
    || SHA(intel.registry_snapshot_sha256) !== SHA(registrySnapshot.sha256)
    || SHA(intel.extension_advisories_sha256) !== SHA(advisory.sha256)
    || intel.extension_advisories_snapshot_version !== advisory.snapshot_version
    || !isFresh(intel.observed_at, now, maxObservationAgeMs)) {
    return result("scan-required", "Current dependency or extension-advisory intelligence does not match the completed scan snapshot.");
  }

  return {
    status: "reuse-candidate",
    reason: "Exact artifact, immutable canonical report, scanner policy and current intelligence match. Full publication validation is still required.",
    scan_id: row.scan_id,
    source_release_id: release.id,
    artifact_sha256: SHA(row.artifact_sha256),
    report_payload_sha256: SHA(old.report_payload_sha256),
    // Preserve the original scan timestamp exactly. Observation timestamps
    // live in separate fields and never become a newly completed scan.
    scanned_at: row.created_at,
    observed_at: obs.observed_at,
    artifact_verified_at: obs.artifact_verified_at,
    observation_evidence_id: obs.source_evidence_id,
  };
}
