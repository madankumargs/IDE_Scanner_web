import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { evaluateIncrementalReuse, hashObservedArtifact, observeLatestArtifact } from "./incremental-publication-observation.mjs";

const validGate = {
  schema_version: "1.0",
  corpus_id: "ide-scanner-production-gate",
  corpus_version: "2026.09.18.1",
  report_identity: {
    scanner_build: "a".repeat(40),
    policy_version: "policy-1",
    ruleset_version: "rules-1",
  },
  gate: { passed: true, checks: { required_pass_rate: true, safe_block_rate: true, safe_review_rate: true, malicious_allow_rate: true, incomplete_required: true } },
  summary: {
    required_artifacts: 8,
    required_passed: 8,
    required_failed: 0,
    incomplete_required: 0,
    required_pass_rate: 1,
    safe_evaluated: 2,
    safe_block_rate: 0,
    safe_review_rate: 0,
    malicious_evaluated: 4,
    malicious_allow_rate: 0,
  },
  holdout: {
    status: "fresh-labeled",
    complete: true,
    artifact_count: 10,
    safe_evaluated: 5,
    malicious_evaluated: 5,
    required_pass_rate: 1,
    safe_block_rate: 0,
    safe_review_rate: 0,
    malicious_allow_rate: 0,
    malicious_detection_rate: 1,
    dynamic_required: 5,
    dynamic_not_applicable: 5,
    rule_matrix: { "filesystem-access": { fired_on_known_safe: 5, fired_on_known_malicious: 0 } },
    rule_noise: {
      schema_version: "guardrails.report-audit.v1",
      source_scan_id: "scan-holdout",
      scanner_build: "a".repeat(40),
      audit_sha256: "d".repeat(64),
      labeled_extensions: 10,
      label_counts: { known_safe: 5, known_malicious: 5 },
      false_positive_review_count: 0,
      false_positive_block_count: 0,
      false_negative_malware_count: 0,
      safe_review_rate: 0,
      rules_with_known_safe_actionable: [],
      rules_with_known_safe_blocks: [],
    },
    label_counts: { known_safe: 5, known_malicious: 5 },
    provenance: {
      source_sha256: "a".repeat(64),
      advisory_snapshot_sha256: "b".repeat(64),
      advisory_snapshot_version: "unit-test.1",
      malicious_artifacts_with_exact_advisories: 5,
    },
    scanner_build: "a".repeat(40),
    policy_version: "policy-1",
    ruleset_version: "rules-1",
    runtime_evidence: { required: true, runtime_enabled: true, profile: "deep", external_syscall_trace: true },
    behavior_only: {
      status: "behavior-only",
      complete: true,
      scanner_build: "a".repeat(40),
      policy_version: "policy-1",
      ruleset_version: "rules-1",
      safe_evaluated: 5,
      malicious_evaluated: 5,
      required_pass_rate: 1,
      safe_block_rate: 0,
      safe_review_rate: 0,
      malicious_allow_rate: 0,
      malicious_detection_rate: 1,
      dynamic_required: 5,
      dynamic_not_applicable: 5,
      rule_matrix: { "remote-credential-broker": { fired_on_known_safe: 0, fired_on_known_malicious: 5 } },
      runtime_evidence: { required: true, runtime_enabled: true, profile: "deep", external_syscall_trace: true },
      advisory_snapshot: { status: "completed", entry_count: 0, sha256: "c".repeat(64) },
    },
  },
};


const hash = value => createHash("sha256").update(value).digest("hex");
const build = "a".repeat(40);
const policyContext = "f".repeat(64);
const bytes = Buffer.from("synthetic archive bytes");
const oldScan = "2026-11-15T09:00:00.000Z";
const observedAt = "2026-12-24T10:00:00.000Z";
const verifiedAt = "2026-12-24T10:00:10.000Z";
const currentTime = Date.parse("2026-12-24T12:00:00.000Z");
const latest = { registry: "vs-marketplace", extension_id: "publisher.extension", version: "1.0.0", target_platform: "universal" };

async function observationFor(release = latest, artifact = bytes, integrityOverrides = {}) {
  const integrity = {
    present: false, verified: false,
    package_integrity: { actual: hash(artifact), expected: "", metadata_mismatch: false },
    ...integrityOverrides,
  };
  const observation = await observeLatestArtifact({
    requested: release,
    resolution: {
      ...release, latest: true, registry_resolution_verified: true,
      archive_identity_verified: true, source_evidence_id: "trusted-fixture-run-1",
      registry_integrity: integrity,
    },
    chunks: [artifact.subarray(0, 5), artifact.subarray(5)],
    observedAt, artifactVerifiedAt: verifiedAt, now: currentTime,
  });
  return { observation, integrity };
}

