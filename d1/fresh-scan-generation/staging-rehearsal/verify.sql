SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name GLOB 'app_*') AS application_tables,
  (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name GLOB 'registry_*') AS registry_tables,
  (SELECT COUNT(*) FROM app_scan_batch_slots) AS batch_slots,
  (SELECT COUNT(*) FROM app_users) AS users,
  (SELECT COUNT(*) FROM app_profiles) AS profiles,
  (SELECT COUNT(*) FROM app_teams) AS teams,
  (SELECT COUNT(*) FROM app_team_members) AS members;

SELECT (SELECT COUNT(*) FROM app_team_state) AS team_state,
  (SELECT COUNT(*) FROM app_scan_jobs) AS jobs,
  (SELECT COUNT(*) FROM app_scan_jobs WHERE status='complete') AS complete_jobs,
  (SELECT COUNT(*) FROM app_scan_jobs WHERE status IN ('queued','running')) AS dispatchable_jobs,
  (SELECT COUNT(*) FROM app_scan_reports) AS reports,
  (SELECT COUNT(*) FROM app_scan_reports WHERE json_valid(report_json)=1 AND json_extract(report_json,'$.format') IS NULL) AS inline_reports,
  (SELECT COUNT(*) FROM app_scan_reports WHERE json_extract(report_json,'$.format')='abscissa-scan-archive-v1' AND json_extract(report_json,'$.generation')='previous') AS previous_pointers;

SELECT (SELECT COUNT(*) FROM app_scan_reports WHERE json_extract(report_json,'$.format')='abscissa-scan-archive-v1' AND json_extract(report_json,'$.generation')='legacy') AS legacy_pointers,
  (SELECT COUNT(*) FROM app_scan_reports WHERE json_extract(report_json,'$.format')='abscissa-scan-archive-v1' AND (coalesce(json_extract(report_json,'$.scan_id'),'')<>scan_id OR coalesce(json_extract(report_json,'$.extension_id'),'')<>extension_id OR coalesce(json_extract(report_json,'$.version'),'')<>version OR coalesce(json_extract(report_json,'$.artifact_sha256'),'')<>artifact_sha256 OR length(coalesce(json_extract(report_json,'$.report_sha256'),''))<>64 OR coalesce(json_extract(report_json,'$.report_sha256'),'') GLOB '*[^0-9a-f]*')) AS malformed_pointer_identity,
  (SELECT COUNT(*) FROM app_scan_report_chunks) AS chunks,
  (SELECT COUNT(*) FROM app_scan_report_previews) AS previews,
  (SELECT COUNT(*) FROM app_scan_job_events) AS events,
  (SELECT COUNT(*) FROM app_scan_job_subscribers) AS subscribers,
  (SELECT COUNT(*) FROM app_guest_scan_access) AS guest_acl;

SELECT (SELECT COUNT(*) FROM app_guest_scan_trials) AS guest_trials,
  (SELECT COUNT(*) FROM app_scan_publication_releases WHERE active=1) AS active_releases,
  (SELECT COUNT(*) FROM app_scan_publication_release_reports m JOIN app_scan_publication_releases l ON l.id=m.release_id JOIN app_scan_reports r ON r.scan_id=m.scan_id JOIN app_scan_jobs j ON j.id=r.job_id WHERE l.active=1 AND l.activated_at IS NOT NULL AND l.accuracy_gate_sha256='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' AND lower(m.extension_id)=lower(r.extension_id) AND m.version=r.version AND m.artifact_sha256=r.artifact_sha256 AND j.scan_purpose='public_intelligence') AS exact_public_members,
  (SELECT COUNT(*) FROM app_scan_publication_release_reports m JOIN app_scan_reports r ON r.scan_id=m.scan_id JOIN app_scan_jobs j ON j.id=r.job_id WHERE j.scan_purpose<>'public_intelligence') AS public_private_or_guest,
  (SELECT COUNT(*) FROM app_scan_reports r JOIN app_scan_jobs j ON r.job_id=j.id JOIN app_scan_job_subscribers s ON j.id=s.job_id WHERE s.user_id='d1-rehearsal-20261224-owner' AND j.scan_purpose IN ('user_request','guest_trial','team_badge')) AS subscriber_entitled,
  (SELECT COUNT(*) FROM app_scan_reports r JOIN app_scan_jobs j ON r.job_id=j.id JOIN app_scan_job_subscribers s ON j.id=s.job_id WHERE s.user_id='d1-rehearsal-20261224-stranger' AND j.scan_purpose IN ('user_request','guest_trial','team_badge')) AS subscriber_denied,
  (SELECT COUNT(*) FROM app_scan_reports r JOIN app_scan_jobs j ON r.job_id=j.id JOIN app_guest_scan_access g ON j.id=g.job_id WHERE g.token_hash='ca00db963453dd5a5b2449e87e1094dccac40d1b2224156255d9a78b554167ba' AND j.scan_purpose='guest_trial') AS guest_entitled;

SELECT (SELECT COUNT(*) FROM app_scan_reports r JOIN app_scan_jobs j ON r.job_id=j.id JOIN app_guest_scan_access g ON j.id=g.job_id WHERE g.token_hash='c205a04605cd457c0083210cc2e2b8155e9e7a5357f99f42b5cce5df193634a5' AND j.scan_purpose='guest_trial') AS guest_wrong_token;
