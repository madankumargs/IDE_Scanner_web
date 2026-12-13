import { execFileSync } from "node:child_process";

// A merge or squash commit may have another SHA. Compare all tracked files.
export function requireStaging(api) {
  const stage = api("commits/staging");
  const main = api("commits/main");
  if (!main.sha || main.sha !== process.env.GITHUB_SHA || process.env.GITHUB_REF !== "refs/heads/main") {
    throw new Error("Only the current main commit may deploy");
  }
  if (!stage.sha || !stage.commit.tree.sha || stage.commit.tree.sha !== main.commit.tree.sha) {
    throw new Error("The contents of main differ from staging. Test the final changes on staging first.");
  }
  const endpoint = "actions/workflows/staging.yml/runs?branch=staging&per_page=1";
  const run = api(endpoint).workflow_runs[0];
  if (!run || run.head_branch !== "staging" || run.head_sha !== stage.sha ||
      run.status !== "completed" || run.conclusion !== "success") {
    throw new Error("The latest staging deployment must pass before production.");
  }
  console.log("Verified staging run " + run.id + " for tree " + stage.commit.tree.sha);
}
if (import.meta.main) {
  requireStaging(path => JSON.parse(execFileSync("gh", ["api", "repos/" + process.env.GITHUB_REPOSITORY + "/" + path], { encoding: "utf8" })));
}
