import type { PrivateDatabase } from "../cloudflarePrivate";
import { reconcileBatchJob } from "./callbacks";
import { startBatchAdmission } from "./coordinator";
import { dispatchAttempt } from "./dispatch";

const callbackGrace = 10 * 60_000;
type Environment = Record<string, unknown>;
type Reservation = {
  attempt_id: string;
  lease_token: string;
  lease_expires_at: string;
  job_id: string;
  status: string;
  github_run_id: number | null;
  updated_at: string;
  last_event_at: string | null;
  next_dispatch_at: string | null;
  scan_id: string | null;
};

// The run which claimed a job can differ from the run that was dispatched.
// Only a positive observation of the claiming run's completion is conclusive.
async function confirmedStopped(env: Environment, runId: number | null, cutoff: number) {
  const token = env.GITHUB_ACTIONS_TOKEN;
  if (typeof token !== "string" || !token.trim() || !runId || !Number.isSafeInteger(runId) || runId < 1) return false;
  const owner = String(env.GITHUB_REPO_OWNER || "").trim() || "preethamak";
  const repo = String(env.GITHUB_SCANNER_REPO || "").trim() || "IDE_Scanner";
  try {
    const response = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${runId}`,
      {
        headers: {
          Accept: "application/vnd.github+json", Authorization: `Bearer ${token.trim()}`,
          "User-Agent": "guardrails-web", "X-GitHub-Api-Version": "2022-11-28",
        },
        cache: "no-store", signal: AbortSignal.timeout(8_000),
      },
    );
    if (!response.ok) return false;
    const run = await response.json() as { id?: number; status?: string; updated_at?: string };
    return run.id === runId && run.status === "completed" && typeof run.updated_at === "string"
      && Date.parse(run.updated_at) <= cutoff;
  } catch {
    return false;
  }
}

async function recoverReservation(db: PrivateDatabase, env: Environment, row: Reservation, now: Date) {
  const timestamp = now.toISOString();
  if (row.status === "queued") {
    if (!row.next_dispatch_at || row.next_dispatch_at <= timestamp) {
      await dispatchAttempt(db, env, row.attempt_id, now);
    }
    return;
  }

  if (!row.scan_id && (row.status === "running" || row.status === "complete")) {
    const cutoff = now.getTime() - callbackGrace;
    if (!(Date.parse(row.lease_expires_at) <= now.getTime() && Date.parse(row.updated_at) <= cutoff
      && (!row.last_event_at || Date.parse(row.last_event_at) <= cutoff))) return;
    if (row.status === "running" && !await confirmedStopped(env, row.github_run_id, cutoff)) return;

    // A callback, heartbeat or new lease may have won while GitHub was responding.
    // Recheck ownership and progress in the same write as the failure transition.
    await db.prepare(`UPDATE app_scan_jobs SET status='failed',lifecycle_stage='failed',
      error='The worker stopped without a scan report.',completed_at=?,updated_at=?,last_event_at=?
      WHERE id=? AND status=? AND updated_at=? AND last_event_at IS ? AND github_run_id IS ?
        AND NOT EXISTS (SELECT 1 FROM app_scan_reports WHERE job_id=app_scan_jobs.id)
        AND EXISTS (SELECT 1 FROM app_scan_batch_slots s
          JOIN app_scan_batch_attempts a ON a.id=s.attempt_id
          JOIN app_scan_batch_items i ON i.id=a.batch_item_id AND i.current_attempt_id=a.id
          WHERE a.id=? AND a.creates_job=1 AND a.scan_job_id=app_scan_jobs.id
            AND s.lease_token=? AND s.lease_expires_at<=?)`)
      .bind(timestamp, timestamp, timestamp, row.job_id, row.status, row.updated_at, row.last_event_at,
        row.github_run_id, row.attempt_id, row.lease_token, timestamp).run();
  }
  await reconcileBatchJob(db, row.job_id, now);
}

export async function recoverBatchScans(db: PrivateDatabase, env: Environment, now = new Date()) {
  const { results } = await db.prepare(`
    SELECT s.attempt_id,s.lease_token,s.lease_expires_at,a.next_dispatch_at,
      j.id AS job_id,j.status,j.github_run_id,j.updated_at,j.last_event_at,r.scan_id
    FROM app_scan_batch_slots s
    JOIN app_scan_batch_attempts a ON a.id=s.attempt_id AND a.creates_job=1
    JOIN app_scan_batch_items i ON i.id=a.batch_item_id AND i.current_attempt_id=a.id
    JOIN app_scan_jobs j ON j.id=a.scan_job_id
    LEFT JOIN app_scan_reports r ON r.job_id=j.id
  `).all<Reservation>();
  // A shared attempt may outlive the originating job's lease, or reference a
  // single scan that never took a batch slot. Only read terminal results here.
  const shared = await db.prepare(`
    SELECT DISTINCT j.id FROM app_scan_batch_attempts a
    JOIN app_scan_batch_items i ON i.id=a.batch_item_id AND i.current_attempt_id=a.id
    JOIN app_scan_jobs j ON j.id=a.scan_job_id
    WHERE a.creates_job=0 AND a.status IN ('reserved','dispatched','scanning')
      AND j.status IN ('complete','failed')
      AND NOT EXISTS (SELECT 1 FROM app_scan_batch_attempts origin
        JOIN app_scan_batch_slots s ON s.attempt_id=origin.id WHERE origin.scan_job_id=j.id)
    LIMIT 10
  `).all<{ id: string }>();
  const outcomes = await Promise.allSettled([
    ...results.map(row => recoverReservation(db, env, row, now)),
    ...shared.results.map(row => reconcileBatchJob(db, row.id, now)),
  ]);
  // Preserve the failed reservation for review while letting unrelated work advance.
  await startBatchAdmission(db, env, now);
  if (outcomes.some(result => result.status === "rejected")) throw new Error("Batch reconciliation failed.");
}
