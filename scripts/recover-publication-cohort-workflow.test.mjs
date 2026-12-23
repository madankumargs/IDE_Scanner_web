import { runBash } from "./test-bash.mjs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(new URL("../.github/workflows/recover-publication-cohort.yml", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const start = "      - name: Apply pending D1 claim indexes before scanning";
const end = "      - name: Queue the exact active cohort through the validation workflow";
const migration = workflow.slice(workflow.indexOf(start), workflow.indexOf(end))
  .split("        run: |\n")[1]
  .split("\n")
  .map((line) => line.slice(10))
  .join("\n");

function runMigration(output, exitCode = 1) {
  const mock = 'npx() { printf "migration args: %s\\n" "$*" >&2; printf "%s\\n" "$MOCK_D1_ERROR" >&2; return "$MOCK_D1_EXIT_CODE"; }';
  const dir = mkdtempSync(join(tmpdir(), "d1-recovery-test-"));
  const githubOutput = join(dir, "github-output");
  try {
    writeFileSync(githubOutput, "");
    const result = runBash(["-e", "-o", "pipefail", "-c", mock + "\n" + migration], {
      cwd: new URL("../", import.meta.url),
      encoding: "utf8",
      env: { ...process.env, CLOUDFLARE_API_TOKEN: "unused-test-token", GITHUB_OUTPUT: githubOutput, MOCK_D1_ERROR: output, MOCK_D1_EXIT_CODE: String(exitCode) },
    });
    return { ...result, githubOutput: readFileSync(githubOutput, "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("D1 migration failure in publication recovery", { timeout: 30_000 }, () => {
  it("migrates only the database that owns scan claims", () => {
    const result = runMigration("", 0);
    expect(result.status).toBe(0);
    expect(result.stdout.match(/migration args:.*/g)).toEqual([
      "migration args: --yes wrangler@4.136.1 d1 migrations apply abscissa-scan-data --remote",
    ]);
    expect(result.githubOutput).toContain("available=true");
  });

  it("fails visibly when D1 cannot create the index due to database capacity", () => {
    const result = runMigration("Exceeded maximum DB size [code: 7500]");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("D1 storage capacity exceeded for abscissa-scan-data");
    expect(result.stdout).not.toContain("deferring the scan cohort");
    expect(result.githubOutput).not.toContain("available=false");
  });

  it("still defers when D1 explicitly reports the temporary row-read limit", () => {
    const result = runMigration("Free tier daily row reads limit reached [code: 7500]");
    expect(result.status).toBe(0);
    expect(result.githubOutput).toContain("available=false");
    expect(result.stdout).toContain("deferring the scan cohort");
  });

  it("does not defer unclassified errors that share code 7500", () => {
    const result = runMigration("Unclassified request failure [code: 7500]", 75);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("D1 migration failed for abscissa-scan-data");
    expect(result.githubOutput).not.toContain("available=false");
  });
});

describe("publication recovery freshness", () => {
  it("requires an available proof before scheduling either phase", () => {
    expect(workflow).toContain("scripts/select-publication-holdout.mjs");
    expect(workflow.match(/needs.inputs.outputs.available == 'true'/g)).toHaveLength(2);
  });

  it("stages and promotes separately with explicit freshness cutoffs", () => {
    expect(workflow).toContain("activeCohortIsFresh(row");
    expect(workflow).toContain("MIN(r.created_at) AS oldest_scan_at");
    expect(workflow).toContain("steps.cohort.outputs.ready == 'true'");
    expect(workflow).toContain('FRESH_SINCE: ${{ needs.inputs.outputs.queue_since }}');
    expect(workflow.match(/-f fresh_since="\$FRESH_SINCE"/g)).toHaveLength(2);
  });
});
