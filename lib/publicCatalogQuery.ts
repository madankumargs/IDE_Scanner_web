import { assessmentPresentation, type PublicReportNotice } from './publicAssessment';
type CatalogRow = { extension_id: string; version: string; display_name: string; publisher: string; decision: string; severity: string; scanned_at: string; scan_id?: string; assessment_current?: boolean; report_notice_availability?: string; report_notice?: PublicReportNotice | null };
export type CatalogParams = { filter?: string; outcome?: string; severity?: string; sort?: string; page?: number };
const severityRank: Record<string,number> = { critical: 5, high: 4, medium: 3, low: 2, info: 1 };
const compare = (a:string,b:string) => a < b ? -1 : a > b ? 1 : 0;

export function filterSortPage<T extends CatalogRow>(items: readonly T[], params: CatalogParams) {
  const query = (params.filter || "").trim().toLowerCase();
  const rows = items.filter(item => `${item.display_name} ${item.extension_id} ${item.publisher}`.toLowerCase().includes(query)
    && (!params.outcome || params.outcome === "all" || assessmentPresentation(item).decision === params.outcome)
    && (!params.severity || params.severity === "all" || item.severity.toLowerCase() === params.severity));
  rows.sort((a,b) => {
    const primary = params.sort === "name" ? compare(a.display_name.toLowerCase(), b.display_name.toLowerCase())
      : params.sort === "severity" ? (severityRank[b.severity.toLowerCase()] || 0) - (severityRank[a.severity.toLowerCase()] || 0)
      : compare(b.scanned_at, a.scanned_at);
    return primary || compare(b.scanned_at, a.scanned_at) || compare(a.extension_id.toLowerCase(), b.extension_id.toLowerCase()) || compare(a.version,b.version) || compare(a.scan_id || "",b.scan_id || "");
  });
  const pages = Math.max(1, Math.ceil(rows.length / 24));
  const page = Math.min(pages, Math.max(1, Math.floor(params.page || 1)));
  return { items: rows.slice((page-1)*24,page*24), matches: rows.length, total: items.length, pages, page };
}
