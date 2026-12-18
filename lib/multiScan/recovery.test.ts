import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reserveNextBatchAttempt } from "./coordinator";
import { recoverBatchScans } from "./recovery";
import { testDatabase } from "./testDatabase";

const env = { GITHUB_ACTIONS_TOKEN: "test-token", GITHUB_REPO_OWNER: "team", GITHUB_SCANNER_REPO: "scanner" };
const initial = new Date("2026-12-17T00:00:00Z");
const at = (minutes: number) => new Date(initial.getTime() + minutes * 60_000);
const run = { id: 37, status: "completed", updated_at: at(38).toISOString() };
const github = vi.fn<typeof fetch>();
let fixture: ReturnType<typeof testDatabase>;
let jobId: string;
let attemptId: string;

beforeEach(async () => {
  fixture = testDatabase();
  vi.stubGlobal("fetch", github.mockReset().mockResolvedValue(new Response(null, { status: 204 })));
  fixture.db.exec(`
    INSERT INTO app_scan_batches(id,user_id,idempotency_key,request_hash,total_items,created_at,updated_at)
      VALUES ('batch','alice','key','hash',1,'t','t');
    INSERT INTO app_scan_batch_items(id,batch_id,extension_id,version,registry,position)
      VALUES ('item','batch','a.b','1','vs-marketplace',1);
  `);
  const attempt = await reserveNextBatchAttempt(fixture.binding, initial);
  jobId = attempt!.scan_job_id;
  attemptId = attempt!.id;
});
afterEach(() => { vi.unstubAllGlobals(); });

it("loads from the scheduled Worker without Next's server-component resolver", async () => {
  // The suite normally replaces this package with an empty module, while the
  // actual Worker gets its throwing default entry point.
  vi.resetModules();
  vi.doMock("server-only", () => { throw new Error("Next server-only import"); });
  try {
    await expect(import("./recovery")).resolves.toHaveProperty("recoverBatchScans");
  } finally {
    vi.doUnmock("server-only");
    vi.resetModules();
  }
});

const tick = (minutes: number) => recoverBatchScans(fixture.binding, env, at(minutes));
const job = () => fixture.db.prepare("SELECT status FROM app_scan_jobs WHERE id=?").get(jobId)?.status;
const slot = () => fixture.db.prepare("SELECT attempt_id FROM app_scan_batch_slots WHERE slot_id=1").get()?.attempt_id;
const batch = () => fixture.db.prepare("SELECT * FROM app_scan_batches WHERE id='batch'").get();
function claim() {
  fixture.db.exec("UPDATE app_scan_jobs SET status='running',github_run_id=37");
  fixture.db.exec("UPDATE app_scan_batch_attempts SET github_run_id=22");
}
function publish() {
  const report = { extensions: [{ analysis_status: "complete", analysis_coverage: {
    status: "complete", required_providers_complete: true, executable_file_coverage_percent: 100,
  } }] };
  fixture.db.prepare(`INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at)
    VALUES('scan',?,'a.b','1','hash',?,?)`).run(jobId, JSON.stringify(report), at(60).toISOString());
  fixture.db.exec("UPDATE app_scan_jobs SET status='complete'");
}

it("recovers interrupted dispatch and reuses its job once per deadline across overlapping ticks", async () => {
  await Promise.all([tick(1), tick(1)]);
  await tick(10);
  expect(github).toHaveBeenCalledTimes(1);
  await Promise.all([tick(11), tick(11)]);
  expect(github).toHaveBeenCalledTimes(2);
  for (const [url, request] of github.mock.calls) {
    expect(String(url)).toContain("/repos/team/scanner/");
    expect(JSON.parse(String(request?.body)).inputs.job_id).toBe(jobId);
  }
  expect(slot()).toBe(attemptId);
  expect(fixture.db.prepare("SELECT attempt_number,dispatch_count FROM app_scan_batch_attempts").all())
    .toEqual([{ attempt_number: 1, dispatch_count: 2 }]);
});

it("reconciles a durable failure and dispatches the next waiting item using cron bindings", async () => {
  fixture.db.exec(`
    UPDATE app_scan_jobs SET status='failed';
    UPDATE app_scan_batches SET total_items=3;
    INSERT INTO app_scan_batch_items(id,batch_id,extension_id,version,registry,position)
      VALUES ('next','batch','a.c','1','vs-marketplace',2), ('last','batch','a.d','1','vs-marketplace',3);
  `);
  await tick(1);
  await tick(2);
  expect(batch()).toMatchObject({ status: "running", failed_items: 1 });
  expect(slot()).not.toBe(attemptId);
  expect(github).toHaveBeenCalledTimes(2);
  expect(fixture.db.prepare("SELECT id FROM app_scan_jobs WHERE status='queued'").all()).toHaveLength(2);
});

