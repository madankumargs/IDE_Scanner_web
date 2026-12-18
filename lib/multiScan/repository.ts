import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { privateDb } from "../cloudflarePrivate";
import { getCloudflareAuthorizedScanProduct } from "../cloudflareDeepScan";
import { refreshBatch } from "./refresh";
export { refreshBatch } from "./refresh";
import { DAILY_BATCHES, MAX_ATTEMPTS } from "./config";
import { parseSelection, resolveSelection } from "./validation";
import { startBatchAdmission } from "./admission";

export class BatchError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

const columns = "id,status,total_items,completed_items,failed_items,incomplete_items,reused_items,created_at,started_at,finished_at,updated_at";
type Summary = { id: string; status: string; created_at: string; [key: string]: unknown };
type Item = { id: string; status: string; attempt_count: number; extension_id: string; version: string;
  scan_id: string | null; analysis_status: string; report_status: string; error_code: string | null };

export async function getUsage(userId: string) {
  const day = new Date().toISOString().slice(0, 10);
  const record = await privateDb().prepare("SELECT batches_used,bonus_batches FROM app_scan_batch_usage WHERE user_id=? AND usage_date=?")
    .bind(userId, day).first();
  return { used: Number(record?.batches_used ?? 0), limit: DAILY_BATCHES + Number(record?.bonus_batches ?? 0),
    reset_at: new Date(Date.parse(day) + 86400000).toISOString() };
}

export async function listBatches(userId: string, cursor?: string) {
  const before = cursor ? "AND (created_at,id) < (SELECT created_at,id FROM app_scan_batches WHERE id=? AND user_id=?)" : "";
  const { results } = await privateDb().prepare(`SELECT ${columns} FROM app_scan_batches WHERE user_id=? ${before}
    ORDER BY created_at DESC,id DESC LIMIT 21`).bind(userId, ...(cursor ? [cursor,userId] : [])).all<Summary>();
  return { batches: results.slice(0,20), next_cursor: results.length > 20 ? results[19].id : null };
}

export async function getBatch(userId: string, id: string) {
  const db = privateDb();
  const [header, rows] = await db.batch<{ results: Record<string,unknown>[] }>([
    db.prepare(`SELECT ${columns} FROM app_scan_batches WHERE id=? AND user_id=?`).bind(id,userId),
    db.prepare(`SELECT i.id,i.position,i.extension_id,i.version,i.registry,i.status,i.analysis_status,i.report_status,
      i.result_source,i.attempt_count,i.scan_id,i.error_code,i.error_message,i.started_at,i.finished_at
      FROM app_scan_batch_items i JOIN app_scan_batches b ON b.id=i.batch_id
      WHERE b.id=? AND b.user_id=? ORDER BY i.position`).bind(id,userId),
  ]);
  if (!header.results.length) throw new BatchError(404,"Batch not found.");
  const items = await Promise.all((rows.results as Item[]).map(async item => {
    let decision: string | undefined;
    let verdict: string | undefined;
    let report_url: string | undefined;
    if (item.report_status === "ready" && item.scan_id) {
      const product = await getCloudflareAuthorizedScanProduct(item.extension_id,item.version,item.scan_id,userId).catch(() => null);
      const report = product?.scan && typeof product.scan === "object" ? product.scan as Record<string,unknown> : null;
      if (report) {
        if (typeof report.decision === "string") decision = report.decision;
        if (typeof report.verdict === "string") verdict = report.verdict;
        report_url = `/extensions/${encodeURIComponent(item.extension_id)}/versions/${encodeURIComponent(item.version)}/scans/${encodeURIComponent(item.scan_id)}`;
      }
    }
    return {
    ...item, can_retry: item.attempt_count < MAX_ATTEMPTS && (item.status === "failed" ||
      (item.status === "completed" && item.analysis_status === "incomplete")),
      ...(decision ? { decision } : {}), ...(verdict ? { verdict } : {}), ...(report_url ? { report_url } : {}),
    };
  }));
  return { ...header.results[0] as Summary, items };
}

