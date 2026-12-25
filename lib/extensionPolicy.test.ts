import { describe, expect, it } from "vitest";
import { buildExtensionPolicyBundle } from "./extensionPolicy";

describe("enterprise extension policy bundles", () => {
  it("creates a deny-by-default version allowlist and preserves exact hashes", () => {
    const bundle = buildExtensionPolicyBundle("team-1", [
      {
        id: "decision-1",
        scan_id: "scan-1",
        extension_id: "publisher.extension",
        version: "1.2.0",
        decision: "allow",
        artifact_sha256: "A".repeat(64),
        analysis_status: "complete",
        capabilities: [{ id: "agentic" }, { id: "agent_shell" }, { id: "agent_network" }],
        policy_version: "policy-1",
        scanner_build: "build-1",
      },
      {
        id: "decision-2",
        scan_id: "scan-2",
        extension_id: "publisher.extension",
        version: "1.1.0",
        decision: "exception",
        artifact_sha256: "b".repeat(64),
        analysis_status: "complete",
      },
      {
        id: "decision-3",
        extension_id: "blocked.extension",
        version: "9.9.9",
        decision: "block",
        artifact_sha256: "c".repeat(64),
        analysis_status: "complete",
      },
    ]);

    expect(bundle.default_action).toBe("deny");
    expect(bundle.enforcement.vscode.settings["extensions.allowed"]).toEqual({
      "*": false,
      "publisher.extension": ["1.1.0", "1.2.0"],
    });
    expect(bundle.entries).toHaveLength(2);
    expect(bundle.entries[0].artifact_sha256).toBe("b".repeat(64));
    expect(bundle.entries[0].capability_contract.observed).toEqual([]);
    expect(bundle.entries[1].capability_contract.requires_explicit_review).toBe(true);
    expect(bundle.entries[1].capability_contract.observed).toContain("agentic");
    expect(bundle.summary.reviewed_or_blocked_releases).toBe(1);
    expect(bundle.policy_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(
      buildExtensionPolicyBundle("team-1", [
        {
          extension_id: "publisher.extension",
          version: "1.2.0",
          decision: "allow",
          artifact_sha256: "A".repeat(64),
          analysis_status: "complete",
        },
      ], "2030-01-01T00:00:00.000Z").policy_hash,
    ).toBe(
      buildExtensionPolicyBundle("team-1", [
        {
          extension_id: "publisher.extension",
          version: "1.2.0",
          decision: "allow",
          artifact_sha256: "A".repeat(64),
          analysis_status: "complete",
        },
      ], "2030-01-02T00:00:00.000Z").policy_hash,
    );
  });

  it("withholds approvals without exact identity or complete analysis", () => {
    const bundle = buildExtensionPolicyBundle("team-1", [
      {
        id: "missing-hash",
        extension_id: "publisher.nohash",
        version: "1.0.0",
        decision: "allow",
        analysis_status: "complete",
      },
      {
        id: "incomplete",
        extension_id: "publisher.incomplete",
        version: "1.0.0",
        decision: "exception",
        artifact_sha256: "d".repeat(64),
        analysis_status: "incomplete",
      },
    ]);

    expect(bundle.entries).toHaveLength(0);
    expect(bundle.enforcement.vscode.settings["extensions.allowed"]).toEqual({ "*": false });
    expect(bundle.unresolved).toHaveLength(2);
    expect(bundle.unresolved.map((item) => item.reason).join(" ")).toContain("SHA-256");
    expect(bundle.unresolved.map((item) => item.reason).join(" ")).toContain("complete analysis");
  });

  it("withholds a decision whose joined scan belongs to another exact release", () => {
    const bundle = buildExtensionPolicyBundle("team-1", [{
      id: "mismatched-scan",
      scan_id: "scan-1",
      extension_id: "publisher.expected",
      version: "1.0.0",
      decision: "allow",
      artifact_sha256: "f".repeat(64),
      analysis_status: "complete",
      artifact_identity_match: false,
    }]);

    expect(bundle.entries).toHaveLength(0);
    expect(bundle.unresolved[0].reason).toContain("same exact extension ID and version");
  });

  it("withholds a same-version approval with an unbound alternate", () => {
    const bundle = buildExtensionPolicyBundle("team-1", [
      {
        id: "stale",
        extension_id: "publisher.extension",
        version: "1.0.0",
        decision: "allow",
        analysis_status: "complete",
      },
      {
        id: "complete",
        scan_id: "scan-1",
        extension_id: "publisher.extension",
        version: "1.0.0",
        decision: "allow",
        artifact_sha256: "e".repeat(64),
        analysis_status: "complete",
      },
    ]);

    expect(bundle.entries).toHaveLength(0);
    expect(bundle.unresolved).toHaveLength(2);
    expect(bundle.unresolved[0].reason).toContain("equivalence is not established");
  });

  it("deduplicates only a nonempty exact matched immutable scan or a complete identity tuple", () => {
    const base = { scan_id: "immutable-scan", extension_id: "publisher.extension", version: "1.0.0", decision: "allow", artifact_sha256: "a".repeat(64), analysis_status: "complete", artifact_identity_match:true };
    expect(buildExtensionPolicyBundle("team-1", [base, { ...base, artifact_sha256: undefined }]).entries).toHaveLength(1);
    expect(buildExtensionPolicyBundle("team-1", [ { ...base, scan_id: undefined }, { ...base, scan_id: undefined, artifact_sha256: undefined } ]).entries).toHaveLength(0);
    const known = { ...base, artifact_identity:{ registry:"vs-marketplace", target_platform:"linux-x64", sha256:base.artifact_sha256 } };
    expect(buildExtensionPolicyBundle("team-1", [known, { ...known, scan_id:"different-scan" }]).entries).toHaveLength(1);
    expect(buildExtensionPolicyBundle("team-1", [known, { ...known, scan_id:"different-scan", artifact_identity_match:false }]).entries).toHaveLength(0);
  });

  it("keeps declared related packages outside a parent approval and flags unresolved children", () => {
    const bundle = buildExtensionPolicyBundle("team-1", [{
      id: "related-release",
      scan_id: "scan-1",
      extension_id: "publisher.parent",
      version: "1.0.0",
      decision: "allow",
      artifact_sha256: "a".repeat(64),
      analysis_status: "complete",
      relationship_inventory: {
        entries: [
          { extension_id: "publisher.scanned", relationship: "extensionPack" },
          { extension_id: "publisher.unresolved", relationship: "extensionDependencies" },
        ],
        resolution: [
          { extension_id: "publisher.scanned", relationship: "extensionPack", status: "scanned", resolved_version: "2.0.0", resolved_artifact_sha256: "b".repeat(64) },
          { extension_id: "publisher.unresolved", relationship: "extensionDependencies", status: "acquisition_failed" },
        ],
      },
    }]);

    expect(bundle.entries).toHaveLength(1);
    expect(bundle.entries[0].relationship_contract).toEqual({
      declared: [
        { extension_id: "publisher.unresolved", relationship: "extensionDependencies", status: "acquisition_failed", resolved_version: null, resolved_artifact_sha256: null },
        { extension_id: "publisher.scanned", relationship: "extensionPack", status: "scanned", resolved_version: "2.0.0", resolved_artifact_sha256: "b".repeat(64) },
      ],
      requires_separate_review: true,
    });
  });
});
