import { runBash } from "./test-bash.mjs";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const source = "00dc29ae-0815-4393-a915-d0cc07b36556";
const target = "e2b2d9a3-d359-43bd-92e9-6b882a1f3c37";
const unexpected = "00000000-0000-0000-0000-000000000000";
const fixtures = `
# Native Windows jq needs binary output to keep CR out of shell variables.
${process.platform === "win32" ? 'jq() { command jq -b "$@"; }' : ""}
curl() {
  case "${"$"}{!#}" in
    */deployments) printf '%s' '{"success":true,"result":{"deployments":[{"versions":[{"percentage":100,"version_id":"12345678-aaaa-bbbb-cccc-123456789012"}]}]}}' ;;
    */versions/*) printf '%s' "$VERSION_RESPONSE" ;;
    *) return 1 ;;
  esac
}
node() {
  case "${"$"}{1:-}" in
    scripts/export-cloudflare-registry-snapshot.mjs)
      test "$2" = --out || return 1
      if [[ "$CLOUDFLARE_REGISTRY_DATABASE" == ABSCISSA_LEGACY_SCAN_DATA || -f "$WROTE" ]]; then
        printf 'live public catalog' > "$3"
      else
        printf 'staged public catalog' > "$3"
      fi
      ;;
    scripts/import-public-registry-d1.mjs)
      mkdir -p "$4"
      printf 'public import' > "$4/part-0000.sql"
      ;;
    *) command node "$@" ;;
  esac
}
npx() {
  test "$1 $2 $3 $4 $5 $6" = "wrangler d1 execute ABSCISSA_REGISTRY --remote --file" || return 1
  printf 'wrote only the staging database\\n' > "$WROTE"
}
source scripts/prepare-public-catalog-cutover.sh "$MODE"
`;

function run(liveDatabase, mode = "") {
  const dir = mkdtempSync(join(tmpdir(), "catalog-reconcile-"));
  const output = join(dir, "output");
  const wrote = join(dir, "wrote");
  writeFileSync(output, "");
  try {
    const result = runBash(["-c", fixtures], {
      cwd: new URL("../", import.meta.url),
      encoding: "utf8",
      env: {
        ...process.env, MODE: mode, WROTE: wrote, GITHUB_OUTPUT: output,
        CLOUDFLARE_ACCOUNT_ID: "fixture-account", CLOUDFLARE_API_TOKEN: "fixture-token",
        VERSION_RESPONSE: JSON.stringify({
          success: true,
          result: { resources: { bindings: [{ type: "d1", name: "ABSCISSA_REGISTRY", database_id: liveDatabase }] } },
        }),
      },
    });
    return { ...result, output: readFileSync(output, "utf8"), wrote: existsSync(wrote) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("automatic catalog cutover reconciliation", { timeout: 30_000 }, () => {
  it("refreshes the stale isolated copy only while the legacy database is live", () => {
    const result = run(source);
    expect(result.status, result.stderr).toBe(0);
    expect(result.output).toBe("cutover=true\n");
    expect(result.wrote).toBe(true);
  });

  it("leaves the isolated catalog alone once it is serving production", () => {
    const result = run(target);
    expect(result.status, result.stderr).toBe(0);
    expect(result.output).toBe("");
    expect(result.wrote).toBe(false);
  });

  it("refuses to refresh when production uses an unexpected database", () => {
    const result = run(unexpected);
    expect(result.status).toBe(1);
    expect(result.wrote).toBe(false);
  });

  it("blocks code-only deploy while the legacy database is active", () => {
    const result = run(source, "--require-live-target");
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).toContain("Run the standard Cloudflare deployment");
    expect(result.wrote).toBe(false);
  });
});
