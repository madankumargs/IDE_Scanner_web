import { randomUUID } from "node:crypto";
import type { PrivateDatabase } from "@/lib/cloudflarePrivate";
import { dispatchAttempt } from "./dispatch";

type Item = { id:string; batch_id:string; user_id:string; extension_id:string; version:string; attempt_count:number };
type Slot = { slot_id:number };
type Attempt = { id:string; batch_item_id:string; batch_id:string; scan_job_id:string; slot_id:number; status:string };

export async function reserveNextBatchAttempt(db: PrivateDatabase, now = new Date()): Promise<Attempt | null> {
  const timestamp = now.toISOString();
  for (const slot of (await db.prepare("SELECT slot_id FROM app_scan_batch_slots WHERE attempt_id IS NULL ORDER BY slot_id")
    .all<Slot>()).results) {
    const item = await db.prepare(`SELECT i.id,i.batch_id,b.user_id,i.extension_id,i.version,i.attempt_count
      FROM app_scan_batch_items i JOIN app_scan_batches b ON b.id=i.batch_id
      WHERE i.status='queued' AND b.status IN ('queued','running')
      ORDER BY b.created_at,b.id,i.position LIMIT 1`).first<Item>();
    if (!item) return null;
    const attemptId = randomUUID();
    const jobId = randomUUID();
    const lease = randomUUID();
    const attemptNumber = item.attempt_count + 1;
    const results = await db.batch<{meta:{changes:number}}>([
      db.prepare(`INSERT INTO app_scan_jobs(id,extension_id,version,profile,status,lifecycle_stage,requested_by,
        requester_hash,scan_purpose,created_at,updated_at,last_event_at)
        SELECT ?,?,?, 'deep','queued','queued',?, ?, 'user_request',?,?,?
        WHERE EXISTS (SELECT 1 FROM app_scan_batch_slots WHERE slot_id=? AND attempt_id IS NULL)
          AND EXISTS (SELECT 1 FROM app_scan_batch_items WHERE id=? AND status='queued' AND attempt_count=?)
        ON CONFLICT(id) DO NOTHING`).bind(jobId,item.extension_id,item.version,item.user_id,`batch-${item.id}`,timestamp,timestamp,timestamp,slot.slot_id,item.id,item.attempt_count),
      db.prepare(`INSERT INTO app_scan_batch_attempts(id,batch_item_id,attempt_number,scan_job_id,creates_job,status,
        dispatch_count,last_progress_at,created_at)
        SELECT ?,?,?,?,1,'reserved',0,?,? FROM app_scan_jobs WHERE id=?
        AND EXISTS (SELECT 1 FROM app_scan_batch_slots WHERE slot_id=? AND attempt_id IS NULL)
        ON CONFLICT(batch_item_id,attempt_number) DO NOTHING`)
        .bind(attemptId,item.id,attemptNumber,jobId,timestamp,timestamp,jobId,slot.slot_id),
      db.prepare(`UPDATE app_scan_batch_slots SET attempt_id=?,reserved_at=?,lease_expires_at=?,lease_token=?,updated_at=?
        WHERE slot_id=? AND attempt_id IS NULL AND EXISTS (SELECT 1 FROM app_scan_batch_attempts WHERE id=? AND scan_job_id=?)`)
        .bind(attemptId,timestamp,new Date(now.getTime()+35*60_000).toISOString(),lease,timestamp,slot.slot_id,attemptId,jobId),
      db.prepare(`UPDATE app_scan_batch_items SET status='reserved',attempt_count=?,current_attempt_id=?,started_at=coalesce(started_at,?)
        WHERE id=? AND status='queued' AND attempt_count=? AND EXISTS
        (SELECT 1 FROM app_scan_batch_slots WHERE slot_id=? AND attempt_id=?)`)
        .bind(attemptNumber,attemptId,timestamp,item.id,item.attempt_count,slot.slot_id,attemptId),
      db.prepare("INSERT INTO app_scan_job_subscribers(job_id,user_id,created_at) SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM app_scan_batch_slots WHERE slot_id=? AND attempt_id=?)")
        .bind(jobId,item.user_id,timestamp,slot.slot_id,attemptId),
      db.prepare("UPDATE app_scan_batches SET status='running',started_at=coalesce(started_at,?),updated_at=? WHERE id=? AND EXISTS (SELECT 1 FROM app_scan_batch_slots WHERE slot_id=? AND attempt_id=?)")
        .bind(timestamp,timestamp,item.batch_id,slot.slot_id,attemptId),
    ]);
    if (Number(results[2]?.meta?.changes) === 1 && Number(results[3]?.meta?.changes) === 1) {
      return {id:attemptId,batch_item_id:item.id,batch_id:item.batch_id,scan_job_id:jobId,slot_id:slot.slot_id,status:"reserved"};
    }
  }
  return null;
}

export async function startBatchAdmission(db: PrivateDatabase, env: Record<string, unknown>, now = new Date()): Promise<Attempt[]> {
  const started: Attempt[] = [];
  for (let count=0; count<2; count++) {
    const attempt=await reserveNextBatchAttempt(db,now);
    if (!attempt) break;
    started.push(attempt);
  }
  await Promise.all(started.map(attempt => dispatchAttempt(db,env,attempt.id,now)));
  return started;
}