it.each([
  { ...run, status: "in_progress" }, { ...run, id: 22 }, { ...run, updated_at: "invalid" },
  { ...run, updated_at: at(56).toISOString() },
])("retains capacity when the claimed workflow cannot be confirmed terminal (%j)", async details => {
  claim();
  github.mockResolvedValueOnce(Response.json(details));
  await tick(30);
  expect(github).not.toHaveBeenCalled();
  await tick(60);
  expect(String(github.mock.calls[0]?.[0])).toBe("https://api.github.com/repos/team/scanner/actions/runs/37");
  expect(slot()).toBe(attemptId);
  expect(job()).toBe("running");
});

it("keeps the slot when GitHub is unavailable, then reconciles a confirmed stopped runner only once", async () => {
  claim();
  github.mockRejectedValueOnce(new Error("unreachable")).mockResolvedValueOnce(Response.json(run));
  await tick(60);
  expect(slot()).toBe(attemptId);
  await tick(65);
  await tick(70);
  expect(slot()).toBeNull();
  expect(job()).toBe("failed");
  expect(batch()).toMatchObject({ status: "failed", failed_items: 1 });
  expect(github).toHaveBeenCalledTimes(2);
});

it("preserves an active lease renewed while checking the remote run", async () => {
  claim();
  github.mockImplementationOnce(async () => {
    fixture.db.prepare("UPDATE app_scan_batch_slots SET lease_token='renewed',lease_expires_at=? WHERE slot_id=1")
      .run(at(90).toISOString());
    return Response.json(run);
  });
  await tick(60);
  expect(job()).toBe("running");
  expect(slot()).toBe(attemptId);
  expect(github).toHaveBeenCalledTimes(1);
});

it("a successful callback during the remote check wins over timeout recovery", async () => {
  claim();
  github.mockImplementationOnce(async () => {
    publish();
    return Response.json(run);
  });
  await tick(60);
  await tick(65);
  expect(job()).toBe("complete");
  expect(slot()).toBeNull();
  expect(batch()).toMatchObject({ status: "completed", completed_items: 1, failed_items: 0 });
});

it("waits for an expired lease and a grace period before failing a completion without a report", async () => {
  fixture.db.prepare("UPDATE app_scan_jobs SET status='complete',updated_at=?,completed_at=?")
    .run(at(42).toISOString(), at(42).toISOString());
  await tick(45);
  expect(slot()).toBe(attemptId);
  await tick(60);
  expect(slot()).toBeNull();
  expect(batch()).toMatchObject({ status: "failed", failed_items: 1 });
  expect(github).not.toHaveBeenCalled();
});

it("reconciles a terminal shared scan after its original callback missed the subscribing batch", async () => {
  fixture.db.exec(`
    UPDATE app_scan_batch_slots SET attempt_id=NULL,reserved_at=NULL,lease_expires_at=NULL,lease_token=NULL;
    UPDATE app_scan_batch_attempts SET creates_job=0;
  `);
  publish();
  await tick(60);
  await tick(65);
  expect(batch()).toMatchObject({ status: "completed", completed_items: 1 });
  expect(fixture.db.prepare("SELECT result_source FROM app_scan_batch_items").get()?.result_source).toBe("shared");
  expect(github).not.toHaveBeenCalled();
});

it("keeps an unreadable report for investigation while filling other available slots", async () => {
  publish();
  fixture.db.exec(`
    UPDATE app_scan_reports SET report_json='invalid';
    UPDATE app_scan_batches SET total_items=2;
    INSERT INTO app_scan_batch_items(id,batch_id,extension_id,version,registry,position)
      VALUES ('next','batch','a.c','1','vs-marketplace',2);
  `);
  await expect(tick(60)).rejects.toThrow();
  expect(slot()).toBe(attemptId);
  expect(github).toHaveBeenCalledTimes(1);
  expect(fixture.db.prepare("SELECT status FROM app_scan_batch_items WHERE id='next'").get()?.status).toBe("dispatched");
});
