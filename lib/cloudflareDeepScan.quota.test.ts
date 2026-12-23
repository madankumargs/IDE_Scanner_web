import { describe, expect, it, vi } from "vitest";
import {
  cloudflareReleaseBuildIsCurrent, enqueueCloudflareCanonicalJobs, queueCloudflareDeepScan, reusableCloudflareScanId,
} from "./cloudflareDeepScan";
import type { AppAuthUser } from "./cloudflarePrivate";
import { testDatabase } from "./multiScan/testDatabase";

const runtime = vi.hoisted(() => ({ env: { ABSCISSA_SCAN_DATA: {} as unknown, GITHUB_ACTIONS_TOKEN: "test" } }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => runtime }));
vi.mock("./cloudflareRegistry", () => ({
  getCloudflareRegistryCatalogExtension: async () => null,
  getCloudflareRegistryProduct: async (id: string) => ({ extension: { id } }),
}));
vi.mock("./marketplace", () => ({ resolveMarketplaceExtension: async () => null, deepScanSupportError: () => null }));
vi.mock("./cloudflareGithubDispatch", () => ({ dispatchGithubDeepScan: async () => new Response(null, { status: 204 }) }));

const account: AppAuthUser = {
  id: "alice", email: "alice@example.test", display_name: "Alice", provider: "github", provider_subject: "alice",
  user_metadata: {}, app_metadata: { provider: "github" },
};

function queue(extension: string, purpose: "user_request" | "team_badge" = "user_request") {
  return queueCloudflareDeepScan(extension, "1.0", new Request("https://example.test"), account, true, purpose);
}

function setup(migrated = true) {
  const { db, binding } = testDatabase();
  runtime.env.ABSCISSA_SCAN_DATA = binding;
  const now = new Date().toISOString();
  const job = db.prepare(`INSERT INTO app_scan_jobs(id,extension_id,version,status,requested_by,created_at,updated_at)
    VALUES(?, 'example.ext', '1.0', 'complete', ?, ?, ?)`);
  for (let n = 1; n <= 9; n++) job.all("single" + n, account.id, now, now);
  job.all("expired", account.id, "2000-01-01T00:00:00Z", now);
  job.all("guest", null, now, now);
  job.all("other", "bob", now, now);
  if (migrated) {
    db.prepare(`INSERT INTO app_scan_batches(id,user_id,idempotency_key,request_hash,total_items,created_at,updated_at)
      VALUES('batch',?,'key','hash',1,?,?)`).all(account.id, now, now);
    db.exec(`INSERT INTO app_scan_batch_items(id,batch_id,extension_id,version,registry,position)
      VALUES('item','batch','example.ext','1.0','vs-marketplace',1)`);
  } else {
    db.exec("DROP TABLE app_scan_batch_attempts");
  }
  return { db, now, job, binding };
}

describe("single-scan quota with multi-scanning", () => {
  it("excludes batch-created jobs and retries while retaining the ten-scan limit even with batch submissions disabled", async () => {
    const { db, now, job } = setup();
    for (const n of [1, 2]) {
      job.all("batch" + n, account.id, now, now);
      db.prepare(`INSERT INTO app_scan_batch_attempts(id,batch_item_id,attempt_number,scan_job_id,creates_job,created_at)
        VALUES(?,'item',?,?,1,?)`).all("attempt" + n, n, "batch" + n, now);
    }
    await expect(queue("example.tenth")).resolves.toMatchObject({ status: "queued" });
    await expect(queue("example.eleventh")).rejects.toThrow("Daily Deep Scan limit reached");
  });

  it("keeps an existing single in the quota when a batch joins its job", async () => {
    const { db, now } = setup();
    db.prepare(`INSERT INTO app_scan_batch_attempts(id,batch_item_id,attempt_number,scan_job_id,creates_job,created_at)
      VALUES('attempt','item',1,'single1',0,?)`).all(now);
    await expect(queue("example.badge", "team_badge")).resolves.toMatchObject({ status: "queued" });
    await expect(queue("example.eleventh")).rejects.toThrow("Daily Deep Scan limit reached");
  });

  it("continues enforcing the rolling limit before the batch migration", async () => {
    setup(false);
    await expect(queue("example.tenth")).resolves.toMatchObject({ status: "queued" });
    await expect(queue("example.eleventh")).rejects.toThrow("Daily Deep Scan limit reached");
  });

  it("propagates a broken quota query without creating a job", async () => {
    const { db } = setup();
    db.exec("ALTER TABLE app_scan_batch_attempts RENAME COLUMN creates_job TO broken_column");
    await expect(queue("example.tenth")).rejects.toThrow(/no such column/);
    expect(db.prepare("SELECT COUNT(*) AS total FROM app_scan_jobs WHERE extension_id='example.tenth'").get())
      .toMatchObject({ total: 0 });
  });

  it("does not treat an absent quota result as zero usage", async () => {
    const { db } = setup();
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, "prepare").mockImplementation(sql => /COUNT\(\*\)/i.test(sql)
      ? prepare("SELECT ? AS requester, ? AS since WHERE 0")
      : prepare(sql));
    await expect(queue("example.tenth")).rejects.toThrow(/usage unavailable/i);
    expect(prepare("SELECT id FROM app_scan_jobs WHERE extension_id='example.tenth'").get()).toBeUndefined();
  });
});

