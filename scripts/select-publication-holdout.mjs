import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const repository = "preethamak/IDE_Scanner";
const artifactName = "scanner-publication-accuracy-gate";
const buildPattern = /^[0-9a-f]{40}$/;
const runIdPattern = /^[0-9]+$/;

export function trustedHoldout(run, build) {
  return run?.name === "Publication accuracy holdout"
    && run.status === "completed"
    && run.conclusion === "success"
    && ["workflow_run", "push"].includes(run.event)
    && run.head_branch === "main"
    && run.head_repository?.full_name === repository
    && run.head_sha === build
    && runIdPattern.test(String(run.id || ""));
}

export function selectPublicationHoldout({ scannerBuild, holdoutRun, api }) {
  if (Boolean(scannerBuild) !== Boolean(holdoutRun)) {
    throw new Error("Configure both publication holdout overrides or leave both unset.");
  }
  const build = scannerBuild || api(`repos/${repository}/commits/main`).sha;
  if (!buildPattern.test(build) || (holdoutRun && !runIdPattern.test(holdoutRun))) {
    throw new Error("The scanner build or holdout run override is invalid.");
  }
  const runs = holdoutRun
    ? [api(`repos/${repository}/actions/runs/${holdoutRun}`)]
    : (api(`repos/${repository}/actions/workflows/publication-holdout.yml/runs?branch=main&status=success&head_sha=${build}&per_page=10`).workflow_runs || []);
  for (const run of runs) {
    if (!trustedHoldout(run, build)) continue;
    const { artifacts } = api(`repos/${repository}/actions/runs/${run.id}/artifacts?name=${artifactName}`);
    if (artifacts?.filter((artifact) => artifact.name === artifactName && artifact.expired === false).length === 1) {
      return { scanner_build: build, scanner_holdout_run: String(run.id) };
    }
  }
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const api = (path) => JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", timeout: 20_000 }));
  const selection = selectPublicationHoldout({
    scannerBuild: process.env.PUBLICATION_SCANNER_BUILD,
    holdoutRun: process.env.PUBLICATION_SCANNER_HOLDOUT_RUN,
    api,
  });
  process.stdout.write(JSON.stringify(selection));
}
