import { publishedReportCorrection } from "./publishedReportCorrections";

export type PublicReportNotice = {
  scan_id: string; extension_id: string; version: string; artifact_sha256: string;
  state: string; public_note: string; revision: number; updated_at: string; reference_url?: string;
};
type Identity = { scan_id: string; extension_id: string; version: string; artifact_sha256?: string };
const states = new Set(["under_review", "corrected", "withdrawn", "resolved"]);

/** Preserve the original evidence while separately identifying current claims. */
export function projectPublicAssessment<T extends Identity>(item: T, notice?: PublicReportNotice | null, available = true) {
  const candidate = publishedReportCorrection(item.scan_id) || notice || null;
  const matches = candidate && candidate.scan_id === item.scan_id
    && typeof candidate.extension_id === "string" && candidate.extension_id.toLowerCase() === item.extension_id.toLowerCase()
    && candidate.version === item.version && /^[a-f0-9]{64}$/i.test(item.artifact_sha256 || "")
    && typeof candidate.artifact_sha256 === "string" && candidate.artifact_sha256.toLowerCase() === item.artifact_sha256?.toLowerCase()
    && states.has(candidate.state) && typeof candidate.public_note === "string"
    && candidate.public_note.length > 0 && new TextEncoder().encode(candidate.public_note).length <= 10000;
  const status = available && (!candidate || Boolean(matches));
  const verified = matches ? candidate : null;
  return { ...item, report_notice: verified, report_notice_availability: status ? "available" as const : "unavailable" as const,
    assessment_current: status && (!verified || verified.state === "resolved") };
}

export function currentAssessmentTotals(items: Array<{ assessment_current: boolean; report_notice_availability?: string; decision?: string; public_outcome?: string }>) {
  const current = items.filter(item => item.assessment_current);
  return { releases: items.length, complete: current.filter(item => item.public_outcome !== "incomplete").length,
    allowed: current.filter(item => item.decision === "allow").length,
    expected: current.filter(item => item.public_outcome === "expected_capability").length,
    investigate: current.filter(item => item.public_outcome === "investigate").length,
    review: current.filter(item => item.decision === "review").length,
    blocked: current.filter(item => item.decision === "block").length };
}

export function assessmentTotalsAvailable(items: Array<{ report_notice_availability?: string }>) {
  return items.every(item => item.report_notice_availability === "available");
}

export function assessmentPresentation(item: { assessment_current?: boolean; report_notice_availability?: string;
  report_notice?: PublicReportNotice | null; decision?: string; decision_reason?: string }) {
  if (item.report_notice_availability === "unavailable") return { decision: "incomplete", label: "Notice status unavailable",
    reason: "The current assessment status could not be verified." };
  if (item.assessment_current === false) {
    const state = item.report_notice?.state;
    return { decision: "incomplete", label: state === "corrected" ? "Classification corrected" : "Assessment under review",
      reason: item.report_notice?.public_note || "This historical assessment is not a current security claim." };
  }
  return { decision: item.decision || "incomplete", label: null, reason: item.decision_reason || "" };
}