describe("single, canonical and batch job isolation", () => {
  const requested = {
    extension_id: "example.ext", version: "1.0", scanner_build: "a".repeat(40),
    scan_purpose: "public_intelligence", target_platform: "universal",
  } as const;

  it.each(["user_request", "guest_trial", "team_badge"])("keeps %s jobs private during canonical enqueue", async purpose => {
    const { db } = setup();
    db.prepare("UPDATE app_scan_jobs SET status='queued',scan_purpose=? WHERE id='single1'").all(purpose);
    const [first] = await enqueueCloudflareCanonicalJobs([requested]);
    expect(first.deduplicated).toBe(false);
    expect(db.prepare("SELECT scan_purpose,expected_scanner_build FROM app_scan_jobs WHERE id='single1'").get())
      .toEqual({ scan_purpose: purpose, expected_scanner_build: null });
    const [second] = await enqueueCloudflareCanonicalJobs([{ ...requested, scanner_build: "b".repeat(40) }]);
    expect(second).toMatchObject({ id: first.id, deduplicated: true, expected_scanner_build: "b".repeat(40) });
  });

  it("preserves batch backoff when a user subscribes to a queued batch job", async () => {
    const { db, now, job } = setup();
    job.all("batch-job", "alice", now, now);
    db.exec("UPDATE app_scan_jobs SET status='queued' WHERE id='batch-job'");
    db.prepare(`INSERT INTO app_scan_batch_attempts(id,batch_item_id,attempt_number,scan_job_id,creates_job,created_at,next_dispatch_at)
      VALUES('attempt','item',1,'batch-job',1,?,'2099-01-01T00:00:00Z')`).all(now);
    await expect(queue("example.ext")).resolves.toMatchObject({ id: "batch-job", deduplicated: true, dispatch: "scheduled" });
    expect(db.prepare("SELECT dispatch_count,lifecycle_stage FROM app_scan_jobs WHERE id='batch-job'").get())
      .toEqual({ dispatch_count: 0, lifecycle_stage: "queued" });
    expect(db.prepare("SELECT user_id FROM app_scan_job_subscribers WHERE job_id='batch-job'").get())
      .toEqual({ user_id: "alice" });
  });

  it("limits batch reuse to the requested artifact registry, while existing callers can reuse older reports", async () => {
    const { db, binding, now } = setup();
    const build = requested.scanner_build;
    const hash = "b".repeat(64);
    db.prepare(`INSERT INTO app_scan_publication_releases
      (id,policy_version,ruleset_version,score_schema_version,scanner_build,expected_reports,report_count_at_activation,
       active,created_at,accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256)
      VALUES('release','1','2','3',?,1,1,1,?,'corpus','1',?)`).all(build, now, hash);
    const bundle = {
      metadata: { scanner_build: build, profile: "deep", policy_version: "1", ruleset_version: "2", score_schema_version: "3" },
      extensions: [{
        extension_id: "example.ext", version: "1.0", analysis_status: "complete", artifact_identity: { sha256: hash },
        analysis_coverage: { status: "complete", required_providers_complete: true, coverage_percent: 100 },
      }],
    };
    db.prepare(`INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at)
      VALUES('report','single1','example.ext','1.0',?,?,?)`).all(hash, JSON.stringify(bundle), now);
    db.prepare(`INSERT INTO app_scan_publication_release_reports(release_id,scan_id,extension_id,version,artifact_sha256)
      VALUES('release','report','example.ext','1.0',?)`).all(hash);
    expect(await cloudflareReleaseBuildIsCurrent(binding, build)).toBe(true);
    expect(await cloudflareReleaseBuildIsCurrent(binding, "c".repeat(40))).toBe(false);
    expect(await reusableCloudflareScanId(binding, "example.ext", "1.0")).toBe("report");
    expect(await reusableCloudflareScanId(binding, "example.ext", "1.0", "openvsx")).toBeNull();
    Object.assign(bundle.extensions[0].artifact_identity, { registry: "openvsx" });
    db.prepare("UPDATE app_scan_reports SET report_json=? WHERE scan_id='report'").all(JSON.stringify(bundle));
    expect(await reusableCloudflareScanId(binding, "example.ext", "1.0", "vs-marketplace")).toBeNull();
    expect(await reusableCloudflareScanId(binding, "example.ext", "1.0", "openvsx")).toBe("report");
  });
});
