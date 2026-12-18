import type { PrivateDatabase } from "../cloudflarePrivate";

// Recompute from the current items on every transition. Replays cannot inflate counts.
export function refreshBatch(db: PrivateDatabase, id: string, now: string) {
  return db.prepare(`WITH totals AS (
    SELECT sum(status='completed' AND analysis_status='complete') AS done,
      sum(status='failed') AS failed,
      sum(status='completed' AND analysis_status!='complete') AS incomplete,
      sum(CASE WHEN result_source='reused' AND analysis_status='complete' THEN 1 ELSE 0 END) AS reused,
      sum(status IN ('queued','reserved','dispatched','scanning')) AS pending
    FROM app_scan_batch_items WHERE batch_id=?
  ) UPDATE app_scan_batches SET (completed_items,failed_items,incomplete_items,reused_items,status,finished_at) =
    (SELECT done,failed,incomplete,reused,CASE
       WHEN pending>0 THEN 'running' WHEN failed=total_items THEN 'failed'
       WHEN done=total_items THEN 'completed' ELSE 'partial' END,
       CASE WHEN pending=0 THEN ? ELSE NULL END FROM totals),
    started_at=coalesce(started_at,?),updated_at=? WHERE id=?`).bind(id,now,now,now,id);
}
