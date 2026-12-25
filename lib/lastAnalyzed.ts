import "server-only";
import { attachGateReportNotice } from "@/lib/admin/reportNotices";
import { getCloudflareGateHistoryMetadata, type CloudflareGateReadSession } from "@/lib/cloudflareRegistry";

export type LastAnalyzed = {
  scan_id: string;
  version: string;
  decision: string | null;
  scanned_at: string;
  report: string;
  applies_to_requested_version: false;
  notice_state: string | null;
  assessment_current: boolean;
};

const extensionPattern = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/;
const versionPattern = /^[\w.+-]{1,64}$/;
const noticeStates = new Set(["under_review", "corrected", "withdrawn", "resolved"]);

/** Select by scan time within the pinned public generation. */
export function selectLastAnalyzed(items: Array<Record<string, unknown>>, extension: string, version: string) {
  let latest: Record<string, unknown> | null = null;
  let latestTime = -Infinity;
  const ids = new Set<string>();
  for (const item of items) {
    if (String(item.extension_id || "").toLowerCase() !== extension.toLowerCase()) throw new Error("Invalid public history identity.");
    if (item.version === version) continue;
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
    decision: available && observed.assessment_current === true ? String(latest.decision) : null, scanned_at: String(latest.scanned_at),
    report: `/extensions/${encodeURIComponent(String(scan.extension_id))}/versions/${encodeURIComponent(String(scan.version))}/scans/${encodeURIComponent(String(scan.id))}`,
    applies_to_requested_version: false,
    notice_state: !available ? "unavailable" : notice ? String(notice.state) : null,
    assessment_current: available && observed.assessment_current === true,
  };
}
