import "server-only";
import { publishedReportCorrection } from "./publishedReportCorrections";
import { projectPublicAssessment } from "./publicAssessment";

type Identity = { scan_id: string; extension_id: string; version: string; artifact_sha256?: string };

/** Public pages have no approved private notice-read budget. Unknown status
 * stays unavailable; the immutable published correction can still be shown. */
export async function attachPublicAssessments<T extends Identity>(items: T[]) {
  return items.map(item => projectPublicAssessment(item, null, Boolean(publishedReportCorrection(item.scan_id))));
}

export function attachVisiblePublicAssessments<T extends Identity>(items: T[], offset: number, limit: number) {
  return attachPublicAssessments(items.slice(offset, offset + limit));
}

export async function attachPublicProductNotice(product: Record<string, unknown> | null) {
  if (!product?.scan || typeof product.scan !== "object") return product;
  const scan = product.scan as Record<string, unknown>;
  const [projection] = await attachPublicAssessments([{ scan_id: String(scan.id || ""),
    extension_id: String(scan.extension_id || ""), version: String(scan.version || ""),
    artifact_sha256: String(scan.artifact_sha256 || "") }]);
  return { ...product, scan: { ...scan, report_notice: projection.report_notice,
    report_notice_availability: projection.report_notice_availability, assessment_current: projection.assessment_current } };
}
