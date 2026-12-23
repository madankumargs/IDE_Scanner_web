import { isD1ReadLimit } from "./d1ReadLimit";
import { serviceDb } from "@/lib/supabase";
import { cloudflarePrivateAvailable } from "@/lib/cloudflareDeepScan";
import { getCloudflareRunnerHeartbeat } from "@/lib/cloudflareRunnerStatus";
import { privateDb } from "@/lib/cloudflarePrivate";
import { runtimeEnv } from "@/lib/runtimeEnv";

export type DeepScanHealth = {
  accepting_requests: boolean;
  status: "ready" | "runner_delayed" | "configuration_unavailable" | "storage_unavailable";
  last_seen_at: string | null;
};

export async function getDeepScanHealth(): Promise<DeepScanHealth> {
  if (cloudflarePrivateAvailable()) {
    if (!runtimeEnv("GITHUB_ACTIONS_TOKEN")) return { accepting_requests: false, status: "configuration_unavailable", last_seen_at: null };
    try {
      const db = privateDb();
      const [lastSeen, activeJob, failedJob] = await Promise.all([
        getCloudflareRunnerHeartbeat(db),
        db
          .prepare("SELECT status,started_at FROM app_scan_jobs WHERE status IN ('queued','running') ORDER BY created_at LIMIT 1")
          .first<{ status?: string; started_at?: string | null }>(),
        db
          .prepare("SELECT completed_at FROM app_scan_jobs WHERE status='failed' ORDER BY completed_at DESC LIMIT 1")
          .first<{ completed_at?: string | null }>(),
      ]);
      // Deep Scan is an on-demand worker. An empty queue is a healthy idle
      // state; requiring a heartbeat during idle periods made the public
      // status page report a false degradation after the last canary ended.
      const recentFailure = failedJob?.completed_at
        ? Date.now() - new Date(String(failedJob.completed_at)).getTime() < 15 * 60_000
        : false;
      if (!activeJob) return { accepting_requests: true, status: recentFailure ? "runner_delayed" : "ready", last_seen_at: lastSeen };
      const recent = lastSeen ? Date.now() - new Date(lastSeen).getTime() < 12 * 60_000 : false;
      const activeRun = activeJob.status === "running" && activeJob.started_at
        ? Date.now() - new Date(String(activeJob.started_at)).getTime() < 25 * 60_000
        : false;
      return { accepting_requests: true, status: recent || activeRun ? "ready" : "runner_delayed", last_seen_at: lastSeen };
    } catch (error) {
      if (isD1ReadLimit(error)) return { accepting_requests: false, status: "storage_unavailable", last_seen_at: null };
      return { accepting_requests: true, status: "runner_delayed", last_seen_at: null };
    }
  }
  if (!process.env.SCAN_RUNNER_SECRET || !process.env.GITHUB_ACTIONS_TOKEN) {
    return { accepting_requests: false, status: "configuration_unavailable", last_seen_at: null };
  }
  let result: { data: { last_seen_at?: string | null } | null; error: unknown };
  try {
    result = await serviceDb().from("scan_runner_status").select("last_seen_at").eq("id", "github-actions").maybeSingle();
  } catch {
    return { accepting_requests: false, status: "configuration_unavailable", last_seen_at: null };
  }
  // GitHub schedules are best-effort. A delayed heartbeat must not prevent a valid
  // signed-in user from queueing work for the next runner invocation.
  if (result.error || !result.data?.last_seen_at) return { accepting_requests: true, status: "runner_delayed", last_seen_at: null };
  const lastSeen = String(result.data.last_seen_at);
  const recent = Date.now() - new Date(lastSeen).getTime() < 12 * 60_000;
  return { accepting_requests: true, status: recent ? "ready" : "runner_delayed", last_seen_at: lastSeen };
}
