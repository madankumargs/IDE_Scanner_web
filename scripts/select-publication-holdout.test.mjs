import { expect, it } from "vitest";
import { selectPublicationHoldout } from "./select-publication-holdout.mjs";

const build = "a".repeat(40);
const run = { id: 4, name: "Publication accuracy holdout", event: "workflow_run", status: "completed",
  conclusion: "success", head_branch: "main", head_sha: build,
  head_repository: { full_name: "preethamak/IDE_Scanner" } };
const artifact = { name: "scanner-publication-accuracy-gate", expired: false };

it("chooses a retained artifact for the current main build and skips invalid provenance", () => {
  const paths = [];
  const api = (path) => {
    paths.push(path);
    if (path.endsWith("commits/main")) return { sha: build };
    if (path.includes("/workflows/")) return { workflow_runs: [
      { ...run, id: 1, event: "workflow_dispatch" },
      { ...run, id: 2, head_sha: "b".repeat(40) },
      { ...run, id: 3 }, run,
    ] };
    return { artifacts: [path.includes("/runs/3/") ? { ...artifact, expired: true } : artifact] };
  };
  expect(selectPublicationHoldout({ api })).toEqual({ scanner_build: build, scanner_holdout_run: "4" });
  expect(paths.some((path) => path.includes("/runs/1/"))).toBe(false);
  expect(paths.some((path) => path.includes("/runs/2/"))).toBe(false);
});

it("fails closed for incomplete overrides or missing and duplicate artifacts", () => {
  expect(() => selectPublicationHoldout({ scannerBuild: build })).toThrow("both");
  for (const artifacts of [[], [artifact, artifact]]) {
    const api = (path) => path.includes("/artifacts") ? { artifacts } : run;
    expect(selectPublicationHoldout({ scannerBuild: build, holdoutRun: "4", api })).toBeNull();
  }
});
