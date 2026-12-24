-- Apply only to a new writable scan metadata generation after ordinary schema
-- migrations. Do not add this to the live migration directory: building an
-- index on either full historical D1 database can require unavailable space.
CREATE INDEX IF NOT EXISTS app_scan_jobs_public_identity_ci_idx
  ON app_scan_jobs(scan_purpose, expected_scanner_build, lower(extension_id), version, status);
CREATE INDEX IF NOT EXISTS app_scan_reports_fresh_release_idx
  ON app_scan_reports(lower(extension_id), version, created_at DESC);
CREATE INDEX IF NOT EXISTS app_scan_reports_fresh_page_idx
  ON app_scan_reports(created_at DESC, scan_id DESC);
