CREATE INDEX IF NOT EXISTS app_release_extension_lookup
  ON app_scan_publication_release_reports(release_id, lower(extension_id), version);
