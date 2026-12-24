import { describe, expect, it } from "vitest";
import { buildCandidateManifest, encodeCandidateManifest, manifestDigest, readCandidateManifest } from "./candidate-manifest.mjs";
import { selectCandidateWindow } from "./candidate-discovery.mjs";

const build = "a".repeat(40);
const nextBuild = "b".repeat(40);
function candidate(index, overrides = {}) {
  return { extensionId: `example.extension-${index}`, version: "1.0.0", rank: index + 1, source: "marketplace", ...overrides };
}
function pin(manifest) {
  const content = encodeCandidateManifest(manifest);
  const digest = manifestDigest(content);
  return { content, digest, manifest: readCandidateManifest(content, digest) };
}
describe("pinned candidate planning manifests", () => {
  it("pins exact 10,000 distinct identities across resumable offset windows", () => {
    const { content, digest } = pin(buildCandidateManifest({ scannerBuild: build,
      candidates: Array.from({ length: 10_000 }, (_, index) => candidate(index)),
    }));
    const manifest = readCandidateManifest(content, digest, build);
    const all = [];
    for (let offset = 0; offset < 10_000; offset += 100) {
      all.push(...selectCandidateWindow(manifest.candidates, offset, 100));
    }
    expect(new Set(all.map(item => item.extensionId)).size).toBe(10_000);
    expect(all).toEqual(manifest.candidates);
    // Independent later invocation: same pinned bytes, same final window.
    const resumed = readCandidateManifest(content, digest, build);
    expect(selectCandidateWindow(resumed.candidates, 9900, 100)).toEqual(all.slice(9900));
    expect(manifest.summary.distinct_candidates).toBe(10_000);
  });

  it("rejects digest tampering, wrong scanner builds, duplicates and fake upstream claims", () => {
    const { content, digest } = pin(buildCandidateManifest({ scannerBuild: build, candidates: [candidate(0)] }));
    expect(() => readCandidateManifest(content.replace("1.0.0", "2.0.0"), digest, build)).toThrow(/SHA-256 mismatch/);
    expect(() => readCandidateManifest(content, digest, nextBuild)).toThrow(/build mismatch/);
    expect(() => buildCandidateManifest({ scannerBuild: build, candidates: [candidate(0), candidate(0, { extensionId: "EXAMPLE.extension-0" })] })).toThrow(/duplicate/);
    expect(() => buildCandidateManifest({ scannerBuild: build, candidates: [candidate(0, { source: "d1-catalog", observation: "upstream" })] })).toThrow(/upstream observation/);
  });

  it("prioritizes observed new versions and new IDs without discarding unchanged, cached or older published IDs", () => {
    const previous = pin(buildCandidateManifest({ scannerBuild: build, candidates: [candidate(0), candidate(1), candidate(2), candidate(3)] }));
    const manifest = buildCandidateManifest({ scannerBuild: build, previous: previous.manifest, previousSha: previous.digest, candidates: [
      candidate(0),
      candidate(1, { version: "2.0.0" }),
      candidate(2, { source: "d1-catalog", registry: "vs-marketplace" }),
      candidate(4),
    ] });
    expect(manifest.candidates.map(item => [item.extensionId, item.change])).toEqual([
      ["example.extension-1", "version-changed"],
      ["example.extension-4", "new"],
      ["example.extension-2", "unknown"],
      ["example.extension-0", "unchanged"],
    ]);
    expect(manifest.summary).toMatchObject({ distinct_candidates: 4, upstream_observed: 3, unknown: 1, not_in_current_plan: 1 });
    // One previous plan entry is outside the new candidate list; this does
    // not delete or supersede its existing publication report.
    expect(manifest.previous_sha256).toBe(previous.digest);
  });

  it("flags an exact version under a new scanner build without claiming freshness", () => {
    const previous = pin(buildCandidateManifest({ scannerBuild: build, candidates: [candidate(0)] }));
    const manifest = buildCandidateManifest({ scannerBuild: nextBuild, previous: previous.manifest, previousSha: previous.digest, candidates: [candidate(0)] });
    expect(manifest.candidates[0].change).toBe("build-changed");
    expect(manifest.candidates[0]).not.toHaveProperty("scan_status");
    expect(manifest.candidates[0]).not.toHaveProperty("scanned_at");
  });
});
