import { createHash } from "node:crypto";
import { WorkspaceConflictError } from "@/lib/workspaceConflict";
import { NextResponse } from "next/server";
import { authenticatedByApiKey } from "@/lib/apiKeyAuth";
import { AuthenticationError } from "@/lib/auth";
import { getWorkspaceState, saveState, type CloudflareWorkspaceState, type CollectorReceipt } from "@/lib/cloudflareWorkspace";
import { newId, nowIso } from "@/lib/cloudflarePrivate";
import { applyCollectorSnapshot, CollectorValidationError, parseCollectorSnapshot } from "@/lib/capabilityCollector";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const MAX_RECEIPTS = 200;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
function receiptKey(request: Request, teamId: string, keyId: string, device: string) {
  const raw = request.headers.get("idempotency-key");
  if (raw === null) return null;
  if (!/^[A-Za-z0-9._:-]{16,160}$/.test(raw)) throw new CollectorValidationError("Idempotency-Key must be 16-160 URL-safe characters.");
  return digest(JSON.stringify([teamId, keyId, device, raw]));
}
function fingerprint(snapshot: ReturnType<typeof parseCollectorSnapshot>) {
  const graph = snapshot.graph;
  // generatedAt may be synthesized by the reader, unlike observedAt.
  return digest(JSON.stringify({
    inventory: snapshot.inventory, graph: { schemaVersion: graph.schemaVersion, workspaceId: graph.workspaceId, subjects: graph.subjects, relationships: graph.relationships },
  }, (_key, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value));
}
function receipts(state: CloudflareWorkspaceState): CollectorReceipt[] {
  const rows = state.collector_receipts;
  if (rows === undefined) return [];
  if (!Array.isArray(rows) || rows.length > MAX_RECEIPTS || rows.some(row =>
    !row || typeof row.key_hash !== "string" || !/^[a-f0-9]{64}$/.test(row.key_hash) || typeof row.snapshot_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(row.snapshot_sha256) ||
    typeof row.key_id !== "string" || !row.key_id || row.key_id.length > 180 || typeof row.device_id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(row.device_id) ||
    typeof row.receipt_id !== "string" || !row.receipt_id || row.receipt_id.length > 180 || typeof row.reported_at !== "string" || !Number.isFinite(Date.parse(row.reported_at)) ||
    ![row.extensions, row.subjects, row.relationships].every(n => Number.isSafeInteger(n) && n >= 0))) {
    throw new Error("Collector receipt history is invalid.");
  }
  return rows;
}
function receiptResponse(row: CollectorReceipt, teamId: string, duplicate: boolean) {
  return NextResponse.json({ accepted: true, duplicate, receipt_id: row.receipt_id, workspace_id: teamId, device_id: row.device_id, reported_at: row.reported_at,
    inventory: { extensions: row.extensions }, capability_graph: { subjects: row.subjects, relationships: row.relationships } }, { status: 202, headers });
}
function priorResponse(rows: CollectorReceipt[], keyHash: string | null, hash: string, teamId: string, keyId: string, device: string) {
  const existing = keyHash ? rows.filter(row => row.key_hash === keyHash) : [];
  if (!existing.length) return null;
  if (existing.length !== 1 || existing[0].key_id !== keyId || existing[0].device_id !== device) throw new Error("Collector receipt identity is invalid.");
  return existing[0].snapshot_sha256 === hash
    ? receiptResponse(existing[0], teamId, true)
    : NextResponse.json({ error: "Idempotency-Key was already used for different collector evidence." }, { status: 409, headers });
}

/** Machine ingestion endpoint. The API key decides the workspace; callers cannot select a different team. */
export async function POST(request: Request) {
  try {
    const auth = await authenticatedByApiKey(request, "collector:write");
    if (auth.provider !== "cloudflare") return NextResponse.json({ error: "Collector ingestion is being rolled out to this workspace provider." }, { status: 503 });
    const snapshot = parseCollectorSnapshot(await request.json().catch(() => null), auth.teamId);
    const keyHash = receiptKey(request, auth.teamId, auth.keyId, snapshot.inventory.device.id);
    const hash = keyHash ? fingerprint(snapshot) : "";
    const state = await getWorkspaceState(auth.teamId);
    const rows = receipts(state);
    const prior = priorResponse(rows, keyHash, hash, auth.teamId, auth.keyId, snapshot.inventory.device.id);
    if (prior) return prior;
    const seen = state.inventory.devices.find(device => String(device.id) === snapshot.inventory.device.id);
    const seenAt = typeof seen?.last_seen_at === "string" ? Date.parse(seen.last_seen_at) : NaN;
    const reportedAt = Date.parse(snapshot.inventory.reported_at);
    if (Number.isFinite(seenAt) && (reportedAt < seenAt || (keyHash && reportedAt === seenAt))) {
      return NextResponse.json({ error: "Collector snapshot is not newer than the stored device observation." }, { status: 409, headers });
    }
    const applied = applyCollectorSnapshot({ workspaceId: auth.teamId, existingGraph: state.capability_graph, inventory: state.inventory, snapshot });
    state.inventory = applied.inventory;
    state.capability_graph = applied.graph;
    const occurredAt = nowIso();
    const eventId = newId();
    const receiptId = newId();
    state.audit.unshift({ event_id: eventId, workspace_id: auth.teamId, actor_id: `api_key:${auth.keyId}`, action: "collector_snapshot_ingested", object_type: "capability_collector", object_id: snapshot.inventory.device.id, previous_state: null, resulting_state: { extensions: snapshot.inventory.extensions.length, capability_subjects: snapshot.graph.subjects.length, source: "api" }, rationale: null, risk_level: null, receipt_id: receiptId, occurred_at: occurredAt });
    state.audit = state.audit.slice(0, 500);
    const receipt: CollectorReceipt = { key_hash: keyHash || "", snapshot_sha256: hash, key_id: auth.keyId,
      receipt_id: receiptId, device_id: snapshot.inventory.device.id, reported_at: snapshot.inventory.reported_at,
      extensions: snapshot.inventory.extensions.length, subjects: applied.graph.subjects.length, relationships: applied.graph.relationships.length };
    if (keyHash) state.collector_receipts = [receipt, ...rows].slice(0, MAX_RECEIPTS);
    try {
      await saveState(auth.teamId, state);
    } catch (error) {
      if (!(error instanceof WorkspaceConflictError)) throw error;
      // The CAS loser cannot overwrite a winner. Re-read once for the exact
      // receipt, otherwise require a caller retry rather than merging state.
      const latest = await getWorkspaceState(auth.teamId);
      return priorResponse(receipts(latest), keyHash, hash, auth.teamId, auth.keyId, snapshot.inventory.device.id)
        || NextResponse.json({ error: "Workspace changed during collector ingestion; retry this snapshot." }, { status: 409, headers });
    }
    return receiptResponse(receipt, auth.teamId, false);
  } catch (error) {
    if (error instanceof AuthenticationError) return NextResponse.json({ error: error.message }, { status: 401 });
    if (error instanceof CollectorValidationError) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ error: "Collector ingestion is temporarily unavailable." }, { status: 503 });
  }
}
