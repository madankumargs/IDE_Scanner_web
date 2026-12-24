SELECT 'application_tables' AS metric, (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name GLOB 'app_*') AS value
UNION ALL
SELECT 'registry_tables' AS metric, (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name GLOB 'registry_*') AS value
UNION ALL
SELECT 'batch_slots' AS metric, (SELECT COUNT(*) FROM app_scan_batch_slots) AS value
UNION ALL
SELECT 'users' AS metric, (SELECT COUNT(*) FROM app_users) AS value
UNION ALL
SELECT 'profiles' AS metric, (SELECT COUNT(*) FROM app_profiles) AS value
UNION ALL
SELECT 'teams' AS metric, (SELECT COUNT(*) FROM app_teams) AS value
UNION ALL
SELECT 'members' AS metric, (SELECT COUNT(*) FROM app_team_members) AS value
UNION ALL
SELECT 'team_state' AS metric, (SELECT COUNT(*) FROM app_team_state) AS value
UNION ALL
SELECT 'jobs' AS metric, (SELECT COUNT(*) FROM app_scan_jobs) AS value
UNION ALL
SELECT 'complete_jobs' AS metric, (SELECT COUNT(*) FROM app_scan_jobs WHERE status='complete') AS value
UNION ALL
SELECT 'dispatchable_jobs' AS metric, (SELECT COUNT(*) FROM app_scan_jobs WHERE status IN ('queued','running')) AS value
UNION ALL
SELECT 'reports' AS metric, (SELECT COUNT(*) FROM app_scan_reports) AS value
UNION ALL
SELECT 'inline_reports' AS metric, (SELECT COUNT(*) FROM app_scan_reports WHERE json_valid(report_json)=1 AND json_extract(report_json,'$.format') IS NULL) AS value
UNION ALL
SELECT 'previous_pointers' AS metric, (SELECT COUNT(*) FROM app_scan_reports WHERE json_extract(report_json,'$.format')='abscissa-scan-archive-v1' AND json_extract(report_json,'$.generation')='previous') AS value
UNION ALL
SELECT 'legacy_pointers' AS metric, (SELECT COUNT(*) FROM app_scan_reports WHERE json_extract(report_json,'$.format')='abscissa-scan-archive-v1' AND json_extract(report_json,'$.generation')='legacy') AS value
UNION ALL
SELECT 'malformed_pointer_identity' AS metric, (SELECT COUNT(*) FROM app_scan_reports WHERE json_extract(report_json,'$.format')='abscissa-scan-archive-v1' AND (coalesce(json_extract(report_json,'$.scan_id'),'')<>scan_id OR coalesce(json_extract(report_json,'$.extension_id'),'')<>extension_id OR coalesce(json_extract(report_json,'$.version'),'')<>version OR coalesce(json_extract(report_json,'$.artifact_sha256'),'')<>artifact_sha256 OR length(coalesce(json_extract(report_json,'$.report_sha256'),''))<>64 OR coalesce(json_extract(report_json,'$.report_sha256'),'') GLOB '*[^0-9a-f]*')) AS value
UNION ALL
SELECT 'chunks' AS metric, (SELECT COUNT(*) FROM app_scan_report_chunks) AS value
UNION ALL
SELECT 'previews' AS metric, (SELECT COUNT(*) FROM app_scan_report_previews) AS value
UNION ALL
SELECT 'events' AS metric, (SELECT COUNT(*) FROM app_scan_job_events) AS value
UNION ALL
SELECT 'subscribers' AS metric, (SELECT COUNT(*) FROM app_scan_job_subscribers) AS value
UNION ALL
SELECT 'guest_acl' AS metric, (SELECT COUNT(*) FROM app_guest_scan_access) AS value
UNION ALL
SELECT 'guest_trials' AS metric, (SELECT COUNT(*) FROM app_guest_scan_trials) AS value
UNION ALL
SELECT 'active_releases' AS metric, (SELECT COUNT(*) FROM app_scan_publication_releases WHERE active=1) AS value
UNION ALL
SELECT 'exact_public_members' AS metric, (SELECT COUNT(*) FROM app_scan_publication_release_reports m JOIN app_scan_publication_releases l ON l.id=m.release_id JOIN app_scan_reports r ON r.scan_id=m.scan_id JOIN app_scan_jobs j ON j.id=r.job_id WHERE l.active=1 AND l.activated_at IS NOT NULL AND l.accuracy_gate_sha256='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' AND lower(m.extension_id)=lower(r.extension_id) AND m.version=r.version AND m.artifact_sha256=r.artifact_sha256 AND j.scan_purpose='public_intelligence') AS value
UNION ALL
SELECT 'public_private_or_guest' AS metric, (SELECT COUNT(*) FROM app_scan_publication_release_reports m JOIN app_scan_reports r ON r.scan_id=m.scan_id JOIN app_scan_jobs j ON j.id=r.job_id WHERE j.scan_purpose<>'public_intelligence') AS value
UNION ALL
SELECT 'subscriber_entitled' AS metric, (SELECT COUNT(*) FROM app_scan_reports r JOIN app_scan_jobs j ON r.job_id=j.id JOIN app_scan_job_subscribers s ON j.id=s.job_id WHERE s.user_id='d1-rehearsal-20261224-owner' AND j.scan_purpose IN ('user_request','guest_trial','team_badge')) AS value
UNION ALL
SELECT 'subscriber_denied' AS metric, (SELECT COUNT(*) FROM app_scan_reports r JOIN app_scan_jobs j ON r.job_id=j.id JOIN app_scan_job_subscribers s ON j.id=s.job_id WHERE s.user_id='d1-rehearsal-20261224-stranger' AND j.scan_purpose IN ('user_request','guest_trial','team_badge')) AS value
UNION ALL
SELECT 'guest_entitled' AS metric, (SELECT COUNT(*) FROM app_scan_reports r JOIN app_scan_jobs j ON r.job_id=j.id JOIN app_guest_scan_access g ON j.id=g.job_id WHERE g.token_hash='ca00db963453dd5a5b2449e87e1094dccac40d1b2224156255d9a78b554167ba' AND j.scan_purpose='guest_trial') AS value
UNION ALL
SELECT 'guest_wrong_token' AS metric, (SELECT COUNT(*) FROM app_scan_reports r JOIN app_scan_jobs j ON r.job_id=j.id JOIN app_guest_scan_access g ON j.id=g.job_id WHERE g.token_hash='c205a04605cd457c0083210cc2e2b8155e9e7a5357f99f42b5cce5df193634a5' AND j.scan_purpose='guest_trial') AS value;
