import { createHmac } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { testDatabase } from "@/lib/multiScan/testDatabase";
import { reserveNextBatchAttempt } from "@/lib/multiScan/coordinator";
import { POST } from "./route";

const worker = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => worker }));

const secret = "callback-test-only";
const coverage = { status: "complete", required_providers_complete: true, executable_file_coverage_percent: 100 };
const sample = { analysis_status: "complete", analysis_coverage: coverage, artifact_sha256: "a".repeat(64) };
const github = vi.fn<typeof fetch>();
let fixture: ReturnType<typeof testDatabase>;
let jobId: string;
const item = () => fixture.db.prepare("SELECT * FROM app_scan_batch_items WHERE id='i'").get();
const batch = () => fixture.db.prepare("SELECT * FROM app_scan_batches WHERE id='b'").get();
const slot = () => fixture.db.prepare("SELECT attempt_id FROM app_scan_batch_slots WHERE slot_id=1").get()?.attempt_id;
const result = (changes: Record<string, unknown> = {}) => ({ bundle: { extensions: [{ ...sample, ...changes }] } });

async function deliver(payload: object, key = secret) {
  const body = JSON.stringify({ job_id: jobId, ...payload });
  const signature = createHmac("sha256", key).update(body).digest("hex");
  return POST(new Request("https://abscissa.dev/api/internal/scan-results", {
    method: "POST", body, headers: { "x-ide-scanner-signature": signature },
  }));
}

beforeEach(async () => {
  fixture = testDatabase();
  worker.env = { ABSCISSA_SCAN_DATA: fixture.binding, MULTI_SCAN_ENABLED: "true",
    SCAN_CALLBACK_SECRET: secret, GITHUB_ACTIONS_TOKEN: "mocked" };
  vi.stubGlobal("fetch", github.mockReset().mockResolvedValue(new Response(null, { status: 204 })));
  fixture.db.exec(`
    INSERT INTO app_scan_batches(id,user_id,idempotency_key,request_hash,total_items,created_at,updated_at)
      VALUES ('b','alice','key','hash',1,'t','t');
    INSERT INTO app_scan_batch_items(id,batch_id,extension_id,version,registry,position)
      VALUES ('i','b','x.y','1','vs-marketplace',1);
  `);
  const attempt = await reserveNextBatchAttempt(fixture.binding);
  jobId = attempt!.scan_job_id;
});
afterEach(() => { vi.unstubAllGlobals(); });

it("accepts signed results once, stores an authorized report ID and never regresses on a later failure", async () => {
  const [one, two] = await Promise.all([deliver(result()), deliver(result())]);
  expect(one.status).toBe(200);
  expect(two.status).toBe(200);
  const scanId = (await one.json()).scan_id;
  expect(scanId).toBeTruthy();
  expect(scanId).not.toBe(jobId);
  expect((await two.json()).scan_id).toBe(scanId);
  await deliver({ error: "late" });
  expect(item()).toMatchObject({ status: "completed", analysis_status: "complete", scan_id: scanId, report_status: "ready" });
  expect(batch()).toMatchObject({ status: "completed", completed_items: 1, failed_items: 0 });
  expect(slot()).toBeNull();
});

it("releases only the completed slot and dispatches the waiting item once", async () => {
  fixture.db.exec(`
    UPDATE app_scan_batches SET total_items=3;
    INSERT INTO app_scan_batch_items(id,batch_id,extension_id,version,registry,position)
      VALUES ('j','b','x.z','1','vs-marketplace',2),('k','b','x.k','1','vs-marketplace',3);
  `);
  const other = await reserveNextBatchAttempt(fixture.binding);
  await deliver({ error: "private runner details" });
  await deliver({ error: "replay" });
  expect(batch()).toMatchObject({ status: "running", failed_items: 1 });
  expect(item()).toMatchObject({ status: "failed", error_code: "scan_failed", scan_id: null });
  expect(item()?.error_message).not.toContain("private");
  expect(slot()).toBe(fixture.db.prepare("SELECT current_attempt_id FROM app_scan_batch_items WHERE id='k'").get()?.current_attempt_id);
  expect(fixture.db.prepare("SELECT attempt_id FROM app_scan_batch_slots WHERE slot_id=2").get()?.attempt_id).toBe(other?.id);
  expect(github).toHaveBeenCalledTimes(1);
});