export async function createBatch(userId: string, key: string, items: unknown) {
  if (!key.trim() || key.length > 128) throw new BatchError(400,"A submission key is required.");
  const db = privateDb();
  const selection = parseSelection(items);
  const hash = createHash("sha256").update(JSON.stringify(selection)).digest("hex");
  async function replay() {
    const existing = await db.prepare("SELECT id,request_hash FROM app_scan_batches WHERE user_id=? AND idempotency_key=?")
      .bind(userId,key).first();
    if (!existing) return null;
    if (existing.request_hash !== hash) throw new BatchError(409,"This submission key belongs to a different selection.");
    return { ...await getBatch(userId,String(existing.id)), replayed: true };
  }
  const previous = await replay();
  if (previous) return previous;
  const resolved = await resolveSelection(selection);
  const id = randomUUID();
  const now = new Date().toISOString();
  const day = now.slice(0,10);
  // Only this transaction can create this random ID. Every dependent write
  // requires that exact row, even if the conditional insert was a no-op.
  const [created] = await db.batch<{meta:{changes:number}}>([
    db.prepare(`INSERT INTO app_scan_batches(id,user_id,idempotency_key,request_hash,total_items,created_at,updated_at)
      SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM app_scan_batch_usage
        WHERE user_id=? AND usage_date=? AND batches_used >= ? + bonus_batches)
      ON CONFLICT(user_id,idempotency_key) DO NOTHING`)
      .bind(id,userId,key,hash,resolved.length,now,now,userId,day,DAILY_BATCHES),
    db.prepare(`INSERT INTO app_scan_batch_usage(user_id,usage_date,batches_used,created_at,updated_at)
      SELECT user_id,?,1,?,? FROM app_scan_batches WHERE id=?
      ON CONFLICT(user_id,usage_date) DO UPDATE SET batches_used=batches_used+1,updated_at=excluded.updated_at`)
      .bind(day,now,now,id),
    ...resolved.map((item,index) => db.prepare(`INSERT INTO app_scan_batch_items
      (id,batch_id,extension_id,version,registry,position)
      SELECT ?,id,?,?,?,? FROM app_scan_batches WHERE id=?`)
      .bind(randomUUID(),item.extension_id,item.version,item.registry,index+1,id)),
  ]);
  if (!created.meta.changes) {
    const duplicate = await replay();
    if (duplicate) return duplicate;
    throw new BatchError(429,"Daily batch allowance reached.");
  }
  await startBatchAdmission(db, new Date(now));
  return { ...await getBatch(userId,id), replayed: false };
}

export async function retryItem(userId: string, batchId: string, itemId: string, attemptNumber: number) {
  const db = privateDb();
  const batch = await getBatch(userId,batchId);
  const item = batch.items.find(i=>i.id===itemId);
  if (!item) throw new BatchError(404,"Item not found.");
  if (!item.can_retry || item.attempt_count !== attemptNumber || attemptNumber < 1)
    throw new BatchError(409,"This attempt cannot be retried.");
  const now = new Date().toISOString();
  const [result] = await db.batch<{meta:{changes:number}}>([
    db.prepare(`UPDATE app_scan_batch_items SET status='queued',current_attempt_id=NULL,
      scan_id=NULL,analysis_status='pending',report_status='pending',result_source=NULL,
      error_code=NULL,error_message=NULL,started_at=NULL,finished_at=NULL
      WHERE id=? AND batch_id=? AND attempt_count=? AND attempt_count<?
        AND (status='failed' OR (status='completed' AND analysis_status='incomplete'))
        AND EXISTS (SELECT 1 FROM app_scan_batches WHERE id=? AND user_id=?)`)
      .bind(itemId,batchId,attemptNumber,MAX_ATTEMPTS,batchId,userId),
    refreshBatch(db,batchId,now),
  ]);
  if (!result.meta.changes) throw new BatchError(409,"This attempt has already changed.");
  await startBatchAdmission(db, new Date(now));
  return getBatch(userId,batchId);
}
