import "server-only";
import { privateDb } from "./cloudflarePrivate";
import { publishedReportCorrection } from "./publishedReportCorrections";
import { projectPublicAssessment, type PublicReportNotice } from "./publicAssessment";

type Identity = { scan_id: string; extension_id: string; version: string; artifact_sha256?: string };

/** Slice before reading notices so publication size cannot amplify a page request. */
export function attachVisiblePublicAssessments<T extends Identity>(items: T[], offset: number, limit: number) {
  return attachPublicAssessments(items.slice(offset, offset + limit));
}

/** Batch public notice reads without changing the bounded gate read path. */
export async function attachPublicAssessments<T extends Identity>(items: T[]) {
  const notices = new Map<string, PublicReportNotice>();
  const ids = [...new Set(items.map(item => item.scan_id).filter(id => !publishedReportCorrection(id)))];
  let available = true;
  try {
    if (ids.length) {
      const db = privateDb();
      if (ids.some(id => !id || id.length > 200)) throw new Error("Invalid scan identity.");
      for (let i = 0; i < ids.length; i += 1000) {
        const result = await db.prepare(`SELECT scan_id,extension_id,version,artifact_sha256,state,
          CASE WHEN length(CAST(public_note AS BLOB))<=10000 THEN public_note ELSE NULL END AS public_note,
          revision,updated_at FROM app_report_notices WHERE scan_id IN (SELECT value FROM json_each(?))`)
          .bind(JSON.stringify(ids.slice(i, i + 1000))).all<PublicReportNotice>();
        if (result.success === false) throw new Error("Notice read failed.");
        for (const notice of result.results || []) notices.set(notice.scan_id, notice);
      }
    }
  } catch { available = false; }
  return items.map(item => projectPublicAssessment(item, notices.get(item.scan_id), Boolean(publishedReportCorrection(item.scan_id)) || available));
}
