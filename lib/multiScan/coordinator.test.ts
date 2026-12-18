import { beforeEach, expect, it } from "vitest";
import { testDatabase } from "./testDatabase";

let fixture: ReturnType<typeof testDatabase>;
import { reserveNextBatchAttempt, startBatchAdmission } from "./coordinator";

beforeEach(() => { fixture = testDatabase(); });

function enqueue(id: string, user: string, position: number) {
  const db = fixture.db;
  db.prepare("INSERT INTO app_scan_batches(id,user_id,idempotency_key,request_hash,total_items,created_at,updated_at) VALUES(?,?,?,'hash',1,'t','t')")
    .run(id,user,"key-"+id);
  db.prepare("INSERT INTO app_scan_batch_items(id,batch_id,extension_id,version,registry,position) VALUES(?,?,?,'1.0.0','vs-marketplace',?)")
    .run("item-"+id,id,"example."+id,position);
}

it("reserves no more than two slots when several accounts submit at once", async () => {
  enqueue("one","alice",1);
  enqueue("two","bob",1);
  enqueue("three","alice",1);
  const results = await Promise.all([
    startBatchAdmission(fixture.binding, {}, new Date("2026-12-17T01:00:00.000Z")),
    startBatchAdmission(fixture.binding, {}, new Date("2026-12-17T01:00:00.000Z")),
    startBatchAdmission(fixture.binding, {}, new Date("2026-12-17T01:00:00.000Z")),
  ]);
  expect(results.flat()).toHaveLength(2);
  expect(fixture.db.prepare("SELECT count(*) AS n FROM app_scan_batch_slots WHERE attempt_id IS NOT NULL").get())
    .toMatchObject({n:2});
  expect(fixture.db.prepare("SELECT count(*) AS n FROM app_scan_batch_attempts WHERE creates_job=1").get())
    .toMatchObject({n:2});
  expect(fixture.db.prepare("SELECT count(*) AS n FROM app_scan_job_subscribers").get()).toMatchObject({n:2});
  expect(fixture.db.prepare("SELECT count(*) AS n FROM app_scan_jobs").get()).toMatchObject({n:2});
});

it("keeps unadmitted items out of the scheduled scan queue", async () => {
  for (const id of ["one","two","three","four","five"]) enqueue(id,"alice",1);
  await startBatchAdmission(fixture.binding, {}, new Date("2026-12-17T01:00:00.000Z"));
  expect(fixture.db.prepare("SELECT count(*) AS n FROM app_scan_jobs").get()).toMatchObject({n:2});
  expect(fixture.db.prepare("SELECT count(*) AS n FROM app_scan_batch_items WHERE status='queued'").get())
    .toMatchObject({n:3});
});

it("releases a freed slot to the oldest waiting batch item", async () => {
  enqueue("one","alice",1);
  enqueue("two","bob",1);
  enqueue("three","alice",1);
  await startBatchAdmission(fixture.binding, {}, new Date("2026-12-17T01:00:00.000Z"));
  fixture.db.exec("UPDATE app_scan_batch_slots SET attempt_id=NULL,reserved_at=NULL,lease_expires_at=NULL,lease_token=NULL WHERE slot_id=1");
  const admitted = await reserveNextBatchAttempt(fixture.binding,new Date("2026-12-17T01:01:00.000Z"));
  expect(admitted).toMatchObject({batch_id:"two",status:"reserved"});
  expect(fixture.db.prepare("SELECT count(*) AS n FROM app_scan_jobs").get()).toMatchObject({n:3});
});
