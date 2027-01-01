import { publishedReportCorrections } from './publishedReportCorrections';

export type CatalogNotice = { scan_id: string; extension_id: string; version: string; artifact_sha256: string; state: string };
export const MAX_CATALOG_NOTICES = 4096;
export const catalogNoticeSql = `SELECT scan_id,extension_id,version,artifact_sha256,state
  FROM app_report_notices LIMIT ${MAX_CATALOG_NOTICES + 1}`;

/** Bound the merged projection as well as the database read. Static corrections
 * take precedence over a database notice for the same scan. */
export function projectCatalogNotices(rows: CatalogNotice[]): CatalogNotice[] | null {
  if (rows.length > MAX_CATALOG_NOTICES) return null;
  const notices = new Map(rows.map(row => [row.scan_id, row]));
  for (const correction of publishedReportCorrections()) notices.set(correction.scan_id, correction);
  if (notices.size > MAX_CATALOG_NOTICES) return null;
  return [...notices.values()].map(({ scan_id, extension_id, version, artifact_sha256, state }) =>
    ({ scan_id, extension_id, version, artifact_sha256, state }));
}
