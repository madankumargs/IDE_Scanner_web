import "server-only";
import { attachGateReportNotice } from "@/lib/admin/reportNotices";
import { getCloudflareGateHistoryMetadata, getCloudflareRegistryGateEvidence, type CloudflareGateReadSession } from "@/lib/cloudflareRegistry";
import { hasAccuracyGateAttestation } from "@/lib/publicationHealth";
import { gateTargetPlatform } from "@/lib/gateRelationshipReview.mjs";

export type LastAnalyzed = {
  scan_id: string;
  version: string;
  decision: string | null;
  stored_decision: string;
  registry: "vs-marketplace" | "openvsx";
  target_platform: string;
  artifact_sha256: string;
  scanned_at: string;
  report: string;
  applies_to_requested_version: false;
  notice_state: string | null;
  assessment_current: boolean;
};

const extensionPattern = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/;
const versionPattern = /^[\w.+-]{1,64}$/;
const noticeStates = new Set(["under_review", "corrected", "withdrawn", "resolved"]);
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Negative evidence must survive projection and cannot be used as history. */
function hasNegativeIdentity(row: Record<string, unknown>) {
  return [row, object(row.artifact_identity)].some(identity => {
    const signature = object(identity.signature), integrity = object(signature.package_integrity);
    return identity.verified === false || identity.original_registry_artifact === false
      || identity.registry_integrity_mismatch === true || signature.metadata_matches_artifact === false
      || integrity.matched === false || integrity.metadata_mismatch === true;
  });
}

/** Select by scan time within the pinned public generation. */
export function selectLastAnalyzed(items: Array<Record<string, unknown>>, extension: string, version: string) {
  let latest: Record<string, unknown> | null = null;
  let latestTime = -Infinity;
  const ids = new Set<string>();
  for (const item of items) {
    if (String(item.extension_id || "").toLowerCase() !== extension.toLowerCase()) throw new Error("Invalid public history identity.");
    if (item.version === version) continue;
    if (hasNegativeIdentity(item)) throw new Error("Public history identity is unverified.");
    const time = typeof item.scanned_at === "string" ? Date.parse(item.scanned_at) : NaN;
    if (typeof item.scan_id !== "string" || !item.scan_id || item.scan_id.length > 128 || ids.has(item.scan_id)
      || typeof item.version !== "string" || !versionPattern.test(item.version)
      || !extensionPattern.test(String(item.extension_id)) || !/^[a-f0-9]{64}$/i.test(String(item.artifact_sha256 || ""))
      || !["allow", "review", "block"].includes(String(item.decision)) || !Number.isFinite(time)) {
      throw new Error("Public history metadata is unavailable.");
    }
    ids.add(item.scan_id);
    if (time > latestTime || (time === latestTime && item.scan_id > String(latest?.scan_id || ""))) {
      latest = item;
      latestTime = time;
    }
  }
  return latest;
}

/** Called only after an exact miss has been proven in this session. */
export async function lookupLastAnalyzed(extension: string, version: string, session: CloudflareGateReadSession): Promise<LastAnalyzed | null> {
  const items = await getCloudflareGateHistoryMetadata(extension, session);
  const latest = selectLastAnalyzed(items, extension, version);
  if (!latest) return null;
  const proof = await getCloudflareRegistryGateEvidence(extension, String(latest.version), hasAccuracyGateAttestation, session.allowCompatibilityReads, session);
  if (proof.status !== "found" || proof.generation !== session.generation) throw new Error("Historical identity unavailable.");
  const item = proof.item;
  if (hasNegativeIdentity(item)) throw new Error("Historical identity unavailable.");
  const identity = item.artifact_identity && typeof item.artifact_identity === "object" ? item.artifact_identity as Record<string, unknown> : {};
  const registry = identity.registry ?? item.registry;
  const platform = gateTargetPlatform(identity.target_platform);
  const selectedIdentity = latest.artifact_identity && typeof latest.artifact_identity === "object" ? latest.artifact_identity as Record<string, unknown> : {};
  if (item.scan_id !== latest.scan_id || item.version !== latest.version || String(item.extension_id).toLowerCase() !== extension.toLowerCase()
    || item.artifact_sha256 !== latest.artifact_sha256 || item.decision !== latest.decision
    || typeof item.scanned_at !== "string" || Date.parse(item.scanned_at) !== Date.parse(String(latest.scanned_at))
    || (registry !== "vs-marketplace" && registry !== "openvsx") || (item.registry != null && item.registry !== registry)
    || (latest.registry != null && latest.registry !== registry) || (selectedIdentity.registry != null && selectedIdentity.registry !== registry)
    || (selectedIdentity.target_platform != null && gateTargetPlatform(selectedIdentity.target_platform) !== platform)
    || (selectedIdentity.sha256 != null && selectedIdentity.sha256 !== latest.artifact_sha256)
    || (identity.sha256 != null && identity.sha256 !== latest.artifact_sha256)
    || (identity.version != null && identity.version !== latest.version)
    || (identity.extension_id != null && String(identity.extension_id).toLowerCase() !== extension.toLowerCase())
    || !platform) throw new Error("Historical identity unavailable.");
  session.budget.charge(1024, 1);
  const scan = { id: latest.scan_id, extension_id: latest.extension_id, version: latest.version, artifact_sha256: latest.artifact_sha256 };
  const product = await attachGateReportNotice({ scan });
  const observed = product.scan as Record<string, unknown>;
  const notice = observed.report_notice as Record<string, unknown> | null | undefined;
  const matches = !notice || (notice.scan_id === scan.id && String(notice.extension_id).toLowerCase() === String(scan.extension_id).toLowerCase()
    && notice.version === scan.version && notice.artifact_sha256 === scan.artifact_sha256 && noticeStates.has(String(notice.state)));
  const available = observed.report_notice_availability === "available" && matches;
  return {
    scan_id: String(scan.id), version: String(scan.version),
    // A historical report is context only. Notice clearance does not establish
    // current analysis completion, coverage or policy approval.
    decision: null, stored_decision: String(latest.decision),
    registry, target_platform: platform, artifact_sha256: String(scan.artifact_sha256), scanned_at: String(latest.scanned_at),
    report: `/extensions/${encodeURIComponent(String(scan.extension_id))}/versions/${encodeURIComponent(String(scan.version))}/scans/${encodeURIComponent(String(scan.id))}`,
    applies_to_requested_version: false,
    notice_state: !available ? "unavailable" : notice ? String(notice.state) : null,
    assessment_current: false,
  };
}
