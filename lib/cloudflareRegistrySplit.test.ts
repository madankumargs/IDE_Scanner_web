import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

const runtime = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => runtime }));
vi.mock("next/cache", () => ({ unstable_cache: (read: unknown) => read }));

import { POST as reconcile } from "@/app/api/cron/reconcile-monitoring/route";
import { getCloudflareAuthorizedScanProduct, getCloudflareScanProduct } from "./cloudflareDeepScan";
import { revealCloudflareTarget } from "./notificationTargetEnvelope";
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

afterEach(() => { runtime.env = {}; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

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

  it("observes the bound upstream release and saves the release event and delivery only in the private scan binding", async () => {
    const db = split();
    const catalog = runtime.env.ABSCISSA_REGISTRY as { prepare(sql: string): unknown };
    const catalogPrepare = vi.spyOn(catalog, "prepare");
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toContain("marketplace.visualstudio.com");
      expect(JSON.parse(String(init?.body)).filters[0].criteria).toContainEqual({ filterType: 7, value: extension });
      return { ok: true, json: async () => ({ results: [{ extensions: [{ publisher: { publisherName: "example" }, extensionName: "extension", versions: [{ version: "3.0.0" }] }] }] }) };
    });
    vi.stubGlobal("fetch", fetcher);
    const state = JSON.stringify({
      watchlist: [{ extension_id: extension, registry: "vs-marketplace", baseline_version: "1.0.0" }],
      channels: [{ id: "fixture-channel", kind: "generic_webhook", target: "https://example.test/webhook", enabled: true }],
    });
    db.prepare("INSERT INTO app_users(id,email,provider_subject,created_at,updated_at) VALUES(?,?,?,?,?)")
      .run("owner", "owner@example.test", "owner", now, now);
    db.prepare("INSERT INTO app_teams(id,name,slug,created_by,created_at) VALUES(?,?,?,?,?)")
      .run("team", "Example", "example", "owner", now);
    db.prepare("INSERT INTO app_team_state VALUES(?,?,?)").run("team", state, now);
    runtime.env.NOTIFICATION_CRON_SECRET = "fixture-cron-secret";
    runtime.env.MONITORING_ENCRYPTION_KEY = "fixture-notification-key";
    const result = await reconcile(new Request("https://example.test/api/cron/reconcile-monitoring", {
      method: "POST",
      headers: { Authorization: "Bearer fixture-cron-secret" },
    }));
    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toMatchObject({ teams_changed: 1, releases_detected: 1 });
    expect(catalogPrepare).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(db.prepare("SELECT state_json FROM app_team_state WHERE team_id='team'").get()?.state_json)))
      .toMatchObject({
        monitoring: { status: "healthy", checked_count: 1 },
        watchlist: [{ baseline_version: "1.0.0", last_observed_version: "3.0.0" }],
        release_events: [{ extension_id: extension, registry: "vs-marketplace", target_version: "3.0.0", state: "release_detected" }],
      });
    const deliveries = db.prepare("SELECT status,payload_json,target FROM app_notification_deliveries WHERE team_id='team'").all();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].status).toBe("pending");
    expect(String(deliveries[0].target)).not.toContain("https://example.test/webhook");
    expect(revealCloudflareTarget(String(deliveries[0].target), "fixture-notification-key")).toBe("https://example.test/webhook");
    expect(JSON.parse(String(deliveries[0].payload_json))).toMatchObject({
      extension_id: extension, registry: "vs-marketplace", baseline_version: "1.0.0", target_version: "3.0.0",
    });
    // The published catalog is still exactly the previous report version;
    // monitoring must neither read it as freshness nor write to it.
    await expect(getCloudflareRegistrySection("catalog")).resolves.toEqual([{ id: extension, latest_version: "2.0.0" }]);
    const next = await reconcile(new Request("https://example.test/api/cron/reconcile-monitoring", {
      method: "POST",
      headers: { Authorization: "Bearer fixture-cron-secret" },
    }));
    await expect(next.json()).resolves.toMatchObject({ releases_detected: 0 });
    expect(db.prepare("SELECT id FROM app_notification_deliveries WHERE team_id='team'").all()).toHaveLength(1);
  });
});
