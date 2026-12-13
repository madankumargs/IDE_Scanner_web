import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { stagingConfig } from "./staging-config.mjs";
import { requireStaging } from "./require-staging.mjs";
import { verifyStaging } from "./verify-staging.mjs";

const settings = {
  STAGING_REGISTRY_ID: "11111111-1111-4111-8111-111111111111",
  STAGING_SCAN_DATA_ID: "22222222-2222-4222-8222-222222222222",
  STAGING_GITHUB_CLIENT_ID: "fixture",
  STAGING_ADMIN_USER_IDS: "github:100",
  GITHUB_SHA: "a".repeat(40),
};
const prod = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync("wrangler.jsonc","utf8")).config;
afterEach(() => vi.unstubAllEnvs());

describe("testui deployment", () => {
  it("keeps production owners in Cloudflare and staging owners in the test environment", () => {
    expect(prod.keep_vars).toBe(true);
    expect(prod.vars).not.toHaveProperty("ABSCISSA_ADMIN_USER_IDS");
    const stage = stagingConfig(settings);
    expect(stage.keep_vars).toBeUndefined();
    expect(stage.vars.ABSCISSA_ADMIN_USER_IDS).toBe(settings.STAGING_ADMIN_USER_IDS);
  });
  it("isolates the staging website and admin data", () => {
    const config = stagingConfig(settings);
    expect(config.routes).toEqual([{ pattern: "testui.abscissa.dev", custom_domain: true }]);
    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
    expect(config.services).toEqual([{ binding: "WORKER_SELF_REFERENCE", service: config.name }]);
    expect(config.name).not.toBe(prod.name);
    expect(config.triggers).toBeUndefined();
    expect(config.send_email).toBeUndefined();
    expect(config.vars.NEXT_PUBLIC_SUPABASE_URL).toBeUndefined();
    expect(config.d1_databases.map(db => db.database_id)).toEqual([settings.STAGING_REGISTRY_ID, settings.STAGING_SCAN_DATA_ID]);
  });
  it("rejects missing, shared or live resources", () => {
    for (const id of ["",settings.STAGING_SCAN_DATA_ID,...prod.d1_databases.map(d=>d.database_id)]) {
      expect(() => stagingConfig({...settings, STAGING_REGISTRY_ID:id})).toThrow();
    }
    expect(() => stagingConfig({...settings,STAGING_GITHUB_CLIENT_ID:prod.vars.GITHUB_OAUTH_CLIENT_ID})).toThrow();
  });
  it("checks staging before both production workflows", () => {
    for (const file of ["cloudflare-deploy", "cloudflare-code-deploy"]) {
      const workflow = readFileSync(".github/workflows/" + file + ".yml", "utf8");
      expect(workflow).toContain("github.ref == 'refs/heads/main'");
      expect(workflow).toContain("environment: production");
      expect(workflow).toContain("node scripts/require-staging.mjs");
      expect(workflow.indexOf("node scripts/require-staging.mjs")).toBeLessThan(workflow.indexOf("CLOUDFLARE_API_TOKEN"));
    }
  });
  it("accepts identical merged contents but rejects untested edits, old runs and wrong branches", () => {
    vi.stubEnv("GITHUB_REF","refs/heads/main");
    vi.stubEnv("GITHUB_SHA","main-sha");
    const run = {id: 1, head_branch:"staging", head_sha:"test-sha", status:"completed", conclusion:"success"};
    const deploy = (tree, runs) => requireStaging(path => ({
      "commits/main": {sha:"main-sha",commit:{tree:{sha:"tested"}}},
      "commits/staging": {sha:"test-sha",commit:{tree:{sha:tree}}},
    }[path] || {workflow_runs:runs}));
    expect(() => deploy("tested", [run])).not.toThrow();
    expect(() => deploy("different", [run])).toThrow();
    for (const patch of [{head_sha:"old"}, {head_branch:"main"}, {conclusion:"failure"}, {status:"in_progress"}]) {
      expect(() => deploy("tested", [{...run,...patch}])).toThrow();
    }
    expect(() => deploy("tested", [])).toThrow();
    vi.stubEnv("GITHUB_REF","refs/heads/staging");
    expect(() => deploy("tested", [run])).toThrow();
  });
  it("requires private staging and an admin login on the same host", async () => {
    const env = {...settings, CF_ACCESS_CLIENT_ID:"fixture", CF_ACCESS_CLIENT_SECRET:"fixture"};
    const check = (account,guest=403) => verifyStaging(env,async(url,options)=>{
      expect(options.redirect).toBe("manual");
      if (!options.headers["CF-Access-Client-Id"]) return new Response(null,{status:guest});
      const headers = {"X-Robots-Tag":"noindex","X-Abscissa-Revision":settings.GITHUB_SHA,"Content-Type":"text/html"};
      const path = new URL(url).pathname;
      if (path==="/admin") return new Response(null,{status:307,headers:{...headers,Location:account}});
      if (path==="/sitemap.xml") return new Response(null,{status:404,headers});
      return new Response(path==="/robots.txt"?"User-agent: *\nDisallow: /":"STAGING",{headers});
    });
    const account="/account?next=%2Fadmin";
    await expect(check(account)).resolves.toBeUndefined();
    await expect(check("https://abscissa.dev"+account)).rejects.toThrow();
    await expect(check(account,200)).rejects.toThrow();
  });
});
