const HOUR = 60 * 60 * 1000;
export const MAX_PUBLICATION_AGE_HOURS = 30;

export function publicationFreshSince(value, now = Date.now()) {
  const cutoff = String(value || "").trim();
  if (!cutoff) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(cutoff)) {
    throw new Error("Publication freshness cutoff must be an ISO UTC timestamp.");
  }
  const date = new Date(cutoff);
  const time = date.getTime();
  if (!Number.isFinite(time) || date.toISOString() !== cutoff || time > now || now - time > MAX_PUBLICATION_AGE_HOURS * HOUR) {
    throw new Error("Publication freshness cutoff must be within the last 30 hours.");
  }
  return cutoff;
}

export function activeCohortIsFresh(row, build, expectedReports, cutoff) {
  return String(row?.scanner_build || "").toLowerCase() === build
    && Number(row?.expected_reports) === expectedReports
    && Number(row?.report_count_at_activation) === expectedReports
    && Number(row?.dated_reports) === expectedReports
    && typeof row?.oldest_scan_at === "string"
    && Number.isFinite(Date.parse(row.oldest_scan_at))
    && Date.parse(row.oldest_scan_at) >= Date.parse(cutoff)
    && Date.parse(row.newest_scan_at) <= Date.now();
}