async function fixture() {
  const { observation, integrity } = await observationFor();
  const artifact = hash(bytes);
  const gateBytes = Buffer.from(JSON.stringify(validGate));
  const gateSha = hash(gateBytes);
  const bundle = {
    metadata: {
      schema_version: "2.3", profile: "deep", scanner_version: "engine-1",
      scanner_build: build, policy_version: "policy-1", ruleset_version: "rules-1",
      intelligence_snapshot: {
        dynamic_sandbox: { status: "executed", execution: "controlled-bubblewrap", runtime_policy: "capability-gated-v1", executed: true, external_syscall_trace: false, external_syscall_trace_available: true },
        extension_advisories: { status: "completed", snapshot_version: "advisory-1", sha256: "e".repeat(64) },
        registry: { status: "completed", sha256: "c".repeat(64), payload: { findings: [], errors: [] } },
      },
    },
    extensions: [{
      score_schema_version: "2", analysis_status: "complete", decision: "allow",
      extension_id: latest.extension_id, version: latest.version, artifact_sha256: artifact,
      artifact_identity: { ...latest, sha256: artifact, original_registry_artifact: true, signature: integrity },
      analysis_coverage: {
        status: "complete", executable_file_coverage_percent: 100, required_providers_complete: true,
        providers: {
          dynamic_sandbox: { required: false, status: "not-applicable", execution: "policy-gated", policy: "capability-gated-v1", executed: false, external_syscall_trace: false },
          extension_advisories: { required: true, status: "completed", snapshot_version: "advisory-1", sha256: "e".repeat(64) },
          dependency_intelligence: { required: false, status: "completed", snapshot_sha256: "c".repeat(64) },
        },
      },
    }],
    rules: { policy_version: "policy-1", ruleset_version: "rules-1", rules: [{ id: "fixture-rule" }] },
  };
  const target = {
    scanner_build: build, policy_version: "policy-1", ruleset_version: "rules-1",
    score_schema_version: "2", accuracy_gate_sha256: gateSha, policy_context_sha256: policyContext,
  };
  const reportRow = {
    scan_id: "scan-immutable-1", extension_id: latest.extension_id, version: latest.version,
    artifact_sha256: artifact, created_at: oldScan, report_json: JSON.stringify(bundle),
    job_status: "complete", scan_purpose: "public_intelligence", expected_scanner_build: build,
  };
  return {
    latest: { ...latest }, observation, target,
    sourceRelease: {
      ...target, id: "release-immutable-1", active: 1, expected_reports: 1,
      report_count_at_activation: 1, release_report_count: 1,
      accuracy_gate_corpus_id: validGate.corpus_id, accuracy_gate_corpus_version: validGate.corpus_version,
    },
    membership: {
      release_id: "release-immutable-1", scan_id: reportRow.scan_id, extension_id: reportRow.extension_id,
      version: reportRow.version, artifact_sha256: artifact,
    },
    reportRow,
    priorEvidence: { scan_id: reportRow.scan_id, release_id: "release-immutable-1", report_payload_sha256: hash(reportRow.report_json), policy_context_sha256: policyContext },
    accuracyGateBytes: gateBytes,
    currentIntelligence: {
      registry_status: "completed", extension_advisories_status: "completed",
      registry_snapshot_sha256: "c".repeat(64), extension_advisories_sha256: "e".repeat(64),
      extension_advisories_snapshot_version: "advisory-1", observed_at: observedAt,
    },
    now: currentTime, maxObservationAgeMs: 24 * 60 * 60 * 1000,
  };
}

describe("verified latest-release observations", () => {
  it("hashes actual bytes within a fixed size budget", async () => {
    expect(await hashObservedArtifact([bytes])).toEqual({ artifact_sha256: hash(bytes), artifact_bytes: bytes.length });
    await expect(hashObservedArtifact([bytes], { maxBytes: 1 })).rejects.toThrow(/byte budget/);
    await expect(hashObservedArtifact(["decoded"])).rejects.toThrow(/requires bytes/);
    await expect(hashObservedArtifact([])).rejects.toThrow(/empty/);
  });

  it("rejects mismatched archive identity and registry integrity", async () => {
    await expect(observeLatestArtifact({
      requested: latest, resolution: { ...latest, version: "2.0.0", latest: true, registry_resolution_verified: true, archive_identity_verified: true, source_evidence_id: "fixture" },
      chunks: [bytes], observedAt,
    })).rejects.toThrow(/verified exact latest/);
    await expect(observationFor(latest, bytes, { package_integrity: { actual: "b".repeat(64) } })).rejects.toThrow(/does not match the bytes/);
    await expect(observationFor(latest, bytes, { package_integrity: { actual: hash(bytes), metadata_mismatch: true } })).rejects.toThrow(/does not match the bytes/);
  });
});

