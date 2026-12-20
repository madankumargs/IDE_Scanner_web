import type { PrivateDatabase } from "../cloudflarePrivate";
import { dispatchGithubDeepScan } from "../cloudflareGithubDispatch";

const minute = 60_000;
const retryWindow = 10 * minute;

function value(raw: unknown) {
  return typeof raw === "string" ? raw.trim() : "";
}

function retryDelay(response: Response | null, count: number, now: number) {
  const backoff = Math.min(2 ** (count - 1), 30) * minute;
  if (!response) return backoff;
  if (response.ok) return retryWindow;
  const seconds = Number(response.headers.get("retry-after"));
  const reset = response.headers.get("x-ratelimit-remaining") === "0"
    ? Number(response.headers.get("x-ratelimit-reset")) * 1000 - now : 0;
  const wait = response.status === 401 || (response.status === 403 && !seconds && !reset)
    ? retryWindow : 0;
  return Math.max(backoff, wait, Number.isFinite(seconds) ? seconds * 1000 : 0, Number.isFinite(reset) ? reset : 0);
}

export async function dispatchAttempt(
  db: PrivateDatabase,
  env: Record<string, unknown>,
  attemptId: string,
  now = new Date(),
): Promise<void> {
  const timestamp = now.toISOString();
  // Persist a recovery deadline before the network call. If the Worker exits
  // here, the same queued job becomes eligible again after the deadline.
  const attempt = await db.prepare(`
    UPDATE app_scan_batch_attempts
    SET dispatch_count=dispatch_count+1, last_dispatch_at=?, next_dispatch_at=?
    WHERE id=? AND creates_job=1 AND status IN ('reserved','dispatched')
      AND (next_dispatch_at IS NULL OR next_dispatch_at<=?)
      AND EXISTS (SELECT 1 FROM app_scan_jobs j WHERE j.id=scan_job_id AND j.status='queued')
      AND EXISTS (SELECT 1 FROM app_scan_batch_slots s WHERE s.attempt_id=app_scan_batch_attempts.id)
      AND EXISTS (SELECT 1 FROM app_scan_batch_items i WHERE i.id=batch_item_id AND i.current_attempt_id=app_scan_batch_attempts.id)
    RETURNING scan_job_id, batch_item_id, dispatch_count
  `).bind(timestamp, new Date(now.getTime() + retryWindow).toISOString(), attemptId, timestamp)
    .first<{ scan_job_id: string; batch_item_id: string; dispatch_count: number }>();
  if (!attempt) return;

  const token = value(env.GITHUB_ACTIONS_TOKEN);
  const owner = value(env.GITHUB_REPO_OWNER) || "preethamak";
  const repository = value(env.GITHUB_SCANNER_REPO) || "IDE_Scanner";
  // A transport error can follow an accepted dispatch. Keep the slot and the
  // original job ID so that any subsequent workers contend for the same claim.
  const response = token
    ? await dispatchGithubDeepScan({ token, owner, repository }, attempt.scan_job_id).catch(() => null)
    : null;
  const accepted = response?.ok === true;
  const error = accepted ? null : !token ? "dispatch_unconfigured"
    : response ? `dispatch_http_${response.status}` : "dispatch_uncertain";
  const details = response?.status === 200 ? await response.json().catch(() => null) : null;
  const run = Number(details?.workflow_run_id);
  const runId = Number.isSafeInteger(run) && run > 0 ? run : null;
  const delay = token ? retryDelay(response, attempt.dispatch_count, now.getTime()) : retryWindow;
  const next = new Date(now.getTime() + delay).toISOString();

  // A claim or callback may have arrived while GitHub was responding.
  const writes = [db.prepare(`
    UPDATE app_scan_batch_attempts
    SET status=CASE WHEN ? THEN 'dispatched' ELSE status END,
        github_run_id=COALESCE(?,github_run_id), next_dispatch_at=?, error_code=?
    WHERE id=? AND dispatch_count=? AND status IN ('reserved','dispatched')
      AND EXISTS (SELECT 1 FROM app_scan_jobs j WHERE j.id=scan_job_id AND j.status='queued')
  `).bind(Number(accepted), runId, next, error, attemptId, attempt.dispatch_count)];
  if (accepted) {
    writes.push(
      db.prepare(`UPDATE app_scan_batch_items SET status='dispatched'
        WHERE id=? AND current_attempt_id=? AND status='reserved'
          AND EXISTS (SELECT 1 FROM app_scan_batch_attempts WHERE id=? AND dispatch_count=? AND status='dispatched')`)
        .bind(attempt.batch_item_id, attemptId, attemptId, attempt.dispatch_count),
      db.prepare(`UPDATE app_scan_jobs SET lifecycle_stage='dispatched',dispatch_count=dispatch_count+1,updated_at=?,last_event_at=?
        WHERE id=? AND status='queued'
          AND EXISTS (SELECT 1 FROM app_scan_batch_attempts WHERE id=? AND dispatch_count=? AND status='dispatched')`)
        .bind(timestamp, timestamp, attempt.scan_job_id, attemptId, attempt.dispatch_count),
    );
  }
  await db.batch(writes);
}
