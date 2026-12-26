import { existsSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildCandidateManifest, encodeCandidateManifest, manifestDigest, readCandidateManifest } from "./candidate-manifest.mjs";

const script = fileURLToPath(new URL("./queue-cloudflare-candidate-scans.mjs", import.meta.url));
const scannerBuild = "a".repeat(40);
const candidate = { extensionId: "example.fixture", version: "1.0.0", rank: 1, source: "marketplace" };
const plan = () => buildCandidateManifest({ scannerBuild, candidates: [candidate] });

function rejectBeforeTransport(manifest) {
  const directory = mkdtempSync(join(tmpdir(), "candidate-metadata-test-"));
  try {
    const manifestPath = join(directory, "plan.json");
    const tracePath = join(directory, "transport.txt");
    const bytes = encodeCandidateManifest(manifest);
    writeFileSync(manifestPath, bytes);
    const fakeNpx = join(directory, "npx");
    writeFileSync(fakeNpx, '#!/usr/bin/env node\nrequire("node:fs").writeFileSync(process.env.FIXTURE_TRACE, "unexpected D1"); process.exit(9);\n');
    chmodSync(fakeNpx, 0o700);
    // Active-release verification previously made a remote read before pinned
    // manifest validation. Even that read must not occur on unsupported input.
    const child = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      timeout: 15_000,
      env: {
        PATH: directory + delimiter + (process.env.PATH || ""),
        HOME: directory,
        CLOUDFLARE_SCAN_DATABASE: "fixture-db",
        SCANNER_BUILD: scannerBuild,
        REQUIRE_ACTIVE_RELEASE: "true",
        COHORT_LIMIT: "1",
        SCAN_BATCH_LIMIT: "1",
        CANDIDATE_MANIFEST_PATH: manifestPath,
        CANDIDATE_MANIFEST_SHA256: manifestDigest(bytes),
        FIXTURE_TRACE: tracePath,
      },
    });
    expect(child.error).toBeUndefined();
    expect(child.status).not.toBe(0);
    expect(child.stderr).toContain("Unsupported v1");
    expect(existsSync(tracePath)).toBe(false);
    expect(child.stdout).not.toContain("next_candidate_offset");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("candidate manifest v1 identity boundary", () => {
  it("preserves canonical and older optional-field-defaulted manifests", () => {
    const manifest = plan();
    const bytes = encodeCandidateManifest(manifest);
    expect(readCandidateManifest(bytes, manifestDigest(bytes), scannerBuild)).toEqual(manifest);
    delete manifest.candidates[0].registry;
    delete manifest.candidates[0].observation;
    const oldBytes = encodeCandidateManifest(manifest);
    expect(readCandidateManifest(oldBytes, manifestDigest(oldBytes), scannerBuild).candidates[0]).toMatchObject({
      registry: "vs-marketplace", observation: "upstream",
    });
  });

  it.each([
    ["artifact_sha256", "f".repeat(64)],
    ["scan_id", "fixture-scan"],
    ["target_platform", "linux-x64"],
  ])("rejects rather than dropping asserted %s", (field, value) => {
    expect(() => buildCandidateManifest({ scannerBuild, candidates: [{ ...candidate, [field]: value }] })).toThrow(/Unsupported v1 candidate/);
    const manifest = plan();
    manifest.candidates[0][field] = value;
    const bytes = encodeCandidateManifest(manifest);
    expect(() => readCandidateManifest(bytes, manifestDigest(bytes), scannerBuild)).toThrow(/Unsupported v1 candidate/);
    rejectBeforeTransport(manifest);
  });

  it("rejects asserted registry generation even with a matching digest", () => {
    const manifest = { ...plan(), registry_generation: "fixture-generation" };
    const bytes = encodeCandidateManifest(manifest);
    expect(() => readCandidateManifest(bytes, manifestDigest(bytes), scannerBuild)).toThrow(/Unsupported v1 manifest/);
    rejectBeforeTransport(manifest);
  });
});
