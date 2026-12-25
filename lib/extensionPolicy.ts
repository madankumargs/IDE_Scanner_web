import { createHash } from "node:crypto";

export const EXTENSION_POLICY_SCHEMA = "guardrails.enterprise-policy.v1";

export type ExtensionPolicyDecision = "allow" | "exception" | "review" | "block";

export type ExtensionPolicyDecisionRow = {
  id?: string;
  scan_id?: string;
  extension_id: string;
  version: string;
  decision: ExtensionPolicyDecision | string;
  rationale?: string | null;
  updated_at?: string | null;
  artifact_sha256?: string | null;
  artifact_identity_match?: boolean;
  artifact_identity?: unknown;
  registry?: unknown;
  target_platform?: unknown;
  scanner_build?: string | null;
  policy_version?: string | null;
  score_schema_version?: string | null;
  analysis_status?: string | null;
  coverage_percent?: number | null;
  risk_score?: number | null;
  malware_score?: number | null;
  capabilities?: unknown;
  capability_assessment?: unknown;
  relationship_inventory?: unknown;
  trust_tier?: string | null;
  public_outcome?: string | null;
};

export type ExtensionPolicyEntry = {
  decision_id: string;
  scan_id: string;
  extension_id: string;
  version: string;
  artifact_sha256: string;
  decision: "allow" | "exception";
  rationale: string;
  updated_at: string | null;
  scanner_build: string;
  policy_version: string;
  score_schema_version: string;
  analysis_status: string;
  coverage_percent: number | null;
  risk_score: number | null;
  malware_score: number | null;
  capability_contract: {
    observed: string[];
    requires_explicit_review: boolean;
    review_reason: string | null;
  };
  relationship_contract: {
    declared: Array<{
      extension_id: string;
      relationship: "extensionPack" | "extensionDependencies";
      status: string;
      resolved_version: string | null;
      resolved_artifact_sha256: string | null;
    }>;
    requires_separate_review: boolean;
  };
  trust_tier: string;
  public_outcome: string;
};

export type ExtensionPolicyBundle = {
  schema: typeof EXTENSION_POLICY_SCHEMA;
  generated_at: string;
  team_id: string;
  policy_hash: string;
  default_action: "deny";
  enforcement: {
    vscode: {
      settings: {
        "extensions.allowed": Record<string, false | true | string[]>;
        "extensions.autoUpdate": false;
      };
      limitation: string;
    };
    guardrails: {
        exact_release_allowlist: ExtensionPolicyEntry[];
        requires_artifact_sha256: true;
        requires_complete_analysis: true;
        requires_capability_contract: true;
      };
  };
  entries: ExtensionPolicyEntry[];
  unresolved: Array<{
    decision_id: string;
    extension_id: string;
    version: string;
    decision: string;
    reason: string;
  }>;
  summary: {
    allowed_releases: number;
    unresolved_approvals: number;
    reviewed_or_blocked_releases: number;
  };
};

const SHA256 = /^[a-f0-9]{64}$/i;
function validDigest(value: unknown): value is string { return typeof value === "string" && value.length === 64 && SHA256.test(value); }
const EXTENSION_ID = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/;
// VS Code extension manifests require SemVer; do not emit values that can
// act as a selector, range, platform annotation, or invalidate native policy.
const EXACT_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
function isExactReleasedVersion(version: string) {
  if (version.length > 128) return false;
  const match = EXACT_VERSION.exec(version);
  // The native VS Code version selector does not accept build-only suffixes.
  return Boolean(match && match[0] === version && (!version.includes("+") || match[4]) && (!match[4] || match[4].split(".").every(part => !/^\d+$/.test(part) || part === "0" || !part.startsWith("0"))));
}
// Concrete VS Code target platforms; unspecified/unknown markers and arbitrary
// strings cannot establish exact duplicate artifact identity.
const EXACT_TARGET_PLATFORMS = new Set(["win32-x64", "win32-arm64", "linux-x64", "linux-arm64", "linux-armhf", "alpine-x64", "alpine-arm64", "darwin-x64", "darwin-arm64", "web", "universal"]);
const EXPLICIT_REVIEW_CAPABILITIES = new Set([
  "agentic",
  "agent_shell",
  "agent_filesystem",
  "agent_network",
  "credential_input",
  "credential_commands",
  "credential_configuration",
  "native_code",
  "process_execution",
  "ide_contributions",
  "lifecycle_scripts",
  "network",
]);

