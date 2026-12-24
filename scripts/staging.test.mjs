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
    expect(stage.vars.STAGING_REVIEWER_GITHUB_IDS).toBe("");
    expect(prod.vars).not.toHaveProperty("STAGING_REVIEWER_GITHUB_IDS");
  });
  it("isolates the staging website and admin data", () => {
    const config = stagingConfig(settings);
    expect(config.vars.NEXT_PUBLIC_SITE_URL).toBe("https://testui.abscissa.dev");
    expect(config.routes).toBeUndefined();
    expect(config.route).toBeUndefined();
    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
    expect(config.services).toEqual([{ binding: "WORKER_SELF_REFERENCE", service: config.name }]);
    expect(config.name).not.toBe(prod.name);
    expect(config.triggers).toBeUndefined();
    expect(config.send_email).toBeUndefined();
    expect(config.vars.NEXT_PUBLIC_SUPABASE_URL).toBeUndefined();
    expect(config.d1_databases.slice(0, 2).map(db => db.database_id)).toEqual([settings.STAGING_REGISTRY_ID, settings.STAGING_SCAN_DATA_ID]);
    const agentDb = config.d1_databases.find(db => db.binding === "ABSCISSA_AGENT_DATA");
    expect(agentDb).toMatchObject({ database_name: "abscissa-agent-staging", migrations_dir: "d1/migrations-agent" });
    expect(config.d1_databases).toHaveLength(3);
    expect(config.vars).not.toHaveProperty("AGENT_ENABLED");
    expect(() => stagingConfig({ ...settings, STAGING_SCAN_DATA_ID: agentDb.database_id })).toThrow("Separate staging");
  });
  it("deploys only the named staging Worker without database or routing credentials", () => {
    const workflow = readFileSync(".github/workflows/staging.yml", "utf8");
    expect(stagingConfig(settings).name).toBe("abscissa-web-staging");
    expect(workflow).not.toMatch(/wrangler (d1|triggers|domains|routes)\b/);
    expect(workflow).toContain("wrangler deploy --config wrangler.staging.json --secrets-file");
    expect(workflow.match(/secrets\.[A-Z_]+/g)?.sort()).toEqual([
      "secrets.STAGING_CLOUDFLARE_API_TOKEN", "secrets.STAGING_GITHUB_CLIENT_SECRET",
    ]);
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
  it("protects all static assets and requires one GitHub owner", () => {
    expect(stagingConfig(settings).assets.run_worker_first).toBe(true);
    for (const id of ["github:100,github:200", "google:100", "github:me", ""]) {
      expect(() => stagingConfig({...settings, STAGING_ADMIN_USER_IDS:id})).toThrow();
    }
  });
  it("waits only for an older, private staging revision and bounds the wait", async () => {
    const old = (status = 401, robots = "noindex") => new Response("Private staging", {
      status, headers: {"X-Abscissa-Revision":"b".repeat(40), "X-Robots-Tag":robots, "Cache-Control":"private, no-store"},
    });
    const wait = vi.fn(async () => {});
    await expect(verifyStaging(settings, async () => old(200), wait)).rejects.toThrow("Missing staging sign-in");
    await expect(verifyStaging(settings, async () => old(401, "index"), wait)).rejects.toThrow("privacy headers");
    expect(wait).not.toHaveBeenCalled();
    await expect(verifyStaging(settings, async () => old(), wait)).rejects.toThrow("Wrong staging revision");
    expect(wait).toHaveBeenCalledTimes(12);
  });
  it("keeps agent sign-in and account routes inside the staging gate", async () => {
    const protectedPaths = ["/auth/agent/status", "/auth/agent/start", "/auth/agent/callback", "/workspace"];
    for (const exposed of protectedPaths) {
      await expect(verifyStaging(settings, async url => new Response("Private staging", {
        status: new URL(url).pathname === exposed ? 200 : 401,
        headers: { "X-Abscissa-Revision": settings.GITHUB_SHA, "X-Robots-Tag": "noindex", "Cache-Control": "private, no-store" },
      }))).rejects.toThrow("Missing staging sign-in at " + exposed);
    }
  });
  it("checks the signed-out gate and the staging-only callback", async () => {
    const check = (callback,guest=401,stalePath=null) => verifyStaging(settings,async(url,options)=>{
      expect(options.redirect).toBe("manual");
      const headers = {"X-Robots-Tag":"noindex","X-Abscissa-Revision":settings.GITHUB_SHA,"Cache-Control":"private, no-store"};
      const path = new URL(url).pathname;
      if (path === stalePath) {
        headers["X-Abscissa-Revision"] = "b".repeat(40);
        stalePath = null;
      }
      if (path==="/api/auth/github") return new Response(null,{status:307,headers:{...headers,Location:"https://github.com/login/oauth/authorize?client_id=fixture&redirect_uri="+encodeURIComponent(callback)}});
      if (path==="/sitemap.xml") return new Response(null,{status:404,headers});
      if (path==="/robots.txt") return new Response("User-agent: *\nAllow: /\n\nUser-agent: Googlebot\nUser-agent: Bingbot\nDisallow: /\n\nUser-agent: *\nDisallow: /",{headers});
      return new Response("Private staging",{status:guest,headers});
    },async () => {});
    const callback="https://testui.abscissa.dev/api/auth/callback/github";
    await expect(check(callback)).resolves.toBeUndefined();
    for (const path of ["/", "/robots.txt", "/sitemap.xml", "/api/auth/github"]) {
      await expect(check(callback, 401, path)).resolves.toBeUndefined();
    }
    await expect(check(callback.replace("testui.",""), 401, "/api/auth/github")).rejects.toThrow("Incorrect staging");
    await expect(check(callback.replace("testui.",""))).rejects.toThrow();
    await expect(check(callback,200)).rejects.toThrow();
  });
});

it("configures reviewer subjects separately, never app-admin privileges; malformed config fails closed", () => {
  const config = stagingConfig({ ...settings, STAGING_REVIEWER_GITHUB_IDS: "200, 300,200" });
  expect(config.vars.ABSCISSA_ADMIN_USER_IDS).toBe("github:100");
  expect(config.vars.STAGING_REVIEWER_GITHUB_IDS).toBe("200,300");
  expect(stagingConfig({ ...settings, STAGING_REVIEWER_GITHUB_IDS: "" }).vars.STAGING_REVIEWER_GITHUB_IDS).toBe("");
  for (const malformed of ["200,", "200,username", "github:200", "001", "0", Array.from({length:21},(_,i)=>String(i+200)).join(",")]) {
    expect(() => stagingConfig({ ...settings, STAGING_REVIEWER_GITHUB_IDS: malformed })).toThrow();
  }
});
