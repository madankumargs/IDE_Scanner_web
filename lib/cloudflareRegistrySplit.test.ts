import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

const runtime = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => runtime }));
vi.mock("next/cache", () => ({ unstable_cache: (read: unknown) => read }));

import { POST as reconcile } from "@/app/api/cron/reconcile-monitoring/route";
import { getCloudflareAuthorizedScanProduct, getCloudflareScanProduct } from "./cloudflareDeepScan";
import { sessionHash } from "./cloudflarePrivate";
import { getCloudflareRegistrySection } from "./cloudflareRegistry";

type Row = Record<string, unknown>;
type Sqlite = {
  close(): void;
  exec(sql: string): void;
  prepare(sql: string): {
    all(...args: unknown[]): Row[];
    get(...args: unknown[]): Row | undefined;
    run(...args: unknown[]): { changes: number };
  };
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };

function database(migrations: readonly URL[]) {
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  for (const migration of migrations) db.exec(readFileSync(migration, "utf8"));
  const prepare = (sql: string, values: unknown[] = []) => ({
    bind: (...args: unknown[]) => prepare(sql, args),
    all: async () => ({ results: db.prepare(sql).all(...values) }),
    first: async () => db.prepare(sql).get(...values) ?? null,
    run: async () => ({ success: true, meta: db.prepare(sql).run(...values) }),
  });
  return { db, binding: { prepare } };
}

const migrations = new URL("../d1/migrations/", import.meta.url);
const registryMigrations = new URL("../d1/migrations-registry/", import.meta.url);
const now = "2026-12-13T10:00:00.000Z";
const digest = "a".repeat(64);
const extension = "example.extension";

function split() {
  const catalog = database([
    new URL("0001_public_registry.sql", registryMigrations),
    new URL("0002_chunk_public_registry.sql", registryMigrations),
    new URL("0003_atomic_public_registry.sql", registryMigrations),
  ]);
  const scan = database(readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort().map((name) => new URL(name, migrations)));
  runtime.env = { ABSCISSA_REGISTRY: catalog.binding, ABSCISSA_SCAN_DATA: scan.binding };
  catalog.db.prepare("INSERT INTO registry_publications VALUES(?,?,?)").run("catalog", now, now);
  catalog.db.prepare("INSERT INTO registry_publication_state VALUES(?,?,?)").run("active", "catalog", now);
  catalog.db.prepare("INSERT INTO registry_section_chunks_v2 VALUES(?,?,?,?,?)")
    .run("catalog", "catalog", 0, now, JSON.stringify([{ id: extension, latest_version: "2.0.0" }]));
  return scan.db;
}

function seedReports(db: Sqlite) {
  const bundle = JSON.stringify({ extensions: [{ decision: "allow", analysis_status: "complete" }] });
  for (const [id, purpose] of [["public", "public_intelligence"], ["private", "user_request"], ["guest", "guest_trial"]]) {
    db.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,status,scan_purpose,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
      .run(id, extension, "1.0.0", "complete", purpose, now, now);
    db.prepare("INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at) VALUES(?,?,?,?,?,?,?)")
      .run(id, id, extension, "1.0.0", digest, bundle, now);
  }
  db.prepare("INSERT INTO app_users(id,email,provider_subject,created_at,updated_at) VALUES(?,?,?,?,?)")
    .run("owner", "owner@example.test", "owner", now, now);
  db.prepare("INSERT INTO app_scan_job_subscribers VALUES(?,?,?)").run("private", "owner", now);
  db.prepare("INSERT INTO app_guest_scan_access VALUES(?,?,?,?)").run("guest", sessionHash("fixture-token"), "fixture", now);
  db.prepare(`INSERT INTO app_scan_publication_releases(
    id,policy_version,ruleset_version,score_schema_version,scanner_build,expected_reports,report_count_at_activation,
    active,created_at,accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run("release", "policy", "rules", "schema", "b".repeat(40), 1, 1, 1, now, "fixture", "1", digest);
  db.prepare("INSERT INTO app_scan_publication_release_reports VALUES(?,?,?,?,?)").run("release", "public", extension, "1.0.0", digest);
}

afterEach(() => { runtime.env = {}; });

describe("isolated catalog and scan database bindings", () => {
  it("loads exact reports with their existing access rules after the catalog is separated", async () => {
    const db = split();
    seedReports(db);
    const report = (id: string) => getCloudflareScanProduct(extension, "1.0.0", id, true);
    const authorized = (id: string, user?: string, token?: string) =>
      getCloudflareAuthorizedScanProduct(extension, "1.0.0", id, user, token);

    await expect(getCloudflareRegistrySection("catalog")).resolves.toEqual([{ id: extension, latest_version: "2.0.0" }]);
    await expect(report("public")).resolves.toMatchObject({ scan: { id: "public", artifact_sha256: digest } });
    await expect(report("private")).resolves.toBeNull();
    await expect(report("guest")).resolves.toBeNull();
    await expect(authorized("private", "owner")).resolves.toMatchObject({ scan: { id: "private" } });
    await expect(authorized("private", "other-user")).resolves.toBeNull();
    await expect(authorized("guest", undefined, "fixture-token")).resolves.toMatchObject({ scan: { id: "guest" } });
    await expect(authorized("guest", undefined, "incorrect")).resolves.toBeNull();
  });

  it("reconciles watches against the catalog binding and saves the event in the scan binding", async () => {
    const db = split();
    const state = JSON.stringify({ watchlist: [{ extension_id: extension, baseline_version: "1.0.0" }] });
    db.prepare("INSERT INTO app_users(id,email,provider_subject,created_at,updated_at) VALUES(?,?,?,?,?)")
      .run("owner", "owner@example.test", "owner", now, now);
    db.prepare("INSERT INTO app_teams(id,name,slug,created_by,created_at) VALUES(?,?,?,?,?)")
      .run("team", "Example", "example", "owner", now);
    db.prepare("INSERT INTO app_team_state VALUES(?,?,?)").run("team", state, now);
    runtime.env.NOTIFICATION_CRON_SECRET = "fixture-cron-secret";
    const result = await reconcile(new Request("https://example.test/api/cron/reconcile-monitoring", {
      method: "POST",
      headers: { Authorization: "Bearer fixture-cron-secret" },
    }));
    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toMatchObject({ teams_changed: 1, releases_detected: 1 });
    expect(JSON.parse(String(db.prepare("SELECT state_json FROM app_team_state WHERE team_id='team'").get()?.state_json)))
      .toMatchObject({ monitoring: { status: "healthy" }, release_events: [{ target_version: "2.0.0" }] });
  });
});