/**
 * Build the deployable organization policy from exact team decisions.
 *
 * The VS Code setting is intentionally only a compatibility layer: it can
 * enforce an exact extension version, but not the artifact hash. The
 * GuardRails list remains hash-bound so the CLI/IDE enforcement layer can
 * reject a republished artifact with the same version.
 */
export function buildExtensionPolicyBundle(
  teamId: string,
  decisions: ExtensionPolicyDecisionRow[],
  generatedAt = new Date().toISOString(),
): ExtensionPolicyBundle {
  const entries: ExtensionPolicyEntry[] = [];
  const unresolved: ExtensionPolicyBundle["unresolved"] = [];
  const seen = new Set<string>();
  const conflicts = conflictingReleaseEvidence(decisions);

  for (const row of decisions) {
    const decision = String(row.decision || "").toLowerCase();
    const extensionId = String(row.extension_id || "").trim();
    const version = String(row.version || "");
    const key = `${extensionId.toLowerCase()}@${version}`;

    if (decision !== "allow" && decision !== "exception") continue;
    if (seen.has(key)) continue;

    if (!EXTENSION_ID.test(extensionId)) {
      unresolved.push({
        decision_id: String(row.id || "unknown"),
        extension_id: extensionId,
        version,
        decision,
        reason: "The extension identifier is not valid for an editor policy entry.",
      });
      continue;
    }
    if (!isExactReleasedVersion(version)) {
      unresolved.push({
        decision_id: String(row.id || "unknown"),
        extension_id: extensionId,
        version,
        decision,
        reason: "An exact released version supported by the native selector is required; ranges and unsupported selectors are not deployable.",
      });
      continue;
    }

    const conflict = conflicts.get(key);
    if (conflict) {
      unresolved.push({ decision_id: String(row.id || "unknown"), extension_id: extensionId, version, decision, reason: conflict });
      continue;
    }

    if (row.artifact_identity_match === false) {
      unresolved.push({
        decision_id: String(row.id || "unknown"),
        extension_id: extensionId,
        version,
        decision,
        reason: "The decision does not join to a scan for the same exact extension ID and version.",
      });
      continue;
    }

    const artifactSha256 = String(row.artifact_sha256 || "").toLowerCase();
    if (!validDigest(artifactSha256)) {
      unresolved.push({
        decision_id: String(row.id || "unknown"),
        extension_id: extensionId,
        version,
        decision,
        reason: "The approval has no exact artifact SHA-256, so it is withheld from deployment.",
      });
      continue;
    }
    if (String(row.analysis_status || "") !== "complete") {
      unresolved.push({
        decision_id: String(row.id || "unknown"),
        extension_id: extensionId,
        version,
        decision,
        reason: "The exact release does not have complete analysis coverage.",
      });
      continue;
    }

    // Mark only deployable entries as seen. If a stale decision row is
    // missing its scan/hash metadata but a newer joined row is complete, the
    // valid exact release must still be eligible for export.
    seen.add(key);

    entries.push({
      decision_id: String(row.id || "unknown"),
      scan_id: String(row.scan_id || "unknown"),
      extension_id: extensionId,
      version,
      artifact_sha256: artifactSha256,
      decision: decision as "allow" | "exception",
      rationale: String(row.rationale || ""),
      updated_at: row.updated_at ? String(row.updated_at) : null,
      scanner_build: String(row.scanner_build || "unknown"),
      policy_version: String(row.policy_version || "unknown"),
      score_schema_version: String(row.score_schema_version || "unknown"),
      analysis_status: String(row.analysis_status || "unknown"),
      coverage_percent: numberOrNull(row.coverage_percent),
      risk_score: numberOrNull(row.risk_score),
      malware_score: numberOrNull(row.malware_score),
      capability_contract: capabilityContract(row),
      relationship_contract: relationshipContract(row.relationship_inventory),
      trust_tier: String(row.trust_tier || ""),
      public_outcome: String(row.public_outcome || ""),
    });
  }

  entries.sort((left, right) =>
    `${left.extension_id.toLowerCase()}@${left.version}`.localeCompare(
      `${right.extension_id.toLowerCase()}@${right.version}`,
    ),
  );

  const allowed: Record<string, false | true | string[]> = { "*": false };
  const versionsByExtension = new Map<string, string[]>();
  for (const entry of entries) {
    const key = entry.extension_id.toLowerCase();
    const versions = versionsByExtension.get(key) || [];
    versions.push(entry.version);
    versionsByExtension.set(key, versions);
  }
  for (const [extensionId, versions] of versionsByExtension) {
    allowed[extensionId] = [...new Set(versions)].sort(compareVersions);
  }

  const enforcement: ExtensionPolicyBundle["enforcement"] = {
    vscode: {
      settings: {
        "extensions.allowed": allowed,
        "extensions.autoUpdate": false,
      },
      limitation:
        "VS Code settings enforce extension ID and version, but not artifact bytes. Use the GuardRails exact_release_allowlist to verify SHA-256 before installation and update.",
    },
    guardrails: {
      exact_release_allowlist: entries,
      requires_artifact_sha256: true,
      requires_complete_analysis: true,
      requires_capability_contract: true,
    },
  };
  const hashInput = {
    schema: EXTENSION_POLICY_SCHEMA,
    team_id: teamId,
    default_action: "deny",
    enforcement,
    entries,
    unresolved,
  };
  const policyHash = createHash("sha256").update(canonicalJson(hashInput)).digest("hex");

  return {
    schema: EXTENSION_POLICY_SCHEMA,
    generated_at: generatedAt,
    team_id: teamId,
    policy_hash: policyHash,
    default_action: "deny",
    enforcement,
    entries,
    unresolved,
    summary: {
      allowed_releases: entries.length,
      unresolved_approvals: unresolved.length,
      reviewed_or_blocked_releases: decisions.filter((row) =>
        ["review", "block"].includes(String(row.decision || "").toLowerCase()),
      ).length,
    },
  };
}

