import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildCandidateManifest, encodeCandidateManifest, manifestDigest } from "./candidate-manifest.mjs";

const script = fileURLToPath(new URL("./queue-cloudflare-candidate-scans.mjs", import.meta.url));
const scannerBuild = "a".repeat(40);

function runQueue(providerError) {
  const directory = mkdtempSync(join(tmpdir(), "candidate-readback-test-"));
  try {
    const manifest = encodeCandidateManifest(buildCandidateManifest({
      scannerBuild,
      candidates: [{ extensionId: "example.fixture", version: "1.0.0", rank: 1, source: "marketplace" }],
    }));
    const planPath = join(directory, "plan.json");
    const tracePath = join(directory, "trace.txt");
    writeFileSync(planPath, manifest);
    const fakeNpx = join(directory, "npx");
    // Only two masked D1 calls are expected: one successful staged INSERT
    // import, followed by its read-back. No credentials or real CLI access.
    writeFileSync(fakeNpx, `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.slice(0, 4).join(" ") !== "wrangler d1 execute fixture-db") process.exit(9);
if (args.includes("--file")) {
  if (!fs.readFileSync(args[args.indexOf("--file") + 1], "utf8").includes("INSERT INTO app_scan_jobs")) process.exit(9);
  fs.appendFileSync(process.env.FIXTURE_TRACE, "write\\n");
} else if (args.includes("--command")) {
  if (!args[args.indexOf("--command") + 1].includes("SELECT extension_id,version")) process.exit(9);
  fs.appendFileSync(process.env.FIXTURE_TRACE, "read\\n");
  if (process.env.FIXTURE_ERROR) {
    console.error(process.env.FIXTURE_ERROR);
    process.exit(1);
  }
  console.log(JSON.stringify([{ results: [{ extension_id: "example.fixture", version: "1.0.0" }] }]));
} else process.exit(9);
`);
    chmodSync(fakeNpx, 0o700);
    const child = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      timeout: 15_000,
      env: {
        PATH: directory + delimiter + (process.env.PATH || ""),
        HOME: directory,
        CLOUDFLARE_SCAN_DATABASE: "fixture-db",
        SCANNER_BUILD: scannerBuild,
        COHORT_LIMIT: "1",
        SCAN_BATCH_LIMIT: "1",
        CANDIDATE_MANIFEST_PATH: planPath,
        CANDIDATE_MANIFEST_SHA256: manifestDigest(manifest),
        FIXTURE_TRACE: tracePath,
        FIXTURE_ERROR: providerError,
      },
    });
    expect(child.error).toBeUndefined();
    expect(readFileSync(tracePath, "utf8")).toBe("write\nread\n");
    return child;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("candidate queue actual read-back", () => {
  it("advances only on successful read-back", () => {
    const result = runQueue("");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      verification: "passed", next_candidate_offset: 1, reached_manifest_end: true,
    });
  });

  it.each(["D1_ERROR: daily row read limit; code: 7500", "Free tier daily row reads exceeded"])(
    "leaves offset unchanged for explicit read quota: %s", message => {
      const result = runQueue(message);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        verification: "skipped-d1-daily-row-read-limit", next_candidate_offset: 0, reached_manifest_end: false,
      });
    },
  );

  it.each([
    "D1_ERROR: code: 7500",
    "D1_ERROR: exceeded maximum database size; code: 7500",
    "D1_ERROR: SQLITE_FULL; code: 7500",
    "D1_ERROR: daily row write limit; code: 7500",
    "D1_ERROR: daily row read limit; SQLITE_FULL; code: 7500",
    "D1_ERROR: service unavailable",
  ])("fails instead of reporting deferred read quota: %s", message => {
    const result = runQueue(message);
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("skipped-d1-daily-row-read-limit");
    expect(result.stdout).not.toContain("next_candidate_offset");
  });
});
