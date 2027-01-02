import { publishedReportCorrections } from './publishedReportCorrections';

export type CatalogNotice = { scan_id: string; extension_id: string; version: string; artifact_sha256: string; state: string; note_valid: number };
export const MAX_CATALOG_NOTICES = 4096;
export const catalogNoticeSql = `SELECT scan_id,extension_id,version,artifact_sha256,state,
  CASE WHEN typeof(public_note) = 'text' AND length(CAST(public_note AS BLOB)) BETWEEN 1 AND 10000
    THEN 1 ELSE 0 END AS note_valid
  FROM app_report_notices LIMIT ${MAX_CATALOG_NOTICES + 1}`;

/** Bound the merged projection as well as the database read. Static corrections
 * take precedence over a database notice for the same scan. */
export function projectCatalogNotices(rows: CatalogNotice[]): CatalogNotice[] | null {
  if (rows.length > MAX_CATALOG_NOTICES) return null;
  const notices = new Map(rows.map(row => [row.scan_id, row]));
  for (const correction of publishedReportCorrections()) {
    const { scan_id, extension_id, version, artifact_sha256, state, public_note } = correction;
    const size = new TextEncoder().encode(public_note).length;
    notices.set(scan_id, { scan_id, extension_id, version, artifact_sha256, state, note_valid: size > 0 && size <= 10000 ? 1 : 0 });
  }
  if (notices.size > MAX_CATALOG_NOTICES) return null;
  const projected = [...notices.values()].map(({ scan_id, extension_id, version, artifact_sha256, state, note_valid }) =>
    ({ scan_id, extension_id, version, artifact_sha256, state, note_valid }));
  // Keep the bound on the SQL parameter too, including static corrections.
  return new TextEncoder().encode(JSON.stringify(projected)).length <= 2_000_000 ? projected : null;
}