// VS Code's native settings cannot distinguish bytes, registries or target
// platforms sharing an ID/version. Keep the entire version out of both
// exports when its workspace evidence disagrees or cannot prove equivalence.
// Multiple approvals may deduplicate only by the same matched immutable scan
// or the same complete known digest/registry/platform tuple.
function conflictingReleaseEvidence(decisions: ExtensionPolicyDecisionRow[]): Map<string, string> {
  type Approval = { scanId: string; matched: boolean; digest: string; registry: string; platform: string; deployable: boolean };
  const groups = new Map<string, { denied: boolean; invalidIdentity: boolean; digests: Set<string>; registries: Set<string>; platforms: Set<string>; approvals: Approval[] }>();
  for (const row of decisions) {
    const id = String(row.extension_id || "").trim().toLowerCase();
    const version = String(row.version || "");
    if (!EXTENSION_ID.test(id) || !isExactReleasedVersion(version)) continue;
    const key = `${id}@${version}`;
    const group = groups.get(key) || { denied: false, invalidIdentity: false, digests: new Set<string>(), registries: new Set<string>(), platforms: new Set<string>(), approvals: [] };
    const decision = String(row.decision || "").toLowerCase();
    const isApproval = decision === "allow" || decision === "exception";
    if (decision === "review" || decision === "block") group.denied = true;
    const registries = new Set<string>();
    const platforms = new Set<string>();
    const identity = objectValue(row.artifact_identity);
    const signature = objectValue(identity.signature);
    let invalidIdentity = row.artifact_identity_match === false ||
      (row.artifact_identity != null && (typeof row.artifact_identity !== "object" || Array.isArray(row.artifact_identity))) ||
      (identity.extension_id != null && (typeof identity.extension_id !== "string" || identity.extension_id.toLowerCase() !== id)) ||
      (identity.version != null && identity.version !== version) ||
      (identity.sha256 != null && !validDigest(identity.sha256)) ||
      (row.artifact_sha256 != null && row.artifact_sha256 !== "" && !validDigest(row.artifact_sha256)) ||
      identity.verified === false || identity.original_registry_artifact === false ||
      signature.metadata_matches_artifact === false || objectValue(signature.package_integrity).matched === false;
    if (row.artifact_identity_match !== false) {
      for (const value of [row.artifact_sha256, identity.sha256]) {
        if (validDigest(value)) group.digests.add(value.toLowerCase());
      }
      for (const value of [row.registry, identity.registry]) {
        const source = typeof value === "string" ? value.toLowerCase() : "";
        if (["vs-marketplace", "vsmarketplace", "openvsx"].includes(source)) { const registry = source === "vs-marketplace" ? "vsmarketplace" : source; group.registries.add(registry); registries.add(registry); }
        else if (value != null) invalidIdentity = true;
      }
      for (const value of [row.target_platform, identity.target_platform]) {
        const platform = typeof value === "string" ? value.toLowerCase() : "";
        if (EXACT_TARGET_PLATFORMS.has(platform)) { group.platforms.add(platform); platforms.add(platform); }
        else if (value != null) invalidIdentity = true;
      }
    }
    if (isApproval) {
      if (invalidIdentity) group.invalidIdentity = true;
      const digest = row.artifact_identity_match !== false && validDigest(row.artifact_sha256) ? row.artifact_sha256.toLowerCase() : "";
      group.approvals.push({
        scanId: typeof row.scan_id === "string" && row.scan_id.trim() === row.scan_id ? row.scan_id : "", matched: row.artifact_identity_match === true,
        digest, registry: registries.size === 1 ? [...registries][0] : "", platform: platforms.size === 1 ? [...platforms][0] : "",
        deployable: Boolean(digest && row.analysis_status === "complete"),
      });
    }
    groups.set(key, group);
  }
  const conflicts = new Map<string, string>();
  for (const [key, group] of groups) {
    if (group.denied) {
      conflicts.set(key, "Another workspace decision requires review or blocks this exact version. Reconcile the decisions before deploying an approval.");
    } else if (group.invalidIdentity) {
      conflicts.set(key, "At least one approval has invalid artifact evidence or cannot be bound to the same exact extension ID and version. Reconcile malformed or contradictory identity before deploying.");
    } else if (group.digests.size > 1 || group.registries.size > 1 || group.platforms.size > 1) {
      conflicts.set(key, "Known artifact hashes, registries or target platforms disagree for this extension version. Reconcile exact artifact evidence before deploying an approval.");
    } else if (group.approvals.length > 1) {
      const reference = group.approvals.find(candidate => candidate.deployable);
      if (reference && group.approvals.some(candidate => {
        if (candidate === reference) return false;
        const sameScan = reference.matched && candidate.matched && Boolean(reference.scanId) && reference.scanId === candidate.scanId;
        const sameTuple = Boolean(reference.digest && reference.registry && reference.platform) &&
          reference.digest === candidate.digest && reference.registry === candidate.registry && reference.platform === candidate.platform;
        return !sameScan && !sameTuple;
      })) conflicts.set(key, "Multiple approvals cannot be bound to the same immutable scan or complete artifact, registry and platform identity. Their equivalence is not established; reconcile this version before deploying an approval.");
    }
  }
  return conflicts;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function capabilityContract(row: ExtensionPolicyDecisionRow): ExtensionPolicyEntry["capability_contract"] {
  const observed = [...new Set([
    ...capabilityIds(row.capabilities),
    ...capabilityIds(row.capability_assessment),
  ])].sort();
  const requiresExplicitReview = observed.some((item) => EXPLICIT_REVIEW_CAPABILITIES.has(item));
  return {
    observed,
    requires_explicit_review: requiresExplicitReview,
    review_reason: requiresExplicitReview
      ? "This exact release exposes a high-impact capability surface; keep the approval attached to the release and review changes before update."
      : null,
  };
}

function relationshipContract(value: unknown): ExtensionPolicyEntry["relationship_contract"] {
  const inventory = objectValue(value);
  const entries = Array.isArray(inventory.entries) ? inventory.entries : [];
  const resolutions = Array.isArray(inventory.resolution) ? inventory.resolution : [];
  const resolutionByKey = new Map<string, Record<string, unknown>>();
  for (const candidate of resolutions) {
    const resolution = objectValue(candidate);
    const extensionId = String(resolution.extension_id || "").trim().toLowerCase();
    const relationship = String(resolution.relationship || "");
    if (extensionId && isRelationship(relationship)) resolutionByKey.set(`${relationship}:${extensionId}`, resolution);
  }
  const declared = new Map<string, ExtensionPolicyEntry["relationship_contract"]["declared"][number]>();
  for (const candidate of entries) {
    const entry = objectValue(candidate);
    const extensionId = String(entry.extension_id || "").trim().toLowerCase();
    const relationship = String(entry.relationship || "");
    if (!EXTENSION_ID.test(extensionId) || !isRelationship(relationship)) continue;
    const resolution = resolutionByKey.get(`${relationship}:${extensionId}`) || {};
    const artifactSha = String(resolution.resolved_artifact_sha256 || "").toLowerCase();
    declared.set(`${relationship}:${extensionId}`, {
      extension_id: extensionId,
      relationship,
      status: String(resolution.status || "declared_not_scanned"),
      resolved_version: resolution.resolved_version ? String(resolution.resolved_version) : null,
      resolved_artifact_sha256: SHA256.test(artifactSha) ? artifactSha : null,
    });
  }
  const records = [...declared.values()].sort((left, right) =>
    `${left.relationship}:${left.extension_id}`.localeCompare(`${right.relationship}:${right.extension_id}`),
  );
  return {
    declared: records,
    requires_separate_review: records.some((item) => item.status !== "scanned" || !item.resolved_version || !item.resolved_artifact_sha256),
  };
}

function isRelationship(value: string): value is "extensionPack" | "extensionDependencies" {
  return value === "extensionPack" || value === "extensionDependencies";
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function capabilityIds(value: unknown): string[] {
  if (typeof value === "string") {
    try {
      return capabilityIds(JSON.parse(value));
    } catch {
      return [];
    }
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (typeof item === "string") return [item.trim()];
      if (!item || typeof item !== "object") return [];
      const record = item as Record<string, unknown>;
      const id = record.id || record.capability || record.name;
      return typeof id === "string" ? [id.trim()] : [];
    }).filter(Boolean);
  }
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  for (const key of ["capabilities", "matched", "observed", "requested_capabilities", "permissions", "unexpected"]) {
    if (key in record) return capabilityIds(record[key]);
  }
  return [];
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split(/[.-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part));
  const rightParts = right.split(/[.-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part));
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const a = leftParts[index] ?? 0;
    const b = rightParts[index] ?? 0;
    if (a === b) continue;
    if (typeof a === "number" && typeof b === "number") return a - b;
    return String(a).localeCompare(String(b));
  }
  return 0;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
