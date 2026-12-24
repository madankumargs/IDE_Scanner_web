import { compactArtifactIdentity, compactPublicCoverage } from "./publicReportEvidence.mjs";
import { recordedScores } from "./reportScores";
import { readStoredReportJson } from "./cloudflareReportJson";
import { reportObjectBucket, writableReportObjectBucket } from "./cloudflareReportObjectBucket";
import { parseReportObjectMarker, readReportObject, stageReportObject } from "../scripts/cloudflare-report-object-storage.mjs";
import "server-only";
import { cache } from "react";
import { registryAssets, registryProductAsset } from "./registryAssets";

import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { legacyScanDb, parseCookies, privateDb, newId, nowIso, requestIsSecure, sessionHash, type AppAuthUser, type PrivateDatabase } from "@/lib/cloudflarePrivate";
import { runtimeEnv } from "@/lib/runtimeEnv";
import { deepScanSupportError, resolveMarketplaceExtension, type MarketplaceRegistry } from "@/lib/marketplace";
import { DeepScanUnsupportedError } from "@/lib/deepScanSupport";
import { getCloudflareRegistryCatalogExtension, getCloudflareRegistryProduct } from "@/lib/cloudflareRegistry";
import { markCloudflareRunnerClaimed, markCloudflareRunnerCompleted, markCloudflareRunnerError, recordCloudflareRunnerHeartbeat } from "@/lib/cloudflareRunnerStatus";
import { dispatchGithubDeepScan } from "@/lib/cloudflareGithubDispatch";
import { publicCanonicalError } from "@/lib/publicCanonicalContract";
import { hasAccuracyGateAttestation } from "@/lib/publicationHealth";
import { GUEST_TRIAL_LIMIT, GUEST_TRIAL_WINDOW_DAYS, guestTrialLimit } from "@/lib/guestTrialOffer";

type Row = Record<string, unknown>;
type Bundle = { metadata?: Row; extensions?: Row | Row[] };
const GUEST_TRIAL_COOKIE = "gr_trial";
const MAX_STORED_PREVIEWS = 4;
const MAX_STORED_PREVIEW_CHARS = 8_192;
const MAX_STORED_FILE_ROWS = 2_000;
const MAX_INLINE_REPORT_CHARS = 80_000;
const REPORT_CHUNK_CHARS = 100_000;
export type CloudflareCanonicalJobInput = {
  extension_id: string;
  version: string;
  scan_purpose: "benchmark" | "public_intelligence";
  scanner_build: string;
  target_platform: string;
};

export function cloudflarePrivateAvailable(): boolean {
  try { privateDb(); return true; } catch { return false; }
}

export type GuestTrialStatus = { available: boolean; remaining: number; limit: number; window_days: number };

export function guestTrialToken(request: Request): string {
  return parseCookies(request.headers.get("cookie") || "")[GUEST_TRIAL_COOKIE] || "";
}

export function guestTrialCookie(token: string, maxAge = GUEST_TRIAL_WINDOW_DAYS * 24 * 60 * 60, request?: Request): string {
  const secure = request ? requestIsSecure(request) : true;
  return `${GUEST_TRIAL_COOKIE}=${encodeURIComponent(token)}; Max-Age=${maxAge}; Path=/; HttpOnly;${secure ? " Secure;" : ""} SameSite=Lax`;
}

export async function cloudflareGuestTrialStatus(request: Request): Promise<GuestTrialStatus> {
  const db = privateDb();
  const trialKey = requesterHash(request);
  const row = await db.prepare("SELECT scan_count,window_started_at FROM app_guest_scan_trials WHERE trial_key=? LIMIT 1").bind(trialKey).first<Row>();
  const expired = !row || !withinGuestTrialWindow(String(row.window_started_at || ""));
  const used = expired ? 0 : Number(row?.scan_count || 0);
  const limit = guestTrialLimit(request);
  return { available: used < limit, remaining: Math.max(0, limit - used), limit, window_days: GUEST_TRIAL_WINDOW_DAYS };
}

export async function getCloudflareGuestJob(jobId: string, token: string): Promise<Row | null> {
  if (!token) return null;
  return privateDb().prepare("SELECT j.* FROM app_scan_jobs j JOIN app_guest_scan_access a ON a.job_id=j.id WHERE j.id=? AND a.token_hash=? LIMIT 1").bind(jobId, sessionHash(token)).first<Row>();
}

export async function getCloudflareGuestJobForRelease(extensionId: string, version: string, token: string): Promise<Row | null> {
  if (!token) return null;
  return privateDb().prepare("SELECT j.* FROM app_scan_jobs j JOIN app_guest_scan_access a ON a.job_id=j.id WHERE j.extension_id=? AND j.version=? AND a.token_hash=? ORDER BY j.created_at DESC LIMIT 1").bind(extensionId, version, sessionHash(token)).first<Row>();
}

// Only publication jobs can be rebound. Private report access depends on preserving the job purpose.
const canonicalWork = "requested_by IS NULL AND scan_purpose IN ('benchmark','public_intelligence')";
const missingBatchAttempts = /no such table: (?:main\.)?app_scan_batch_attempts\b/i;