describe("incremental immutable report reuse rehearsals", () => {
  it("marks unchanged verified bytes, build, policy and current intel eligible while preserving the original scan timestamp", async () => {
    const input = await fixture();
    const oldPayload = input.reportRow.report_json;
    const evaluation = evaluateIncrementalReuse(input);
    expect(evaluation).toMatchObject({
      status: "reuse-candidate", scan_id: input.reportRow.scan_id,
      artifact_sha256: hash(bytes), scanned_at: oldScan, observed_at: observedAt, artifact_verified_at: verifiedAt,
    });
    expect(evaluation).not.toHaveProperty("decision");
    expect(input.reportRow.created_at).toBe(oldScan);
    expect(input.reportRow.report_json).toBe(oldPayload);
  });

  it.each([
    ["unknown digest", input => { delete input.observation.artifact_sha256; }],
    ["metadata-only observation", input => { input.observation.verification_method = "metadata-only"; }],
    ["expired observation", input => { input.observation.observed_at = "2026-12-01T00:00:00.000Z"; }],
    ["changed build", input => { input.target.scanner_build = "b".repeat(40); }],
    ["changed ruleset", input => { input.target.ruleset_version = "rules-2"; }],
    ["changed policy context", input => { input.target.policy_context_sha256 = "b".repeat(64); }],
    ["changed dependency intel", input => { input.currentIntelligence.registry_snapshot_sha256 = "b".repeat(64); }],
    ["changed advisory intel", input => { input.currentIntelligence.extension_advisories_sha256 = "b".repeat(64); }],
    ["unavailable current intelligence", input => { input.currentIntelligence.registry_status = "unavailable"; }],
    ["expired intelligence observation", input => { input.currentIntelligence.observed_at = "2026-12-01T00:00:00.000Z"; }],
  ])("requires a new analysis for %s", async (_, mutate) => {
    const input = await fixture();
    mutate(input);
    expect(evaluateIncrementalReuse(input).status).toBe("scan-required");
  });

  it("cannot reuse a different version, registry, variant, or same-version artifact republish", async () => {
    for (const release of [
      { ...latest, version: "2.0.0" },
      { ...latest, registry: "openvsx" },
      { ...latest, target_platform: "linux-x64" },
      { ...latest, extension_id: "another.extension" },
    ]) {
      const input = await fixture();
      input.latest = release;
      input.observation = (await observationFor(release)).observation;
      expect(evaluateIncrementalReuse(input).status).toBe("scan-required");
    }
    const input = await fixture();
    input.observation = (await observationFor(latest, Buffer.from("republished different bytes"))).observation;
    expect(evaluateIncrementalReuse(input).status).toBe("scan-required");
  });

  it("requires a new analysis if only registry integrity metadata changes", async () => {
    const input = await fixture();
    input.observation = (await observationFor(latest, bytes, { present: true })).observation;
    expect(evaluateIncrementalReuse(input).status).toBe("scan-required");
  });

  it.each([
    ["wrong immutable release membership", input => { input.membership.release_id = "other-release"; }],
    ["incomplete previous active release", input => { input.sourceRelease.release_report_count = 0; }],
    ["payload tampering", input => { input.reportRow.report_json += " "; }],
    ["missing previous evidence identity", input => { delete input.priorEvidence.report_payload_sha256; }],
    ["private user-request report", input => { input.reportRow.scan_purpose = "user_request"; }],
    ["swapped accuracy bytes", input => { input.accuracyGateBytes = Buffer.from("{}"); }],
    ["future scan timestamp", input => { input.reportRow.created_at = "2026-12-25T00:00:00.000Z"; }],
  ])("blocks broken attestation: %s", async (_, mutate) => {
    const input = await fixture();
    mutate(input);
    expect(evaluateIncrementalReuse(input).status).toBe("publication-blocked");
  });

  it("rechecks canonical completion, even when the stored payload digest agrees", async () => {
    const input = await fixture();
    const bundle = JSON.parse(input.reportRow.report_json);
    bundle.extensions[0].analysis_coverage.required_providers_complete = false;
    input.reportRow.report_json = JSON.stringify(bundle);
    input.priorEvidence.report_payload_sha256 = hash(input.reportRow.report_json);
    expect(evaluateIncrementalReuse(input).status).toBe("publication-blocked");
  });

  it("does not trust a passed-looking but invalid accuracy gate even with matching bytes", async () => {
    const input = await fixture();
    const gate = JSON.parse(input.accuracyGateBytes.toString());
    gate.gate.passed = false;
    input.accuracyGateBytes = Buffer.from(JSON.stringify(gate));
    const digest = hash(input.accuracyGateBytes);
    input.target.accuracy_gate_sha256 = digest;
    input.sourceRelease.accuracy_gate_sha256 = digest;
    expect(evaluateIncrementalReuse(input).status).toBe("publication-blocked");
  });
});
