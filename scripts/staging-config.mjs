import { readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";
import { stagingGithubSubjects } from "../lib/stagingGithubIds.mjs";

const source = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", source);
if (parsed.error) throw new Error("Could not read production binding metadata");
const production = parsed.config;
const name = "abscissa-web-staging";
const host = "testui.abscissa.dev";
// Staging-only D1 binding metadata. Deployment credentials stay in GitHub.
const agentData = "f021b3d9-b049-4458-8a39-6f132a83a893";

// Explicit allowlist. Do not copy production vars, jobs, mail or service bindings.
export function stagingConfig(input) {
  const { STAGING_REGISTRY_ID: registry, STAGING_SCAN_DATA_ID: data,
    STAGING_ADMIN_USER_IDS: admins, STAGING_REVIEWER_GITHUB_IDS: reviewers = "", STAGING_GITHUB_CLIENT_ID: client, GITHUB_SHA: revision } = input;
  const ids = [registry, data, agentData];
  if (!ids.every(id => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))) {
    throw new Error("Configure the staging D1 database IDs");
  }
  const blocked = production.d1_databases.map(db => db.database_id.toLowerCase());
  if (new Set(ids.map(id => id.toLowerCase())).size !== ids.length || ids.some(id => blocked.includes(id.toLowerCase()))) {
    throw new Error("Separate staging D1 databases are required");
  }
  const owner = typeof admins === "string" ? admins.trim() : "";
  const subjects = stagingGithubSubjects(owner, reviewers);
  if (!subjects || !client?.trim() || client.trim() === production.vars.GITHUB_OAUTH_CLIENT_ID) {
    throw new Error("Set staging administrators and a separate GitHub OAuth app");
  }
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error("Expected a Git revision");
  return {
    name, main: "staging-worker.ts",
    compatibility_date: production.compatibility_date,
    compatibility_flags: production.compatibility_flags,
    workers_dev: false, preview_urls: false,
    // Cloudflare manages the existing custom domain outside this deployment.
    assets: { directory: ".open-next/assets", binding: "ASSETS", run_worker_first: true },
    services: [{ binding: "WORKER_SELF_REFERENCE", service: name }],
    d1_databases: [
      { binding: "ABSCISSA_REGISTRY", database_name: "abscissa-registry-staging", database_id: registry, migrations_dir: "d1/migrations-registry" },
      { binding: "ABSCISSA_SCAN_DATA", database_name: "abscissa-scan-data-staging", database_id: data, migrations_dir: "d1/migrations" },
      { binding: "ABSCISSA_AGENT_DATA", database_name: "abscissa-agent-staging", database_id: agentData, migrations_dir: "d1/migrations-agent" },
    ],
    vars: {
      NEXT_PUBLIC_SITE_URL: "https://" + host,
      ABSCISSA_ADMIN_USER_IDS: owner,
      STAGING_REVIEWER_GITHUB_IDS: subjects.slice(1).join(","),
      ABSCISSA_ANALYTICS_ENABLED: "false",
      GITHUB_OAUTH_CLIENT_ID: client.trim(),
      STAGING_REVISION: revision,
    },
  };
}

if (import.meta.main) {
  writeFileSync("wrangler.staging.json", JSON.stringify(stagingConfig(process.env), null, 2) + "\n");
}
