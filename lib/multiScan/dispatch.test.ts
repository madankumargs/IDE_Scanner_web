import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dispatchQueuedCloudflareScan } from "../cloudflareScheduledScan";
import { dispatchAttempt } from "./dispatch";
import { testDatabase } from "./testDatabase";

const env = { GITHUB_ACTIONS_TOKEN: "test-token", MULTI_SCAN_ENABLED: "true" };
const now = new Date("2026-12-16T00:00:00.000Z");
const github = vi.fn<typeof fetch>();
let fixture: ReturnType<typeof testDatabase>;
const attempt = () => fixture.db.prepare("SELECT * FROM app_scan_batch_attempts").get();
const send = (at = now) => dispatchAttempt(fixture.binding, env, "a", at);

beforeEach(() => {
  vi.stubGlobal("fetch", github.mockReset());
  fixture = testDatabase();
  fixture.db.exec(`
    INSERT INTO app_scan_jobs(id,extension_id,version,created_at,updated_at) VALUES ('job','x.y','1','t','t');
    INSERT INTO app_scan_batches(id,user_id,idempotency_key,request_hash,total_items,created_at,updated_at)
      VALUES ('b','alice','key','hash',1,'t','t');
    INSERT INTO app_scan_batch_items(id,batch_id,extension_id,version,registry,position,status,attempt_count)
      VALUES ('i','b','x.y','1','vs-marketplace',1,'reserved',1);
    INSERT INTO app_scan_batch_attempts(id,batch_item_id,attempt_number,scan_job_id,creates_job,status,created_at)
      VALUES ('a','i',1,'job',1,'reserved','t');
    UPDATE app_scan_batch_items SET current_attempt_id='a';
    UPDATE app_scan_batch_slots SET attempt_id='a',lease_token='token',reserved_at='2026',lease_expires_at='2027' WHERE slot_id=1;
  `);
});
afterEach(() => { vi.unstubAllGlobals(); });

it("reserves dispatch once across simultaneous coordinator calls, and records the exact GitHub run", async () => {
  github.mockResolvedValue(Response.json({ workflow_run_id: 123 }));
  await Promise.all([send(), send()]);
  expect(github).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(github.mock.calls[0][1]?.body))).toEqual({
    ref: "main", inputs: { job_id: "job", worker_count: "1" }, return_run_details: true,
  });
  expect(attempt()).toMatchObject({ status: "dispatched", github_run_id: 123, dispatch_count: 1 });
  expect(fixture.db.prepare("SELECT status FROM app_scan_batch_items").get()?.status).toBe("dispatched");
  expect(fixture.db.prepare("SELECT * FROM app_scan_jobs").get()).toMatchObject({ status: "queued", dispatch_count: 1 });
});

it.each([
  "DELETE FROM app_scan_batch_slots",
  "UPDATE app_scan_batch_items SET current_attempt_id=NULL",
  "UPDATE app_scan_batch_attempts SET creates_job=0",
  "UPDATE app_scan_jobs SET status='running'",
  "UPDATE app_scan_batch_attempts SET status='failed'",
])("does not dispatch work that lost eligibility (%s)", async sql => {
  fixture.db.exec(sql);
  await send();
  expect(github).not.toHaveBeenCalled();
  expect(attempt()?.dispatch_count).toBe(0);
});

it("respects retry-after before redispatching, accepts a 204 and retains the slot", async () => {
  github.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "180" } }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  await send();
  expect(attempt()).toMatchObject({ next_dispatch_at: "2026-12-16T00:03:00.000Z", status: "reserved" });
  await send(new Date(now.getTime() + 179000));
  expect(github).toHaveBeenCalledTimes(1);
  await send(new Date(now.getTime() + 180000));
  expect(attempt()).toMatchObject({ status: "dispatched", dispatch_count: 2, error_code: null });
  expect(fixture.db.prepare("SELECT attempt_id FROM app_scan_batch_slots WHERE slot_id=1").get()?.attempt_id).toBe("a");
});

it("waits for GitHub's primary rate reset when a 403 indicates an exhausted limit", async () => {
  github.mockResolvedValue(new Response(null, { status: 403, headers: {
    "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(now.getTime() / 1000 + 720),
  } }));
  await send();
  expect(attempt()?.next_dispatch_at).toBe("2026-12-16T00:12:00.000Z");
});

it("keeps ambiguous dispatches queued and increases delay after repeated outages without saving exception details", async () => {
  github.mockRejectedValueOnce(new Error("private data")).mockResolvedValueOnce(new Response(null, { status: 502 }));
  await send();
  const first = Date.parse(String(attempt()?.next_dispatch_at));
  expect(first).toBeGreaterThan(now.getTime());
  expect(attempt()?.error_code).toBe("dispatch_uncertain");
  await send(new Date(first));
  expect(Date.parse(String(attempt()?.next_dispatch_at)) - first).toBeGreaterThan(first - now.getTime());
  expect(fixture.db.prepare("SELECT status FROM app_scan_jobs").get()?.status).toBe("queued");
});

it("defers missing credentials without making a request", async () => {
  await dispatchAttempt(fixture.binding, {}, "a", now);
  expect(github).not.toHaveBeenCalled();
  expect(attempt()?.next_dispatch_at).toBeTruthy();
});

it("never rewinds a callback that completes before the dispatch response", async () => {
  github.mockImplementationOnce(async () => {
    fixture.db.exec(`
      UPDATE app_scan_jobs SET status='complete', lifecycle_stage='completed';
      UPDATE app_scan_batch_items SET status='completed';
      UPDATE app_scan_batch_attempts SET status='completed';
    `);
    return Response.json({ workflow_run_id: 123 });
  });
  await send();
  expect(attempt()?.status).toBe("completed");
  expect(fixture.db.prepare("SELECT status FROM app_scan_batch_items").get()?.status).toBe("completed");
  expect(fixture.db.prepare("SELECT lifecycle_stage FROM app_scan_jobs").get()?.lifecycle_stage).toBe("completed");
});

it("cron skips batch jobs without blocking unrelated queued work", async () => {
  github.mockResolvedValue(new Response(null, { status: 204 }));
  expect(await dispatchQueuedCloudflareScan(env, fixture.binding, now)).toMatchObject({ reason: "idle" });
  fixture.db.exec("INSERT INTO app_scan_jobs(id,extension_id,version,created_at,updated_at) VALUES ('single','p.e','1','u','u')");
  expect(await dispatchQueuedCloudflareScan(env, fixture.binding, now)).toMatchObject({ job_id: "single", dispatched: true });
  expect(github).toHaveBeenCalledTimes(1);
});
