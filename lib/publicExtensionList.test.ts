import { describe, expect, it, vi } from "vitest";
import { mapPublicLookups, parsePublicExtensionList } from "./publicExtensionList";
import { assessPublicExtensionList } from "./publicExtensionResults";
import type { GateResult } from "./gateLookup";

function gate(extension: string, version: string): GateResult {
  return {
    extension, version, verdict: "pass", decision: "allow", severity: "high",
    public_outcome: "clear", coverage_percent: 100, reason: "Published analysis allows this release.",
    report: `/extensions/${extension}/versions/${version}/scans/scan-1`, scan_id: "scan-1",
    checked: { extension_id: extension.toLowerCase(), version, scanned_at: "2026-01-01T00:00:00Z",
      registry: "vs-marketplace", target_platform: "universal", artifact_sha256: "a".repeat(64) },
    relationship_review: { declared: 0, scanned: 0, required: false },
  };
}

describe("public extension list", () => {
  it("preserves line numbers, exact versions and duplicates across newline styles", () => {
    const entries = parsePublicExtensionList("  Publisher.Name@1.2.3\r\n\r\nPublisher.Name@1.2.3\rbroken\n");
    expect(entries.map(entry => [entry.line, Boolean(entry.error)])).toEqual([[1, false], [3, false], [4, true]]);
    expect(entries[0]).toMatchObject({ extension: "Publisher.Name", version: "1.2.3" });
  });
  it("counts lines before deduplication and rejects invalid versions", () => {
    expect(parsePublicExtensionList(Array(30).fill("a.b@1.0").join("\n") + "\n")).toHaveLength(30);
    expect(() => parsePublicExtensionList(Array(31).fill("a.b@1.0").join("\n"))).toThrow(RangeError);
    expect(parsePublicExtensionList("a.b@latest\na.b@1@2\na.b\na.b@1.0+build").map(x => !!x.error))
      .toEqual([true, true, true, false]);
    expect(parsePublicExtensionList("  \n")).toEqual([]);
  });
  it("limits in-flight work to four and preserves ordering", async () => {
    let active = 0, peak = 0;
    const values = Array.from({ length: 30 }, (_, i) => i);
    const result = await mapPublicLookups(values, async n => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 1));
      active--;
      return n * 2;
    });
    expect(peak).toBe(4);
    expect(result).toEqual(values.map(n => n * 2));
  });
  it("deduplicates case-insensitively, retains versions and isolates failures", async () => {
    const lookup = vi.fn(async ({ extension, version }: { extension: string; version: string }) => {
      if (version === "2.0") throw new Error("private backend details");
      return gate(extension, version);
    });
    const result = await assessPublicExtensionList(
      parsePublicExtensionList("Publisher.Name@1.0\npublisher.name@1.0\npublisher.name@2.0\nbroken"), lookup,
    );
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(result.map(x => x.status)).toEqual(["pass", "pass", "unavailable", "invalid"]);
    expect(result[1]).toMatchObject({ extension: "publisher.name", canonicalExtension: "publisher.name", version: "1.0" });
    expect(JSON.stringify(result)).not.toMatch(/coverage_percent|severity|private backend details/);
  });
  it("keeps unreviewed distinct from a failure and rejects non-report URLs", async () => {
    const result = await assessPublicExtensionList(parsePublicExtensionList("a.b@1.0"), async () => ({
      ...gate("a.b", "1.0"), verdict: "unreviewed", report: "https://example.org/private",
    }));
    expect(result[0]).toMatchObject({ status: "unreviewed", report: null });
  });
  it("labels historical analysis separately without approving the requested version", async () => {
    const result = await assessPublicExtensionList(parsePublicExtensionList("a.b@2.0"), async () => ({
      ...gate("a.b", "2.0"), verdict: "unreviewed", report: null,
      last_analyzed: {
        scan_id: "old", version: "1.0", decision: null, stored_decision: "allow", registry: "vs-marketplace", target_platform: "linux-x64", artifact_sha256: "a".repeat(64), scanned_at: "2026-01-01T00:00:00Z",
        report: "/extensions/a.b/versions/1.0/scans/old", applies_to_requested_version: false,
        notice_state: null, assessment_current: false,
      },
    }));
    expect(result[0]).toMatchObject({
      status: "unreviewed", report: null,
      lastAnalyzed: { version: "1.0", scannedAt: "2026-01-01T00:00:00Z", report: "/extensions/a.b/versions/1.0/scans/old" },
    });
    expect(result[0].lastAnalyzed).not.toHaveProperty("decision");
  });
  it("fails closed when the gate returns a different exact release", async () => {
    const result = await assessPublicExtensionList(parsePublicExtensionList("a.b@2.0"), async () => gate("a.b", "1.0"));
    expect(result[0].status).toBe("unavailable");
  });
  it("labels each provider's exact artifact without asserting installation approval", async () => {
    const base = gate("a.b", "1.0");
    const other = { ...base, checked: { ...base.checked, registry: "openvsx", target_platform: "linux-x64", artifact_sha256: "b".repeat(64) } };
    const [market, ovsx] = await Promise.all([base, other].map(value =>
      assessPublicExtensionList(parsePublicExtensionList("a.b@1.0"), async () => value)));
    expect(market[0].artifact).toEqual({ registry: "vs-marketplace", targetPlatform: "universal", sha256: "a".repeat(64) });
    expect(ovsx[0].artifact).toEqual({ registry: "openvsx", targetPlatform: "linux-x64", sha256: "b".repeat(64) });
    expect(ovsx[0].reason).toContain("Verify the provider, platform and digest");
  });
  it("rejects missing or unrecognized artifact identity", async () => {
    const base = gate("a.b", "1.0");
    for (const field of ["registry", "target_platform", "artifact_sha256"]) {
      const checked = { ...base.checked, [field]: undefined };
      const result = await assessPublicExtensionList(parsePublicExtensionList("a.b@1.0"), async () => ({ ...base, checked }));
      expect(result[0].status).toBe("unavailable");
      expect(result[0].artifact).toBeUndefined();
    }
  });
});
