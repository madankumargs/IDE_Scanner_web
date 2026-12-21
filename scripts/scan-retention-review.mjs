// Read-only estimate. Never pass this result to a delete command.
// Validate the query plan against the local schema before a remote review.
export function retentionReview({ batchTables = true } = {}) {
  const references = [
    ["app_scan_publication_release_reports", "scan_id"],
    ["app_team_badges", "scan_id"],
    ["app_team_badges", "scan_job_id"],
    ["app_quality_cases", "scan_id"],
    ["app_report_notices", "scan_id"],
    ["app_guest_scan_access", "job_id"],
    ["app_scan_job_subscribers", "job_id"],
  ];
  if (batchTables)
    references.push(
      ["app_scan_batch_items", "scan_id"],
      ["app_scan_batch_attempts", "scan_id"],
      ["app_scan_batch_attempts", "scan_job_id"],
    );
  // Independent sets avoid scanning all child rows once per candidate.
  const filters = references.map(
    ([table, column]) =>
      "r." +
      (column === "scan_id" ? "scan_id" : "job_id") +
      " NOT IN (SELECT " +
      column +
      " FROM " +
      table +
      " WHERE " +
      column +
      " IS NOT NULL)",
  );
  return `SELECT count(*) AS eligible FROM app_scan_reports r
    JOIN app_scan_jobs j ON j.id=r.job_id
    WHERE j.scan_purpose='public_intelligence' AND j.status='complete'
    AND length(j.expected_scanner_build)=40 AND lower(j.expected_scanner_build)<>lower(?1)
    AND length(?1)=40 AND lower(?1) NOT GLOB '*[^a-f0-9]*'
    AND julianday(j.created_at)<julianday(?2)
    AND length(r.artifact_sha256)=64
    AND (r.extension_id,r.version,r.artifact_sha256) IN (
      SELECT m.extension_id,m.version,m.artifact_sha256
      FROM app_scan_publication_release_reports m
      JOIN app_scan_publication_releases p ON p.id=m.release_id
      JOIN app_scan_reports a ON a.scan_id=m.scan_id
      JOIN app_scan_jobs b ON b.id=a.job_id
      WHERE p.active=1 AND lower(b.expected_scanner_build)=lower(?1)
        AND a.extension_id=m.extension_id AND a.version=m.version AND a.artifact_sha256=m.artifact_sha256
    )
    AND ${filters.join("\n    AND ")}`;
}