export async function enqueueCloudflareCanonicalJobs(jobs: readonly CloudflareCanonicalJobInput[]): Promise<Row[]> {
  const db = privateDb();
  const queued: Row[] = [];
  for (const requested of jobs) {
    const product = await getCloudflareRegistryProduct<{ extension?: Row }>(requested.extension_id);
    let canonicalExtensionId = String(product?.extension?.id || product?.extension?.extension_id || requested.extension_id);
    if (!product?.extension) {
      try { canonicalExtensionId = (await resolveMarketplaceExtension(requested.extension_id)).extension_id; } catch { /* validation below returns a useful error */ }
    }
    if (!canonicalExtensionId) throw new Error(`Extension ${requested.extension_id} is not available in the public registry.`);
    const active = await db.prepare(`SELECT * FROM app_scan_jobs WHERE extension_id=? AND version=? AND profile='deep'
      AND ${canonicalWork} AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1`).bind(canonicalExtensionId, requested.version).first<Row>();
    if (active) {
      const activeBuild = String(active.expected_scanner_build || "");
      const activeTargetPlatform = String(active.target_platform || "");
      if (activeBuild === requested.scanner_build && activeTargetPlatform === requested.target_platform) {
        queued.push({ ...active, deduplicated: true });
        continue;
      }
      if (String(active.status) === "running") throw new Error(`A different scanner build or target platform is already analyzing ${canonicalExtensionId}@${requested.version}.`);
      const now = nowIso();
      await db.prepare(`UPDATE app_scan_jobs SET expected_scanner_build=?,scan_purpose=?,target_platform=?,requester_hash=?,updated_at=?,last_event_at=?
        WHERE id=? AND status='queued' AND ${canonicalWork}`).bind(requested.scanner_build, requested.scan_purpose, requested.target_platform, `canonical-${requested.scan_purpose}`, now, now, String(active.id)).run();
      await addCloudflareScanEvent(String(active.id), "queued", "rebound", { scanner_build: requested.scanner_build, scan_purpose: requested.scan_purpose, target_platform: requested.target_platform });
      queued.push({ ...active, expected_scanner_build: requested.scanner_build, scan_purpose: requested.scan_purpose, target_platform: requested.target_platform, deduplicated: true });
      continue;
    }
    const id = newId();
    const now = nowIso();
    await db.prepare(`INSERT INTO app_scan_jobs(id,extension_id,version,profile,status,lifecycle_stage,requester_hash,scan_purpose,expected_scanner_build,target_platform,created_at,updated_at,last_event_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, canonicalExtensionId, requested.version, "deep", "queued", "queued", `canonical-${requested.scan_purpose}`, requested.scan_purpose, requested.scanner_build, requested.target_platform, now, now, now).run();
    await addCloudflareScanEvent(id, "queued", "canonical_created", { extension_id: canonicalExtensionId, version: requested.version, scan_purpose: requested.scan_purpose, scanner_build: requested.scanner_build });
    queued.push({ id, extension_id: canonicalExtensionId, version: requested.version, scan_purpose: requested.scan_purpose, status: "queued", deduplicated: false });
  }
  return queued;
}

export async function queueCloudflareDeepScan(extensionId: string, requestedVersion: string | undefined, request: Request, user: AppAuthUser, force = false, scanPurpose: "user_request" | "team_badge" = "user_request"): Promise<Row> {
  const db = privateDb();
  const catalog = await getCloudflareRegistryCatalogExtension<{ id?: string; latest_version?: string }>(extensionId);
  // The D1 catalog knows identity and version, but it does not certify that a
  // Marketplace package contains the VS Code manifest required by Deep Scan.
  // Always make a best-effort registry lookup for that capability gate.
  const marketplace = await resolveMarketplaceExtension(extensionId).catch(() => null);
  const supportError = deepScanSupportError(marketplace);
  if (supportError) throw new DeepScanUnsupportedError(supportError);
  const canonicalExtensionId = String(catalog?.id || marketplace?.extension_id || extensionId);
  const version = requestedVersion || String(marketplace?.version || catalog?.latest_version || "");
  if (!version) throw new Error("No published version is available for this extension.");
  const active = await db.prepare("SELECT * FROM app_scan_jobs WHERE extension_id=? AND version=? AND profile='deep' AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1").bind(canonicalExtensionId, version).first<Row>();
  if (active) {
    const expectedBuild = String(active.expected_scanner_build || "").trim().toLowerCase();
    const safeToReuse = String(active.status) === "queued" && !expectedBuild
      ? true
      : Boolean(expectedBuild && await cloudflareReleaseBuildIsCurrent(db, expectedBuild));
    if (safeToReuse) {
      await subscribeCloudflareJob(String(active.id), user.id);
      const dispatched = String(active.status) === "queued" ? await dispatchCloudflareDeepScan(String(active.id), 120) : false;
      return withCloudflareReportUrl({ ...active, deduplicated: true, dispatch: dispatched ? "started" : "scheduled" });
    }
  }
  if (!force) {
    const scanId = await reusableCloudflareScanId(db, canonicalExtensionId, version);
    if (scanId) return withCloudflareReportUrl({ status: "complete", scan_id: scanId, reused: true, extension_id: canonicalExtensionId, version });
  }
  const since = new Date(Date.now() - 86_400_000).toISOString();
  // Batch-originated jobs stay exempt even when new batch submissions are paused.
  // A batch that joins a pre-existing single scan does not change its origin.
  const countJobs = "SELECT COUNT(*) AS count FROM app_scan_jobs j WHERE j.requested_by=? AND j.created_at>=?";
  let usage: { count: number } | null;
  try {
    usage = await db.prepare(`${countJobs} AND NOT EXISTS (
      SELECT 1 FROM app_scan_batch_attempts a WHERE a.scan_job_id=j.id AND a.creates_job=1
    )`).bind(user.id, since).first<{ count: number }>();
  } catch (error) {
    // Only databases awaiting migration 0021 need the original quota query.
    if (!missingBatchAttempts.test(String(error))) throw error;
    usage = await db.prepare(countJobs).bind(user.id, since).first<{ count: number }>();
  }
  if (!usage || !Number.isSafeInteger(usage.count) || usage.count < 0) throw new Error("Deep Scan usage unavailable.");
  if (usage.count >= 10) throw new Error("Daily Deep Scan limit reached.");
  const id = randomUUID();
  const createdAt = nowIso();
  const requester = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const requesterHash = createHash("sha256").update(`${runtimeEnv("SCAN_RATE_LIMIT_SECRET") || "ide-scanner"}:${requester}`).digest("hex");
  await db.prepare(`INSERT INTO app_scan_jobs(id,extension_id,version,profile,status,lifecycle_stage,requested_by,requester_hash,scan_purpose,created_at,updated_at,last_event_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, canonicalExtensionId, version, "deep", "queued", "queued", user.id, requesterHash, scanPurpose, createdAt, createdAt, createdAt).run();
  await subscribeCloudflareJob(id, user.id);
  await addCloudflareScanEvent(id, "queued", "created", { extension_id: canonicalExtensionId, version, requested_by: user.id });
  let dispatched = false;
  try {
    dispatched = await dispatchCloudflareDeepScan(id);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The Deep Scan worker could not be started.";
    await failCloudflareDispatch(db, id, message);
    throw new Error(message);
  }
  return withCloudflareReportUrl({ id, extension_id: canonicalExtensionId, version, profile: "deep", status: "queued", lifecycle_stage: dispatched ? "dispatched" : "queued", dispatch: dispatched ? "started" : "scheduled" });
}

export class GuestTrialLimitError extends Error {
  constructor(limit = GUEST_TRIAL_LIMIT) {
    super(`Your ${limit}-scan free trial is used up. Create a free GuardRails workspace to save your history and monitor releases.`);
    this.name = "GuestTrialLimitError";
  }
}

export async function queueCloudflareGuestDeepScan(extensionId: string, requestedVersion: string | undefined, request: Request, trialToken: string, force = false): Promise<Row> {
  if (!trialToken) throw new Error("A trial session is required.");
  const db = privateDb();
  const trialKey = requesterHash(request);
  const trial = await cloudflareGuestTrialStatus(request);
  const catalog = await getCloudflareRegistryCatalogExtension<{ id?: string; latest_version?: string }>(extensionId);
  const marketplace = await resolveMarketplaceExtension(extensionId).catch(() => null);
  const supportError = deepScanSupportError(marketplace);
  if (supportError) throw new DeepScanUnsupportedError(supportError);
  const canonicalExtensionId = String(catalog?.id || marketplace?.extension_id || extensionId);
  const version = requestedVersion || String(marketplace?.version || catalog?.latest_version || "");
  if (!version) throw new Error("No published version is available for this extension.");
  const scanId = !force ? await reusableCloudflareScanId(db, canonicalExtensionId, version) : null;
  if (scanId) return withCloudflareReportUrl({ status: "complete", scan_id: scanId, reused: true, extension_id: canonicalExtensionId, version, trial_remaining: trial.remaining });
  if (!trial.available) throw new GuestTrialLimitError(trial.limit);
  const tokenHash = sessionHash(trialToken);
  const active = await db.prepare("SELECT j.* FROM app_scan_jobs j WHERE j.extension_id=? AND j.version=? AND j.profile='deep' AND j.status IN ('queued','running') AND EXISTS (SELECT 1 FROM app_guest_scan_access a WHERE a.job_id=j.id AND a.token_hash=?) ORDER BY j.created_at DESC LIMIT 1").bind(canonicalExtensionId, version, tokenHash).first<Row>();
  if (active) return withCloudflareReportUrl({ ...active, deduplicated: true, trial_remaining: trial.remaining });
  const id = newId();
  const createdAt = nowIso();
  await consumeGuestTrial(trialKey, createdAt, guestTrialLimit(request));
  await db.batch([
    db.prepare("INSERT INTO app_scan_jobs(id,extension_id,version,profile,status,lifecycle_stage,requester_hash,scan_purpose,created_at,updated_at,last_event_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(id, canonicalExtensionId, version, "deep", "queued", "queued", trialKey, "guest_trial", createdAt, createdAt, createdAt),
    db.prepare("INSERT INTO app_guest_scan_access(job_id,token_hash,trial_key,created_at) VALUES(?,?,?,?)").bind(id, tokenHash, trialKey, createdAt),
  ]);
  await addCloudflareScanEvent(id, "queued", "guest_trial_created", { extension_id: canonicalExtensionId, version });
  let dispatched = false;
  try {
    dispatched = await dispatchCloudflareDeepScan(id);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The Deep Scan worker could not be started.";
    await failCloudflareDispatch(db, id, message);
    throw new Error(message);
  }
  return { id, extension_id: canonicalExtensionId, version, profile: "deep", status: "queued", lifecycle_stage: dispatched ? "dispatched" : "queued", dispatch: dispatched ? "started" : "scheduled", trial_remaining: Math.max(0, trial.remaining - 1) };
}

export async function dispatchCloudflareDeepScan(jobId: string, minimumIntervalSeconds = 0): Promise<boolean> {
  const db = privateDb();
  let job: Row | null;
  try {
    job = await db.prepare(`SELECT dispatch_count,updated_at,status,
      EXISTS(SELECT 1 FROM app_scan_batch_attempts WHERE scan_job_id=j.id AND creates_job=1) AS batch_owned
      FROM app_scan_jobs j WHERE j.id=?`).bind(jobId).first<Row>();
  } catch (error) {
    if (!missingBatchAttempts.test(String(error))) throw error;
    job = await db.prepare("SELECT dispatch_count,updated_at,status FROM app_scan_jobs WHERE id=?").bind(jobId).first<Row>();
  }
  if (!job) throw new Error("Scan job was not found.");
  // A single-scan subscriber must not bypass the batch coordinator's dispatch backoff.
  if (job.batch_owned) return false;
  const token = runtimeEnv("GITHUB_ACTIONS_TOKEN");
  if (!token) throw new Error("Deep Scan dispatch is not configured.");
  const last = job.updated_at ? new Date(String(job.updated_at)).getTime() : 0;
  if (minimumIntervalSeconds > 0 && Number(job.dispatch_count || 0) > 0 && Date.now() - last < minimumIntervalSeconds * 1000) return false;
  const owner = runtimeEnv("GITHUB_REPO_OWNER") || "preethamak";
  const repository = runtimeEnv("GITHUB_SCANNER_REPO") || "IDE_Scanner";
  const response = await dispatchGithubDeepScan({ token, owner, repository }, jobId);
  if (!response.ok) {
    // The workflow also runs on a five-minute schedule. A token that can read
    // the repository but cannot dispatch workflows returns 401/403 here; the
    // queued job must stay retryable so the scheduled runner can claim it.
    if (response.status === 401 || response.status === 403) {
      await addCloudflareScanEvent(jobId, "queued", "dispatch_deferred", { error: `GitHub workflow dispatch unavailable (${response.status}).`, repository: `${owner}/${repository}` });
      return false;
    }
    throw new Error(`Deep Scan dispatch failed (${response.status}).`);
  }
  const now = nowIso();
  await db.prepare("UPDATE app_scan_jobs SET dispatch_count=dispatch_count+1,lifecycle_stage='dispatched',updated_at=?,last_event_at=? WHERE id=?").bind(now, now, jobId).run();
  await addCloudflareScanEvent(jobId, "dispatched", "dispatch_accepted", { repository: `${owner}/${repository}` });
  return true;
}

export async function cloudflareScanProgress(job: Row): Promise<Row> {
  const db = privateDb();
  const events = await db.prepare("SELECT stage,event_type,detail_json,created_at FROM app_scan_job_events WHERE job_id=? ORDER BY created_at DESC LIMIT 12").bind(String(job.id)).all<Row>();
  const report = await db.prepare("SELECT scan_id FROM app_scan_reports WHERE job_id=? LIMIT 1").bind(String(job.id)).first<Row>();
  const runId = Number(job.github_run_id || 0);
  const owner = runtimeEnv("GITHUB_REPO_OWNER") || "preethamak";
  const repository = runtimeEnv("GITHUB_SCANNER_REPO") || "IDE_Scanner";
  const eventsPayload = events.results.map((event) => ({ ...event, detail: parseJson(event.detail_json) }));
  return withCloudflareReportUrl({ ...job, scan_id: report?.scan_id ? String(report.scan_id) : null, queue_position: 0, github_run_url: Number.isSafeInteger(runId) && runId > 0 ? `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/actions/runs/${runId}` : null, events: eventsPayload });
}

export async function claimCloudflareJob(input: { runnerId: string; jobId: string | null; githubRunId: number | null; githubSha: string }): Promise<Row | null> {
  const db = privateDb();
  const scannerBuild = input.githubSha.trim().toLowerCase();
  const now = nowIso();
  // Claim and select in one write statement. The previous SELECT-then-UPDATE
  // sequence made every worker read the queue twice and allowed concurrent
  // workers to race over the same oldest row. UPDATE ... RETURNING is both
  // atomic and materially cheaper under D1's row-read limits.
  const claimedJobColumns = "id,extension_id,version,target_platform,scan_purpose,expected_scanner_build";
  const statement = input.jobId
    ? `UPDATE app_scan_jobs
       SET status='running',lifecycle_stage='running',runner_id=?,github_run_id=?,attempt_count=attempt_count+1,started_at=COALESCE(started_at,?),updated_at=?,last_event_at=?
       WHERE id=? AND status='queued' AND expected_scanner_build=?
       RETURNING ${claimedJobColumns}`
    : `UPDATE app_scan_jobs
       SET status='running',lifecycle_stage='running',expected_scanner_build=COALESCE(expected_scanner_build,?),runner_id=?,github_run_id=?,attempt_count=attempt_count+1,started_at=COALESCE(started_at,?),updated_at=?,last_event_at=?
       WHERE id=(SELECT id FROM app_scan_jobs WHERE status='queued' AND expected_scanner_build=? ORDER BY created_at LIMIT 1)
       AND status='queued'
       RETURNING ${claimedJobColumns}`;
  const values = input.jobId
    ? [input.runnerId, input.githubRunId, now, now, now, input.jobId, scannerBuild]
    : [scannerBuild, input.runnerId, input.githubRunId, now, now, now, scannerBuild];
  let job = await db.prepare(statement).bind(...values).first<Row>();
  if (!job && input.jobId) {
    // User-created jobs may be explicitly targeted before a build is bound.
    // Bind them only when the id is exact and still queued; never broaden the
    // canonical/public path with an OR predicate.
    const unboundExplicitStatement = `UPDATE app_scan_jobs
       SET status='running',lifecycle_stage='running',expected_scanner_build=?,runner_id=?,github_run_id=?,attempt_count=attempt_count+1,started_at=COALESCE(started_at,?),updated_at=?,last_event_at=?
       WHERE id=? AND status='queued' AND expected_scanner_build IS NULL
       RETURNING ${claimedJobColumns}`;
    job = await db.prepare(unboundExplicitStatement).bind(scannerBuild, input.runnerId, input.githubRunId, now, now, now, input.jobId).first<Row>();
  }
  if (!job && !input.jobId) {
    // User-created jobs may not yet be bound to a scanner build. Keep that
    // compatibility path separate so publication workers never scan the whole
    // queue through an OR predicate that defeats the claim index.
    const unboundStatement = `UPDATE app_scan_jobs
       SET status='running',lifecycle_stage='running',expected_scanner_build=?,runner_id=?,github_run_id=?,attempt_count=attempt_count+1,started_at=COALESCE(started_at,?),updated_at=?,last_event_at=?
       WHERE id=(SELECT id FROM app_scan_jobs WHERE status='queued' AND expected_scanner_build IS NULL ORDER BY created_at LIMIT 1)
       AND status='queued'
       RETURNING ${claimedJobColumns}`;
    job = await db.prepare(unboundStatement).bind(scannerBuild, input.runnerId, input.githubRunId, now, now, now).first<Row>();
  }
  if (!job) {
    // Queue ownership is the correctness boundary. Record an empty-worker
    // heartbeat only after the claim attempt so telemetry cannot consume the
    // last available D1 read before an eligible job is claimed.
    try { await recordCloudflareRunnerHeartbeat(db, input.runnerId, now); } catch (error) {
      console.error("Cloudflare runner heartbeat failed", error);
    }
    return null;
  }
  try {
    await recordCloudflareRunnerHeartbeat(db, input.runnerId, now);
    await markCloudflareRunnerClaimed(db, now);
    await addCloudflareScanEvent(String(job.id), "running", "claimed", { runner_id: input.runnerId, scanner_build: input.githubSha });
  } catch (error) {
    // The atomic claim is the correctness boundary. Observability writes are
    // best effort so a telemetry quota cannot strand a job after it is running.
    console.error("Cloudflare runner claim telemetry failed", error);
  }
  return job;
}

export async function saveCloudflareScanResult(jobId: string, bundle: Bundle): Promise<string> {
  const db = privateDb();
  const state = await db
    .prepare(`SELECT j.*,r.scan_id AS existing_scan_id
              FROM app_scan_jobs j
              LEFT JOIN app_scan_reports r ON r.job_id=j.id
              WHERE j.id=?
              LIMIT 1`)
    .bind(jobId)
    .first<Row>();
  // GitHub retries callbacks after a network timeout. The first request may
  // have committed the report even when the runner never received its 200
  // response, so a replay must be a successful no-op.
  if (state?.existing_scan_id) return String(state.existing_scan_id);
  const job = state;
  if (!job) throw new Error("Scan job was not found.");
  const detail = singleExtension(bundle.extensions);
  if (!detail) throw new Error("Scanner bundle must contain exactly one extension detail.");
  const metadata = jsonObject(bundle.metadata);
  const scanPurpose = String(job.scan_purpose || "");
  if (["public_intelligence", "benchmark"].includes(scanPurpose)) {
    const expectedBuild = String(job.expected_scanner_build || "").trim().toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(expectedBuild)) throw new Error("Public scans require a job-bound scanner build.");
    const canonicalError = publicCanonicalError(true, String(metadata.schema_version || "").trim(), detail, metadata, expectedBuild, String(job.extension_id || ""), String(job.version || ""));
    if (canonicalError) throw new Error(canonicalError);
  }
  const identity = jsonObject(detail.artifact_identity);
  const extensionId = String(detail.extension_id || identity.extension_id || job.extension_id || "");
  const version = String(detail.version || identity.version || job.version || "");
  const artifactSha = String(identity.sha256 || detail.artifact_sha256 || "");
  if (!extensionId || !version || !artifactSha) throw new Error("Bundle is missing immutable artifact identity.");
  if (String(job.extension_id).toLowerCase() !== extensionId.toLowerCase() || String(job.version) !== version) throw new Error("Scanner result does not match the claimed artifact.");
  const scanId = randomUUID();
  const now = nowIso();
  const compacted = compactCloudflareBundle(bundle, scanPurpose);
  const reportJson = JSON.stringify(compacted.bundle);
  // The bucket write/read-back precedes the atomic report/job completion in
  // D1. Disabling the opt-in only disables new object writes, not reads.
  const objectBucket = writableReportObjectBucket();
  const reportChunks = objectBucket ? [] : splitReportText(reportJson);
  const storedReportJson = objectBucket
    ? JSON.stringify(await stageReportObject(objectBucket, reportJson))
    : reportChunks.length > 1
    ? JSON.stringify({ chunked: true, chunk_count: reportChunks.length, sha256: createHash("sha256").update(reportJson).digest("hex") })
    : reportJson;
  const storedPreviews: StoredPreview[] = [];
  for (const preview of compacted.previews) {
    storedPreviews.push(objectBucket ? {
      ...preview,
      content: JSON.stringify(await stageReportObject(objectBucket, JSON.stringify(preview.content))),
    } : preview);
  }
  try {
    await db.batch([
      db.prepare("INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at) VALUES(?,?,?,?,?,?,?)").bind(scanId, jobId, extensionId, version, artifactSha, storedReportJson, now),
      ...(reportChunks.length > 1
        ? reportChunks.map((content, chunkIndex) => db.prepare("INSERT INTO app_scan_report_chunks(scan_id,chunk_index,content) VALUES(?,?,?)").bind(scanId, chunkIndex, content))
        : []),
      ...storedPreviews.map((preview) => db.prepare("INSERT OR REPLACE INTO app_scan_report_previews(scan_id,path,content,content_sha256,truncated,created_at) VALUES(?,?,?,?,?,?)").bind(scanId, preview.path, preview.content, preview.content_sha256, preview.truncated ? 1 : 0, now)),
      db.prepare("UPDATE app_scan_jobs SET status='complete',lifecycle_stage='completed',result_received_at=?,completed_at=?,updated_at=?,last_event_at=? WHERE id=?").bind(now, now, now, now, jobId),
      db.prepare("INSERT INTO app_scan_job_events(job_id,stage,event_type,detail_json,created_at) VALUES(?,?,?,?,?)").bind(jobId, "completed", "result_published", JSON.stringify({ scan_id: scanId }), now),
    ]);
  } catch (error) {
    // Two callback deliveries can race. Re-read after a unique-key failure so
    // both deliveries acknowledge the same durable report.
    if (!isDuplicateCloudflareReport(error)) throw error;
    const replayed = await db
      .prepare("SELECT scan_id FROM app_scan_reports WHERE job_id=? LIMIT 1")
      .bind(jobId)
      .first<Row>();
    if (replayed?.scan_id) return String(replayed.scan_id);
    throw error;
  }
  // Observability must never turn a durably published scan into a retryable
  // callback failure. The report and job transition above are the source of
  // truth; runner status is best-effort metadata.
  try { await markCloudflareRunnerCompleted(db, now); } catch { /* preserve the successful callback */ }
  return scanId;
}

export async function getCloudflareScanProduct(extensionId: string, version: string, scanId: string, publishedOnly = false): Promise<Row | null> {
  if (!cloudflarePrivateAvailable()) return null;
  return readCloudflareScanProduct(privateDb(), extensionId, version, scanId, publishedOnly);
}

/** Exact immutable public reports remain readable after a newer cohort is activated.
 *  Historical membership must attest the same extension, version, scan and digest.
 *  A primary ID is authoritative; do not substitute an archived collision. */
export async function getCloudflarePublishedScanProduct(extensionId: string, version: string, scanId: string): Promise<Row | null> {
  if (!cloudflarePrivateAvailable()) return null;
  const primary = privateDb();
  async function read(db: PrivateDatabase) {
    const member = await db.prepare(`
      SELECT report.extension_id,report.artifact_sha256
      FROM app_scan_reports report
      WHERE report.scan_id=? AND lower(report.extension_id)=lower(?) AND report.version=?
        AND EXISTS (
          SELECT 1 FROM app_scan_publication_releases release
          WHERE coalesce(release.activated_at,'')<>''
            AND coalesce(release.accuracy_gate_corpus_id,'')<>''
            AND coalesce(release.accuracy_gate_corpus_version,'')<>''
            AND length(coalesce(release.accuracy_gate_sha256,''))=64
            AND coalesce(release.accuracy_gate_sha256,'') NOT GLOB '*[^0-9a-f]*'
            AND EXISTS (
              SELECT 1 FROM app_scan_publication_release_reports member
              WHERE member.release_id=release.id AND member.scan_id=report.scan_id
                AND lower(member.extension_id)=lower(report.extension_id)
                AND member.version=report.version AND member.artifact_sha256=report.artifact_sha256
            )
        )
      LIMIT 1
    `).bind(scanId, extensionId, version).first<Row>();
    if (!member?.extension_id || !/^[a-f0-9]{64}$/i.test(String(member.artifact_sha256 || ""))) return null;
    const product = await readCloudflareScanProduct(db, String(member.extension_id), version, scanId);
    const scan = jsonObject(product?.scan);
    return scan.id === scanId && scan.version === version &&
      String(scan.extension_id || "").toLowerCase() === extensionId.toLowerCase() &&
      scan.artifact_sha256 === member.artifact_sha256 && ["complete", "incomplete", "failed"].includes(String(scan.analysis_status)) ? product : null;
  }
  const result = await read(primary);
  if (result || await primary.prepare("SELECT 1 FROM app_scan_reports WHERE scan_id=?").bind(scanId).first()) return result;
  const archive = legacyScanDb();
  return archive && archive !== primary ? read(archive) : null;
}

// A successful job only establishes that a report was stored. Require the same
// explicit evidence for displaying a completed analysis and for reusing it.
function storedAnalysisStatus(detail: Row, coverage: Row) {
  if (detail.analysis_status === "failed") return "failed";
  const percent = coverage.executable_file_coverage_percent ?? coverage.coverage_percent;
  return detail.analysis_status === "complete" && coverage.status === "complete"
    && coverage.required_providers_complete === true && percent === 100 ? "complete" : "incomplete";
}

async function readCloudflareScanProduct(db: PrivateDatabase, extensionId: string, version: string, scanId: string, publishedOnly = false): Promise<Row | null> {
  const query = publishedOnly
    ? `SELECT report.report_json,report.artifact_sha256,report.created_at
       FROM app_scan_reports report
       JOIN app_scan_publication_release_reports member ON member.scan_id=report.scan_id
         AND lower(member.extension_id)=lower(report.extension_id) AND member.version=report.version
         AND member.artifact_sha256=report.artifact_sha256
       JOIN app_scan_publication_releases release ON release.id=member.release_id
       WHERE report.scan_id=? AND lower(report.extension_id)=lower(?) AND report.version=?
         AND release.active=1
         AND coalesce(release.accuracy_gate_corpus_id,'')<>''
         AND coalesce(release.accuracy_gate_corpus_version,'')<>''
         AND length(coalesce(release.accuracy_gate_sha256,''))=64
         AND coalesce(release.accuracy_gate_sha256,'') NOT GLOB '*[^0-9a-f]*'
       LIMIT 1`
    : "SELECT report_json,artifact_sha256,created_at FROM app_scan_reports WHERE scan_id=? AND extension_id=? AND version=? LIMIT 1";
  const row = await db.prepare(query).bind(scanId, extensionId, version).first<Row>();
  const reportRow = row;
  if (!reportRow?.report_json) return null;
  const reportJson = await loadCloudflareReportJson(scanId, String(reportRow.report_json), db);
  if (!reportJson) return null;
  let bundle: Bundle;
  try { bundle = JSON.parse(reportJson) as Bundle; } catch { return null; }
  const detail = singleExtension(bundle.extensions);
  if (!detail) return null;
  const metadata = jsonObject(bundle.metadata);
  const coverage = jsonObject(detail.analysis_coverage);
  const analysisStatus = storedAnalysisStatus(detail, coverage);
  const complete = analysisStatus === "complete";
  // Blocking evidence survives incomplete analysis, but approval labels cannot.
  const retainVerdict = complete || detail.verdict === "malicious" || detail.verdict === "suspicious";
  const retainOutcome = complete || detail.public_outcome === "confirmed_threat" || detail.public_outcome === "preventive_block";
  const identity = jsonObject(detail.artifact_identity);
  const inventory = jsonObject(detail.artifact_inventory);
  // Source previews are retained in D1 for on-demand retrieval, but they are
  // not needed to render the report shell. Keeping them out of the server
  // component payload prevents large VSIX reports from exceeding Worker CPU
  // limits during React Flight serialization.
  const renderInventory = Object.fromEntries(Object.entries(inventory).filter(([key]) => key !== "source_previews"));
  const report = {
    id: scanId,
    job_id: null,
    extension_id: extensionId,
    version,
    artifact_sha256: String(reportRow.artifact_sha256 || identity.sha256 || ""),
    artifact_identity: compactArtifactIdentity(identity),
    profile: String(metadata.profile || "deep"),
    schema_version: String(metadata.schema_version || "unknown"),
    scanner_version: String(metadata.scanner_version || "unknown"),
    scanner_build: String(metadata.scanner_build || "unknown"),
    ruleset_version: String(metadata.ruleset_version || "unknown"),
    analysis_status: analysisStatus,
    decision: complete || detail.decision === "block" ? String(detail.decision || "incomplete") : "incomplete",
    decision_reason: String(detail.decision_reason || detail.verdict_reason || "Review scan evidence."),
    public_outcome: retainOutcome ? String(detail.public_outcome || "investigate") : "incomplete",
    decision_basis: String(detail.decision_basis || "deep_scan"),
    evidence_confidence: String(detail.evidence_confidence || "none"),
    capability_assessment: jsonObject(detail.capability_assessment),
    capabilities: jsonObject(detail.capabilities),
    security_dimensions: jsonObject(detail.security_dimensions),
    manifest: jsonObject(detail.manifest),
    artifact_inventory: renderInventory,
    baseline_diff: jsonObject(detail.baseline_diff),
    verdict: retainVerdict ? String(detail.verdict || "review") : "review",
    severity: String(detail.severity || "INFO"),
    ...recordedScores(detail),
    analysis_coverage: coverage,
    coverage_percent: Number(coverage.coverage_percent || 0),
    provider_coverage: jsonObject(coverage.providers),
    created_at: String(reportRow.created_at || metadata.created_at || nowIso()),
    scanned_at: String(metadata.created_at || reportRow.created_at || nowIso()),
  };
  const findings = array(detail.findings).map((item, index) => { const value = jsonObject(item); const evidenceType = String(value.evidence_type || "static"); return { id: `${String(value.finding_id || value.rule_id || "finding")}-${index}`, rule_id: String(value.rule_id || "unknown"), category: String(value.category || "unknown"), severity: String(value.effective_severity || value.severity || "INFO"), confidence: Number(value.confidence || 0), evidence_type: evidenceType, evidence_class: String(value.evidence_class || "weak"), actionability: String(value.actionability || "contextual"), summary: String(value.evidence_summary || "Scanner evidence"), recommendation: String(value.recommendation || ""), file_refs: Array.isArray(value.file_refs) ? value.file_refs : [], evidence: { ...jsonObject(value.evidence), evidence_type: evidenceType } }; });
  const files = array(inventory.files).map((item) => { const value = jsonObject(item); return { path: String(value.path || ""), sha256: String(value.sha256 || ""), size_bytes: Number(value.size_bytes || 0), kind: String(value.kind || "file") }; }).filter((item) => item.path);
  const dependencies = array(detail.dependency_inventory).map((item) => { const value = jsonObject(item); return { name: String(value.name || ""), version: String(value.version || "unknown"), ecosystem: String(value.ecosystem || "npm"), relationship: String(value.relationship || "transitive"), advisories: Array.isArray(value.advisories) ? value.advisories : [] }; }).filter((item) => item.name);
  return { version: { extension_id: extensionId, version, latest_scan_id: scanId, scan_state: report.analysis_status }, scan: report, findings, files, dependencies };
}

export async function getCloudflareAuthorizedScanProduct(
  extensionId: string,
  version: string,
  scanId: string,
  userId?: string,
  guestToken?: string,
): Promise<Row | null> {
  if (!cloudflarePrivateAvailable() || (!userId && !guestToken)) return null;
  const db = privateDb();
  const row = await authorizedScanRow(db, extensionId, version, scanId, userId, guestToken);
  if (row?.scan_id) return readCloudflareScanProduct(db, extensionId, version, String(row.scan_id));

  const archive = legacyScanDb();
  if (!archive || archive === db) return null;
  // An existing primary ID is authoritative even if the caller cannot read it.
  if (await db.prepare("SELECT 1 FROM app_scan_reports WHERE scan_id=?").bind(scanId).first()) return null;

  let legacyUserId: string | undefined;
  if (userId) {
    const principal = await db.prepare("SELECT provider,provider_subject FROM app_users WHERE id=?").bind(userId).first<Row>();
    if (!principal?.provider || !principal.provider_subject) return null;
    const legacyUser = await archive.prepare("SELECT id FROM app_users WHERE provider=? AND provider_subject=?")
      .bind(principal.provider, principal.provider_subject).first<Row>();
    if (typeof legacyUser?.id !== "string" || !legacyUser.id) return null;
    legacyUserId = legacyUser.id;
  }
  const archived = await authorizedScanRow(archive, extensionId, version, scanId, legacyUserId, guestToken);
  if (!archived?.scan_id) return null;
  const report = await readCloudflareScanProduct(archive, extensionId, version, String(archived.scan_id));
  const identity = jsonObject(report?.scan);
  return /^[a-f0-9]{64}$/i.test(String(identity.artifact_sha256 || "")) ? report : null;
}

function authorizedScanRow(db: PrivateDatabase, extensionId: string, version: string, scanId: string, userId?: string, guestToken?: string) {
  return userId
    ? db.prepare(`
        SELECT report.scan_id
        FROM app_scan_reports report
        JOIN app_scan_jobs job ON job.id=report.job_id
        JOIN app_scan_job_subscribers subscriber ON subscriber.job_id=job.id
        WHERE report.scan_id=? AND lower(report.extension_id)=lower(?) AND report.version=?
          AND subscriber.user_id=?
          AND job.scan_purpose IN ('user_request','guest_trial','team_badge')
        LIMIT 1
      `).bind(scanId, extensionId, version, userId).first<Row>()
    : db.prepare(`
        SELECT report.scan_id
        FROM app_scan_reports report
        JOIN app_scan_jobs job ON job.id=report.job_id
        JOIN app_guest_scan_access access ON access.job_id=job.id
        WHERE report.scan_id=? AND lower(report.extension_id)=lower(?) AND report.version=?
          AND access.token_hash=?
          AND job.scan_purpose='guest_trial'
        LIMIT 1
      `).bind(scanId, extensionId, version, sessionHash(guestToken || "")).first<Row>();
}

export async function getCloudflareLatestScanProduct(extensionId: string, version: string): Promise<Row | null> {
  if (!cloudflarePrivateAvailable()) return null;
  const row = await privateDb()
    .prepare("SELECT scan_id FROM app_scan_reports WHERE extension_id=? AND version=? ORDER BY created_at DESC LIMIT 1")
    .bind(extensionId, version)
    .first<Row>();
  return row?.scan_id ? getCloudflareScanProduct(extensionId, version, String(row.scan_id), true) : null;
}

/** Resolve only reports the requester can already open, never a global latest scan. */
export async function getCloudflareAuthorizedVersionProduct(
  extensionId: string,
  version: string,
  userId?: string,
  guestToken?: string,
): Promise<Row | null> {
  if (!cloudflarePrivateAvailable() || (!userId && !guestToken)) return null;
  const accessJoin = userId
    ? "JOIN app_scan_job_subscribers access ON access.job_id=job.id"
    : "JOIN app_guest_scan_access access ON access.job_id=job.id";
  const accessWhere = userId
    ? "access.user_id=? AND job.scan_purpose IN ('user_request','guest_trial','team_badge')"
    : "access.token_hash=? AND job.scan_purpose='guest_trial'";
  const row = await privateDb().prepare(`
    SELECT report.scan_id FROM app_scan_reports report
    JOIN app_scan_jobs job ON job.id=report.job_id
    ${accessJoin}
    WHERE lower(report.extension_id)=lower(?) AND report.version=? AND ${accessWhere}
      AND job.status='complete'
    ORDER BY report.created_at DESC LIMIT 1
  `).bind(extensionId, version, userId || sessionHash(guestToken || "")).first<Row>();
  return row?.scan_id
    ? getCloudflareAuthorizedScanProduct(extensionId, version, String(row.scan_id), userId, guestToken)
    : null;
}

// Check the active attestation once per render. Release membership is
// immutable. Cache only its small public index, never a private report.
const activePublication = cache(() => privateDb().prepare(`
  SELECT id FROM app_scan_publication_releases
  WHERE active=1
    AND coalesce(accuracy_gate_corpus_id,'')<>''
    AND coalesce(accuracy_gate_corpus_version,'')<>''
    AND length(coalesce(accuracy_gate_sha256,''))=64
    AND accuracy_gate_sha256 NOT GLOB '*[^0-9a-f]*'
  LIMIT 1
`).first<{ id: string }>());

type Member = { id: string; extension_id: string; version: string; artifact_sha256: string; created_at: string };
// Only the requested extension's public versions are needed. Keep cache keys
// scoped to the attested release and bound memory even for arbitrary misses.
const publicVersions = new Map<string, { expires: number; rows: Map<string, Member> }>();
const releaseMembers = cache(async (release: string, extension: string) => {
  const key = JSON.stringify([release, extension]);
  const hit = publicVersions.get(key);
  if (hit && hit.expires > Date.now()) return hit.rows;
  const result = await privateDb().prepare(`
    SELECT report.scan_id AS id, report.extension_id, report.version, report.artifact_sha256, report.created_at
    FROM app_scan_publication_release_reports member
    JOIN app_scan_reports report ON report.scan_id=member.scan_id
    WHERE member.release_id=? AND lower(member.extension_id)=?
      AND lower(member.extension_id)=lower(report.extension_id) AND member.version=report.version
      AND member.artifact_sha256=report.artifact_sha256
    ORDER BY report.created_at
  `).bind(release, extension).all<Member>();
  const rows = new Map<string, Member>();
  for (const row of result.results || []) {
    if (row.extension_id.toLowerCase() === extension) rows.set(row.version, row);
  }
  publicVersions.delete(key);
  if (publicVersions.size >= 256) publicVersions.delete(publicVersions.keys().next().value!);
  publicVersions.set(key, { expires: Date.now() + 300_000, rows });
  return rows;
});

export async function getCloudflareScanSummary(extensionId: string, version: string): Promise<Row | null> {
  if (!cloudflarePrivateAvailable()) return null;
  const release = await activePublication();
  if (!release?.id) return null;
  const members = await releaseMembers(release.id, extensionId.toLowerCase());
  const row = members.get(version);
  if (!row?.id) return null;
  const assets = registryAssets();
  const product = assets && await registryProductAsset(assets, extensionId, "summary");
  const summary = product?.scans.find(item => item.version === version && item.scan.id === row.id &&
    item.scan.artifact_sha256 === row.artifact_sha256)?.scan;
  const report = summary || (await getCloudflareScanProduct(extensionId, version, row.id, true))?.scan;
  if (!report) return null;
  const scan = jsonObject(report);
  return {
    id: row.id,
    extension_id: row.extension_id,
    version: row.version,
    artifact_sha256: row.artifact_sha256,
    artifact_identity: scan.artifact_identity,
    created_at: row.created_at,
    scanned_at: scan.scanned_at,
    analysis_status: scan.analysis_status,
    decision: scan.decision,
    decision_reason: scan.decision_reason,
    public_outcome: scan.public_outcome,
    decision_basis: scan.decision_basis,
    evidence_confidence: scan.evidence_confidence,
    analysis_coverage: compactPublicCoverage(scan),
    coverage_percent: scan.coverage_percent,
    risk_score: scan.risk_score,
    malware_score: scan.malware_score,
    scanner_build: scan.scanner_build,
    ruleset_version: scan.ruleset_version,
    capability_assessment: scan.capability_assessment,
  };
}

/** This is a storage reader, not an ACL: callers must resolve an already
 * authorized exact scan and digest. No global latest or cross-ID fallback. */
export async function getCloudflareSourcePreview(extensionId: string, version: string, scanId: string, path: string, artifactSha256: string): Promise<Row | null> {
  if (!cloudflarePrivateAvailable() || !scanId || !/^[a-f0-9]{64}$/i.test(artifactSha256 || "")) return null;
  const primary = privateDb();
  async function read(db: PrivateDatabase): Promise<Row | null> {
    const stored = await db.prepare(`
      SELECT p.content,p.content_sha256,p.truncated
      FROM app_scan_report_previews p
      JOIN app_scan_reports report ON report.scan_id=p.scan_id
      WHERE report.scan_id=? AND lower(report.extension_id)=lower(?) AND report.version=?
        AND lower(report.artifact_sha256)=lower(?) AND p.path=?
      LIMIT 1
    `).bind(scanId, extensionId, version, artifactSha256, path).first<Row>();
    if (stored?.content != null) {
      const content = String(stored.content);
      const expectedSha = String(stored.content_sha256 || "");
      // Prefer hash-matched raw legacy text, then verified object pointers.
      // Do not fall through to report/another generation after corrupt data.
      if (createHash("sha256").update(content).digest("hex") === expectedSha) return stored;
      const marker = parseReportObjectMarker(content);
      if (!marker) return null;
      const bucket = reportObjectBucket();
      if (!bucket) return null;
      const decoded = await readReportObject(bucket, marker);
      if (decoded === null) return null;
      let preview: unknown;
      try { preview = JSON.parse(decoded); } catch { return null; }
      if (typeof preview !== "string" || createHash("sha256").update(preview).digest("hex") !== expectedSha) return null;
      return { ...stored, content: preview };
    }
    const report = await db.prepare(`
      SELECT report.scan_id, report.report_json FROM app_scan_reports report
      WHERE report.scan_id=? AND lower(report.extension_id)=lower(?) AND report.version=?
        AND lower(report.artifact_sha256)=lower(?)
      LIMIT 1
    `).bind(scanId, extensionId, version, artifactSha256).first<Row>();
    if (!report?.report_json) return null;
    const reportJson = await loadCloudflareReportJson(scanId, String(report.report_json), db);
    if (!reportJson) return null;
    try {
      const bundle = JSON.parse(reportJson) as Bundle;
      const detail = singleExtension(bundle.extensions);
      const inventory = jsonObject(jsonObject(detail).artifact_inventory);
      const preview = array(inventory.source_previews)
        .map((item) => jsonObject(item))
        .find((item) => String(item.path || "") === path);
      if (preview && typeof preview.content === "string") {
        return { content: preview.content, content_sha256: preview.content_sha256, truncated: preview.truncated };
      }
    } catch { /* An invalid immutable report cannot grant preview data. */ }
    return null;
  }
  const stored = await read(primary);
  if (stored || await primary.prepare("SELECT 1 FROM app_scan_reports WHERE scan_id=?").bind(scanId).first()) return stored;
  const archive = legacyScanDb();
  return archive && archive !== primary ? read(archive) : null;
}

export async function failCloudflareScan(jobId: string, error: string): Promise<void> {
  const now = nowIso();
  const db = privateDb();
  // A worker can report a failure after a retry has already committed the
  // result. Never let that late callback regress a durable success back to
  // failed; only the queued/running owner may make this transition.
  const result = await db.prepare("UPDATE app_scan_jobs SET status='failed',lifecycle_stage='failed',error=?,callback_error=?,completed_at=?,updated_at=?,last_event_at=? WHERE id=? AND status IN ('queued','running') AND NOT EXISTS (SELECT 1 FROM app_scan_reports WHERE job_id=?)").bind(error.slice(0, 2000), error.slice(0, 2000), now, now, now, jobId, jobId).run();
  if (Number(result.meta?.changes || 0) === 0) return;
  try { await markCloudflareRunnerError(db, error, now); } catch { /* preserve the terminal job state */ }
  await addCloudflareScanEvent(jobId, "failed", "worker_failed", { error: error.slice(0, 2000) });
}

async function failCloudflareDispatch(db: ReturnType<typeof privateDb>, jobId: string, error: string): Promise<void> {
  const now = nowIso();
  // The dispatch request may have reached GitHub even when its response was
  // lost. Preserve a job claimed or completed by that worker instead of
  // converting an accepted dispatch into a false failure.
  const result = await db.prepare("UPDATE app_scan_jobs SET status='failed',lifecycle_stage='failed',error=?,callback_error=?,completed_at=?,updated_at=?,last_event_at=? WHERE id=? AND status='queued' AND NOT EXISTS (SELECT 1 FROM app_scan_reports WHERE job_id=?)").bind(error.slice(0, 2000), error.slice(0, 2000), now, now, now, jobId, jobId).run();
  if (Number(result.meta?.changes || 0) === 0) return;
  await addCloudflareScanEvent(jobId, "failed", "dispatch_failed", { error: error.slice(0, 2000) });
}

export async function verifyCloudflareCallback(body: Uint8Array, signature: string): Promise<boolean> {
  const secret = runtimeEnv("SCAN_CALLBACK_SECRET");
  if (!secret || !signature) return false;
  const expected = createHmac("sha256", secret).update(body).digest("hex");
  return signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

export function decodeCloudflareCallback(body: Uint8Array, encoding: string | null): Record<string, unknown> {
  const decoded = encoding === "gzip" ? gunzipSync(body).toString("utf8") : Buffer.from(body).toString("utf8");
  const parsed = JSON.parse(decoded) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Scan callback payload must be an object.");
  return parsed as Record<string, unknown>;
}

export function withCloudflareReportUrl<T extends Row>(result: T): T & { report_url?: string } {
  const extensionId = String(result.extension_id || "");
  const version = String(result.version || "");
  const scanId = String(result.scan_id || "");
  if (!extensionId || !version || !["complete", "incomplete"].includes(String(result.status))) return result;
  const base = `/extensions/${encodeURIComponent(extensionId)}/versions/${encodeURIComponent(version)}`;
  return { ...result, report_url: scanId ? `${base}/scans/${encodeURIComponent(scanId)}` : base };
}

async function subscribeCloudflareJob(jobId: string, userId: string): Promise<void> {
  await privateDb().prepare("INSERT OR IGNORE INTO app_scan_job_subscribers(job_id,user_id,created_at) VALUES(?,?,?)").bind(jobId, userId, nowIso()).run();
}

export async function cloudflareReleaseBuildIsCurrent(db: ReturnType<typeof privateDb>, expectedBuild: string): Promise<boolean> {
  const release = await db.prepare("SELECT scanner_build FROM app_scan_publication_releases WHERE active=1 LIMIT 1").first<Row>();
  return Boolean(release?.scanner_build && String(release.scanner_build).trim().toLowerCase() === expectedBuild);
}

export async function reusableCloudflareScanId(db: ReturnType<typeof privateDb>, extensionId: string, version: string, registry?: MarketplaceRegistry): Promise<string | null> {
  // Only reports that are members of the active publication release may be
  // reused. A report row alone is not enough: Cloudflare stores the scanner
  // build, ruleset, analysis status, and coverage inside report_json. The
  // active release must also carry the accuracy-gate attestation; otherwise a
  // legacy or partially migrated pointer could make an unvalidated report
  // look like a trusted Deep Scan result.
  const candidates = await db.prepare(`
    SELECT report.scan_id,report.report_json,release.scanner_build,release.ruleset_version,release.policy_version,release.score_schema_version,
           release.accuracy_gate_corpus_id,release.accuracy_gate_corpus_version,release.accuracy_gate_sha256
    FROM app_scan_reports report
    JOIN app_scan_publication_release_reports member ON member.scan_id=report.scan_id
    JOIN app_scan_publication_releases release ON release.id=member.release_id
    WHERE lower(report.extension_id)=lower(?)
      AND report.version=?
      AND release.active=1
    ORDER BY report.created_at DESC
    LIMIT 20
  `).bind(extensionId, version).all<Row>();
  for (const candidate of candidates.results) {
    const scanId = String(candidate.scan_id || "");
    const reportJson = await loadCloudflareReportJson(scanId, String(candidate.report_json || ""), db);
    if (!reportJson) continue;
    try {
      const bundle = JSON.parse(reportJson) as Bundle;
      const detail = singleExtension(bundle.extensions);
      const metadata = jsonObject(bundle.metadata);
      const coverage = jsonObject(detail?.analysis_coverage);
      const identity = jsonObject(detail?.artifact_identity);
      const scoreSchemaVersion = String(detail?.score_schema_version || metadata.score_schema_version || "");
      if (!hasAccuracyGateAttestation(candidate)
        || !detail
        || String(metadata.profile || "") !== "deep"
        || String(metadata.scanner_build || "").trim().toLowerCase() !== String(candidate.scanner_build || "").trim().toLowerCase()
        || String(metadata.ruleset_version || "") !== String(candidate.ruleset_version || "")
        || String(metadata.policy_version || "") !== String(candidate.policy_version || "")
        || scoreSchemaVersion !== String(candidate.score_schema_version || "")
        || storedAnalysisStatus(detail, coverage) !== "complete"
        || (registry !== undefined && identity.registry !== registry)
        || String(identity.extension_id || detail.extension_id || "").toLowerCase() !== extensionId.toLowerCase()
        || String(identity.version || detail.version || "") !== version) continue;
      return scanId || null;
    } catch { /* ignore malformed candidates and try the next release member */ }
  }
  return null;
}

export async function addCloudflareScanEvent(jobId: string, stage: string, eventType: string, detail: Row): Promise<void> {
  await privateDb().prepare("INSERT INTO app_scan_job_events(job_id,stage,event_type,detail_json,created_at) VALUES(?,?,?,?,?)").bind(jobId, stage, eventType, JSON.stringify(detail), nowIso()).run();
}

function singleExtension(value: Bundle["extensions"]): Row | null {
  const entries = Array.isArray(value) ? value : value && typeof value === "object" ? Object.values(value) : [];
  const valid = entries.filter((item): item is Row => Boolean(item && typeof item === "object" && !Array.isArray(item)));
  return valid.length === 1 ? valid[0] : null;
}

type StoredPreview = { path: string; content: string; content_sha256: string; truncated: boolean };

function compactCloudflareBundle(bundle: Bundle, scanPurpose = ""): { bundle: Bundle; previews: StoredPreview[] } {
  const previews: StoredPreview[] = [];
  const publicStorage = ["public_intelligence", "benchmark"].includes(scanPurpose);
  const compactDetail = (detail: Row): Row => {
    const inventory = jsonObject(detail.artifact_inventory);
    const rawFiles = array(inventory.files);
    const allHashes = array(inventory._all_file_hashes);
    for (const raw of array(inventory.source_previews)) {
      if (previews.length >= MAX_STORED_PREVIEWS) break;
      const candidate = jsonObject(raw);
      const path = String(candidate.path || "");
      const content = String(candidate.content || "");
      if (!path || !content || path.includes("\\") || path.split("/").some((part) => !part || part === "." || part === "..")) continue;
      const clipped = content.slice(0, MAX_STORED_PREVIEW_CHARS);
      previews.push({
        path,
        content: clipped,
        content_sha256: createHash("sha256").update(clipped).digest("hex"),
        truncated: Boolean(candidate.truncated) || clipped.length < content.length,
      });
    }
    const compactInventory = { ...inventory };
    delete compactInventory.source_previews;
    delete compactInventory._all_file_hashes;
    if (rawFiles.length > MAX_STORED_FILE_ROWS) {
      compactInventory.files = rawFiles.slice(0, MAX_STORED_FILE_ROWS);
      compactInventory.files_truncated = true;
    }
    compactInventory.file_count = Math.max(rawFiles.length, allHashes.length);
    const compacted: Row = { ...detail, artifact_inventory: compactInventory };
    if (publicStorage) {
      // Public reports need the bounded finding graph, summaries and source
      // references. Raw evidence duplicates source snippets in every report
      // and is not part of the publication contract; accepting it here would
      // let a stale worker exhaust D1 even after the worker-side guard.
      compacted.findings = array(detail.findings).map((item) => {
        const finding = jsonObject(item);
        const withoutRawEvidence = { ...finding };
        delete withoutRawEvidence.evidence;
        return withoutRawEvidence;
      });
      const evidence = jsonObject(detail.evidence);
      compacted.evidence = Object.fromEntries(
        Object.entries(evidence).map(([key, value]) => {
          const record = jsonObject(value);
          const withoutRaw = { ...record };
          delete withoutRaw.raw;
          return [key, withoutRaw];
        }),
      );
    }
    return compacted;
  };
  const extensions = Array.isArray(bundle.extensions)
    ? bundle.extensions.map((detail) => compactDetail(jsonObject(detail)))
    : bundle.extensions && typeof bundle.extensions === "object"
      ? Object.fromEntries(Object.entries(bundle.extensions).map(([key, detail]) => [key, compactDetail(jsonObject(detail))]))
      : bundle.extensions;
  return { bundle: { ...bundle, extensions }, previews };
}

function splitReportText(reportJson: string): string[] {
  if (reportJson.length <= MAX_INLINE_REPORT_CHARS) return [reportJson];
  const chunks: string[] = [];
  for (let index = 0; index < reportJson.length;) {
    let end = Math.min(index + REPORT_CHUNK_CHARS, reportJson.length);
    if (end < reportJson.length && reportJson.charCodeAt(end - 1) >= 0xd800 && reportJson.charCodeAt(end - 1) <= 0xdbff) end -= 1;
    chunks.push(reportJson.slice(index, end));
    index = end;
  }
  return chunks;
}

export async function loadCloudflareReportJson(scanId: string, storedReportJson: string, db = privateDb()): Promise<string | null> {
  return readStoredReportJson(scanId, storedReportJson, db, reportObjectBucket());
}

function jsonObject(value: unknown): Row { return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {}; }
function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function parseJson(value: unknown): unknown { try { return JSON.parse(String(value || "{}")); } catch { return {}; } }

function isDuplicateCloudflareReport(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unique|constraint/i.test(message) && message.includes("app_scan_reports.job_id");
}

function requesterHash(request: Request): string {
  const raw = request.headers.get("cf-connecting-ip")?.trim()
    || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || "unknown";
  return createHash("sha256").update(`${runtimeEnv("SCAN_RATE_LIMIT_SECRET") || "ide-scanner"}:${raw}`).digest("hex");
}

function withinGuestTrialWindow(start: string): boolean {
  const timestamp = Date.parse(start);
  return Number.isFinite(timestamp) && Date.now() - timestamp < GUEST_TRIAL_WINDOW_DAYS * 24 * 60 * 60 * 1000;
}

async function consumeGuestTrial(trialKey: string, now: string, limit: number): Promise<void> {
  const db = privateDb();
  const existing = await db.prepare("SELECT scan_count,window_started_at FROM app_guest_scan_trials WHERE trial_key=? LIMIT 1").bind(trialKey).first<Row>();
  if (!existing || !withinGuestTrialWindow(String(existing.window_started_at || ""))) {
    await db.prepare("INSERT INTO app_guest_scan_trials(trial_key,scan_count,window_started_at,last_scan_at,created_at) VALUES(?,?,?,?,?) ON CONFLICT(trial_key) DO UPDATE SET scan_count=1,window_started_at=excluded.window_started_at,last_scan_at=excluded.last_scan_at").bind(trialKey, 1, now, now, now).run();
    return;
  }
  const update = await db.prepare("UPDATE app_guest_scan_trials SET scan_count=scan_count+1,last_scan_at=? WHERE trial_key=? AND scan_count<?").bind(now, trialKey, limit).run();
  const changes = Number(update.meta?.changes || 0);
  if (changes === 0) throw new GuestTrialLimitError();
}