it.each([
  { analysis_status: "incomplete" },
  { analysis_status: undefined },
  { analysis_coverage: { ...coverage, status: "incomplete" } },
  { analysis_coverage: { ...coverage, required_providers_complete: false } },
  { analysis_coverage: { ...coverage, executable_file_coverage_percent: 80 } },
  { analysis_coverage: { ...coverage, executable_file_coverage_percent: "100" } },
  { analysis_coverage: { ...coverage, executable_file_coverage_percent: [100] } },
])("never treats partial coverage or missing analysis status as completed (%j)", async detail => {
  expect((await deliver(result(detail))).status).toBe(200);
  expect(batch()).toMatchObject({ status: "partial", completed_items: 0, incomplete_items: 1 });
  expect(item()?.analysis_status).not.toBe("complete");
  expect(slot()).toBeNull();
});

it("rejects untrusted signatures and finalizes permanent report rejection as failure", async () => {
  expect((await deliver(result(), "wrong")).status).toBe(401);
  expect(item()?.status).toBe("reserved");
  expect((await deliver(result({ version: "wrong" }))).status).toBe(422);
  expect(batch()).toMatchObject({ status: "failed", failed_items: 1 });
  expect(slot()).toBeNull();
});

it("rolls back a batch transition independently and reconciles the stored report on callback replay", async () => {
  fixture.db.exec("CREATE TRIGGER refuse_update BEFORE UPDATE ON app_scan_batch_items BEGIN SELECT RAISE(ABORT,'private error'); END");
  const first = await deliver(result({ analysis_status: "incomplete", note: "x".repeat(150000) }));
  expect(first.status).toBe(503);
  expect(first.headers.get("retry-after")).toBe("2");
  expect(await first.text()).not.toContain("private");
  expect(item()?.status).toBe("reserved");
  expect(slot()).toBeTruthy();
  expect(fixture.db.prepare("SELECT status FROM app_scan_jobs").get()?.status).toBe("complete");
  fixture.db.exec("DROP TRIGGER refuse_update");
  expect((await deliver(result())).status).toBe(200);
  expect(batch()).toMatchObject({ status: "partial", incomplete_items: 1 });
  expect(slot()).toBeNull();
  expect(fixture.db.prepare("SELECT count(*) n FROM app_scan_reports").get()?.n).toBe(1);
});

it("ignores callbacks for a superseded attempt and preserves its replacement's lease", async () => {
  fixture.db.exec(`
    UPDATE app_scan_batch_items SET current_attempt_id=NULL,status='queued';
    UPDATE app_scan_batch_slots SET attempt_id=NULL,lease_token=NULL,reserved_at=NULL,lease_expires_at=NULL;
  `);
  const replacement = await reserveNextBatchAttempt(fixture.binding);
  await deliver(result());
  expect(slot()).toBe(replacement?.id);
  expect(item()).toMatchObject({ status: "reserved", current_attempt_id: replacement?.id, scan_id: null });
  expect(batch()).toMatchObject({ status: "running", completed_items: 0 });
  expect(github).not.toHaveBeenCalled();
});

it("keeps reports unavailable when the owner has no subscription", async () => {
  fixture.db.exec("DELETE FROM app_scan_job_subscribers");
  await deliver(result());
  expect(item()?.report_status).toBe("unavailable");
});

it("keeps ordinary callbacks independent of the batch schema when the feature is disabled", async () => {
  worker.env.MULTI_SCAN_ENABLED = "false";
  fixture.db.exec("ALTER TABLE app_scan_batch_attempts RENAME TO hidden_attempts");
  expect((await deliver(result())).status).toBe(200);
  expect(github).not.toHaveBeenCalled();
});
