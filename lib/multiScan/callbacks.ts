import type { PrivateDatabase } from "../cloudflarePrivate";
import { readStoredReportJson } from "../cloudflareReportJson";
import { refreshBatch } from "./refresh";

type LinkedAttempt = {
  id: string;
  batch_id: string;
  batch_item_id: string;
  creates_job: number;
  authorized: number;
};

function analysisStatus(report: string) {
  const extensions = JSON.parse(report)?.extensions;
  const values = Object.values(extensions ?? {});
  if (values.length !== 1 || !values[0] || typeof values[0] !== "object") return "unknown";
  const detail = values[0] as Record<string, unknown>;
  const coverage = detail.analysis_coverage as Record<string, unknown> | undefined;
  if (!detail.analysis_status) return "unknown";
  if (detail.analysis_status === "failed") return "failed";
  const percent = coverage?.executable_file_coverage_percent ?? coverage?.coverage_percent;
  return detail.analysis_status === "complete" && coverage?.status === "complete"
    && coverage.required_providers_complete === true
    && typeof percent === "number" && percent === 100
    ? "complete" : "incomplete";
}

// Reconcile the durable result, never the latest callback body. A retry can
// carry a different payload after the first delivery committed successfully.
export async function reconcileBatchJob(db: PrivateDatabase, jobId: string, now = new Date()): Promise<boolean> {
  const { results: linked } = await db.prepare(`
    SELECT a.id,a.batch_item_id,a.creates_job,i.batch_id,
      EXISTS (SELECT 1 FROM app_scan_job_subscribers s WHERE s.job_id=a.scan_job_id AND s.user_id=b.user_id) AS authorized
    FROM app_scan_batch_attempts a
    JOIN app_scan_batch_items i ON i.id=a.batch_item_id AND i.current_attempt_id=a.id
    JOIN app_scan_batches b ON b.id=i.batch_id
    JOIN app_scan_jobs j ON j.id=a.scan_job_id AND i.extension_id=j.extension_id AND i.version=j.version
    WHERE a.scan_job_id=? AND a.status IN ('reserved','dispatched','scanning')
      AND i.status IN ('reserved','dispatched','scanning')
  `).bind(jobId).all<LinkedAttempt>();
  if (!linked.length) return false;

  const job = await db.prepare(`
    SELECT j.status,r.scan_id,r.report_json FROM app_scan_jobs j
    LEFT JOIN app_scan_reports r ON r.job_id=j.id AND lower(r.extension_id)=lower(j.extension_id) AND r.version=j.version
    WHERE j.id=? AND j.status IN ('complete','failed')
  `).bind(jobId).first<{ status: string; scan_id: string | null; report_json: string | null }>();
  if (!job || (job.status === "complete" && !job.scan_id)) return false;
  const report = job.scan_id && job.report_json ? await readStoredReportJson(job.scan_id, job.report_json, db) : null;
  if (job.scan_id && !report) throw new Error("Stored scan report is not readable.");
  const analysis = report ? analysisStatus(report) : "failed";
  const failed = analysis === "failed";
  const status = failed ? "failed" : "completed";
  const code = failed ? "scan_failed" : null;
  const stamp = now.toISOString();
  let changed = false;
  for (const row of linked) {
    const [updated] = await db.batch([
      db.prepare(`UPDATE app_scan_batch_attempts
        SET status=?,scan_id=?,finished_at=?,last_progress_at=?,next_dispatch_at=NULL,error_code=?
        WHERE id=? AND scan_job_id=? AND status IN ('reserved','dispatched','scanning')
          AND EXISTS (SELECT 1 FROM app_scan_batch_items WHERE id=? AND current_attempt_id=?
            AND status IN ('reserved','dispatched','scanning'))
          AND EXISTS (SELECT 1 FROM app_scan_jobs WHERE id=? AND status=?)`)
        .bind(status,job.scan_id,stamp,stamp,code,row.id,jobId,row.batch_item_id,row.id,jobId,job.status),
      db.prepare(`UPDATE app_scan_batch_items SET status=?,analysis_status=?,report_status=?,scan_id=?,
          result_source=?,error_code=?,error_message=?,finished_at=?
        WHERE id=? AND current_attempt_id=? AND status IN ('reserved','dispatched','scanning')
          AND EXISTS (SELECT 1 FROM app_scan_batch_attempts WHERE id=? AND scan_job_id=? AND status=?)`)
        .bind(status, failed ? "unknown" : analysis, report && row.authorized ? "ready" : "unavailable",
          job.scan_id, row.creates_job ? "new" : "shared", code, failed ? "The scan failed. Try again." : null,
          stamp,row.batch_item_id,row.id,row.id,jobId,status),
      db.prepare(`UPDATE app_scan_batch_slots SET attempt_id=NULL,reserved_at=NULL,
          lease_expires_at=NULL,lease_token=NULL,updated_at=?
        WHERE attempt_id=? AND EXISTS (
          SELECT 1 FROM app_scan_batch_attempts a JOIN app_scan_batch_items i ON i.current_attempt_id=a.id
          WHERE a.id=? AND a.scan_job_id=? AND a.batch_item_id=i.id AND a.status=? AND i.status=?
        )`).bind(stamp,row.id,row.id,jobId,status,status),
      refreshBatch(db,row.batch_id,stamp),
    ]);
    if (updated.meta?.changes) changed = true;
  }
  return changed;
}
