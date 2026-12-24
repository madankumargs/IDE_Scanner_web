CREATE TABLE IF NOT EXISTS registry_sections (
  section TEXT PRIMARY KEY NOT NULL,
  generated_at TEXT NOT NULL,
  payload TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS registry_product_chunks (
  extension_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  generated_at TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (extension_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS registry_product_chunks_extension_idx
  ON registry_product_chunks (extension_id, chunk_index);


CREATE TABLE IF NOT EXISTS registry_section_chunks (
  section TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  generated_at TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (section, chunk_index)
);

CREATE INDEX IF NOT EXISTS registry_section_chunks_section_idx
  ON registry_section_chunks (section, chunk_index);


-- Stage registry snapshots under an immutable publication id and flip one
-- pointer only after every section and product chunk has been written.
-- The legacy chunk tables remain available for the transition fallback in the
-- application; new imports use these generation-addressed tables.
CREATE TABLE IF NOT EXISTS registry_publications (
  id TEXT PRIMARY KEY NOT NULL,
  generated_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS registry_publication_state (
  state_key TEXT PRIMARY KEY NOT NULL,
  publication_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS registry_section_chunks_v2 (
  publication_id TEXT NOT NULL,
  section TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  generated_at TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (publication_id, section, chunk_index)
);

CREATE INDEX IF NOT EXISTS registry_section_chunks_v2_lookup_idx
  ON registry_section_chunks_v2 (publication_id, section, chunk_index);

CREATE TABLE IF NOT EXISTS registry_product_chunks_v2 (
  publication_id TEXT NOT NULL,
  extension_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  generated_at TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (publication_id, extension_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS registry_product_chunks_v2_lookup_idx
  ON registry_product_chunks_v2 (publication_id, extension_id, chunk_index);


-- Cloudflare-backed private product state.
-- Public registry rows remain in the existing tables; these app_* tables are
-- deliberately isolated so the private product can operate when Supabase is
-- unavailable or rate limited.

CREATE TABLE IF NOT EXISTS app_users (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT 'github',
  provider_subject TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_profiles (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  role TEXT,
  primary_ide TEXT,
  use_case TEXT,
  onboarding_completed INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS app_sessions_user_idx ON app_sessions(user_id, expires_at);

CREATE TABLE IF NOT EXISTS app_teams (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_team_members (
  team_id TEXT NOT NULL REFERENCES app_teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL,
  PRIMARY KEY(team_id, user_id)
);

CREATE INDEX IF NOT EXISTS app_team_members_user_idx ON app_team_members(user_id, created_at);

CREATE TABLE IF NOT EXISTS app_team_state (
  team_id TEXT PRIMARY KEY NOT NULL REFERENCES app_teams(id) ON DELETE CASCADE,
  state_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_scan_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  extension_id TEXT NOT NULL,
  version TEXT NOT NULL,
  profile TEXT NOT NULL DEFAULT 'deep',
  status TEXT NOT NULL DEFAULT 'queued',
  lifecycle_stage TEXT NOT NULL DEFAULT 'queued',
  requested_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  requester_hash TEXT,
  scan_purpose TEXT NOT NULL DEFAULT 'user_request',
  expected_scanner_build TEXT,
  target_platform TEXT,
  github_run_id INTEGER,
  runner_id TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  dispatch_count INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  callback_error TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  result_received_at TEXT,
  completed_at TEXT,
  updated_at TEXT NOT NULL,
  last_event_at TEXT
);

CREATE INDEX IF NOT EXISTS app_scan_jobs_lookup_idx ON app_scan_jobs(extension_id, version, profile, status, created_at);
CREATE INDEX IF NOT EXISTS app_scan_jobs_user_idx ON app_scan_jobs(requested_by, created_at);

CREATE TABLE IF NOT EXISTS app_scan_job_subscribers (
  job_id TEXT NOT NULL REFERENCES app_scan_jobs(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY(job_id, user_id)
);

CREATE TABLE IF NOT EXISTS app_scan_job_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES app_scan_jobs(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  event_type TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS app_scan_job_events_job_idx ON app_scan_job_events(job_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app_scan_reports (
  scan_id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL UNIQUE REFERENCES app_scan_jobs(id) ON DELETE CASCADE,
  extension_id TEXT NOT NULL,
  version TEXT NOT NULL,
  artifact_sha256 TEXT NOT NULL,
  report_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS app_scan_reports_artifact_idx ON app_scan_reports(extension_id, version, created_at DESC);

CREATE TABLE IF NOT EXISTS app_notification_deliveries (
  id TEXT PRIMARY KEY NOT NULL,
  team_id TEXT NOT NULL REFERENCES app_teams(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'generic_webhook',
  target TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  delivered_at TEXT,
  next_attempt_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS app_notification_delivery_idx ON app_notification_deliveries(status, next_attempt_at);


CREATE TABLE IF NOT EXISTS app_team_invitations (
  id TEXT PRIMARY KEY NOT NULL,
  team_id TEXT NOT NULL REFERENCES app_teams(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  created_by TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS app_team_invitations_team_idx ON app_team_invitations(team_id, created_at DESC);
CREATE INDEX IF NOT EXISTS app_team_invitations_pending_idx ON app_team_invitations(token_hash, accepted_at, expires_at);


-- Small, abuse-resistant anonymous Deep Scan trial.
-- The trial key is an HMAC-derived requester fingerprint; raw IP addresses
-- are never stored. Access is granted by a separate hashed HttpOnly cookie.

CREATE TABLE IF NOT EXISTS app_guest_scan_trials (
  trial_key TEXT PRIMARY KEY NOT NULL,
  scan_count INTEGER NOT NULL DEFAULT 0,
  window_started_at TEXT NOT NULL,
  last_scan_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_guest_scan_access (
  job_id TEXT PRIMARY KEY NOT NULL REFERENCES app_scan_jobs(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  trial_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS app_guest_scan_access_token_idx ON app_guest_scan_access(token_hash, created_at DESC);


CREATE TABLE IF NOT EXISTS app_ai_usage (
  user_id TEXT NOT NULL,
  feature TEXT NOT NULL,
  window_started_at TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, feature)
);


CREATE TABLE IF NOT EXISTS app_email_auth_codes (
  email TEXT PRIMARY KEY NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);


-- Team-owned exact-release badges. The public token exposes only a sanitized
-- projection; all workspace metadata remains behind team authorization.
CREATE TABLE IF NOT EXISTS app_team_badges (
  id TEXT PRIMARY KEY NOT NULL,
  team_id TEXT NOT NULL REFERENCES app_teams(id) ON DELETE CASCADE,
  extension_id TEXT NOT NULL,
  badge_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'exact_release' CHECK (mode IN ('exact_release', 'latest')),
  version TEXT NOT NULL,
  scan_id TEXT REFERENCES app_scan_reports(scan_id) ON DELETE SET NULL,
  scan_job_id TEXT REFERENCES app_scan_jobs(id) ON DELETE SET NULL,
  artifact_sha256 TEXT,
  public_token TEXT NOT NULL UNIQUE,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'stale', 'failed', 'revoked')),
  decision TEXT,
  verdict TEXT,
  public_outcome TEXT,
  trust_tier TEXT,
  trust_label TEXT,
  coverage_percent REAL,
  risk_score REAL,
  malware_score REAL,
  scanned_at TEXT,
  last_error TEXT,
  revoked_at TEXT,
  created_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(team_id, badge_key)
);

CREATE INDEX IF NOT EXISTS app_team_badges_team_status_idx
  ON app_team_badges(team_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS app_team_badges_team_extension_idx
  ON app_team_badges(team_id, extension_id, updated_at DESC);


ALTER TABLE app_team_badges ADD COLUMN capability_assessment TEXT;


ALTER TABLE app_notification_deliveries ADD COLUMN delivery_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS app_notification_delivery_key_idx
  ON app_notification_deliveries(delivery_key)
  WHERE delivery_key IS NOT NULL;


-- A runner heartbeat must be independent of scan completion. A healthy worker
-- can legitimately poll an empty queue for hours, and completion timestamps
-- would make that healthy worker look stale.
CREATE TABLE IF NOT EXISTS app_scan_runner_status (
  id TEXT PRIMARY KEY NOT NULL,
  runner_id TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_claimed_at TEXT,
  last_completed_at TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);


CREATE TABLE IF NOT EXISTS app_scan_publication_releases (
  id TEXT PRIMARY KEY NOT NULL,
  policy_version TEXT NOT NULL,
  ruleset_version TEXT NOT NULL,
  score_schema_version TEXT NOT NULL,
  scanner_build TEXT NOT NULL,
  expected_reports INTEGER NOT NULL,
  report_count_at_activation INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  activated_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS app_scan_publication_active_idx
  ON app_scan_publication_releases(active)
  WHERE active = 1;

CREATE TABLE IF NOT EXISTS app_scan_publication_release_reports (
  release_id TEXT NOT NULL REFERENCES app_scan_publication_releases(id) ON DELETE CASCADE,
  scan_id TEXT NOT NULL REFERENCES app_scan_reports(scan_id) ON DELETE CASCADE,
  extension_id TEXT NOT NULL,
  version TEXT NOT NULL,
  artifact_sha256 TEXT NOT NULL,
  PRIMARY KEY (release_id, scan_id),
  UNIQUE (release_id, extension_id, version)
);

CREATE INDEX IF NOT EXISTS app_scan_publication_release_reports_release_idx
  ON app_scan_publication_release_reports(release_id, extension_id, version);


CREATE TABLE IF NOT EXISTS feedback_submissions (
  id TEXT PRIMARY KEY NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('bug', 'suggestion', 'report_clarity', 'other')),
  message TEXT NOT NULL CHECK (length(message) BETWEEN 3 AND 4000),
  contact_email TEXT,
  page_path TEXT NOT NULL DEFAULT '',
  requester_hash TEXT NOT NULL,
  email_status TEXT NOT NULL DEFAULT 'pending' CHECK (email_status IN ('pending', 'sent', 'failed', 'skipped')),
  email_error TEXT,
  emailed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS feedback_submissions_requester_created
  ON feedback_submissions(requester_hash, created_at DESC);


ALTER TABLE app_scan_publication_releases ADD COLUMN accuracy_gate_corpus_id TEXT;
ALTER TABLE app_scan_publication_releases ADD COLUMN accuracy_gate_corpus_version TEXT;
ALTER TABLE app_scan_publication_releases ADD COLUMN accuracy_gate_sha256 TEXT;


-- Keep source evidence independently bounded from the canonical report row.
-- Large VSIX inventories can otherwise exceed D1's per-value limit even when
-- the decision and finding graph are valid.
CREATE TABLE IF NOT EXISTS app_scan_report_previews (
  scan_id TEXT NOT NULL REFERENCES app_scan_reports(scan_id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY(scan_id, path)
);

CREATE INDEX IF NOT EXISTS app_scan_report_previews_scan_idx
  ON app_scan_report_previews(scan_id, path);


CREATE TABLE IF NOT EXISTS app_scan_report_chunks (
  scan_id TEXT NOT NULL REFERENCES app_scan_reports(scan_id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY (scan_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS app_scan_report_chunks_scan_idx
  ON app_scan_report_chunks(scan_id, chunk_index);


CREATE TABLE IF NOT EXISTS app_agent_reports (
  id TEXT PRIMARY KEY NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  agent_json TEXT NOT NULL,
  summary_json TEXT NOT NULL,
  report_json TEXT NOT NULL,
  report_chunk_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS app_agent_reports_created_idx
  ON app_agent_reports(created_at DESC);

CREATE TABLE IF NOT EXISTS app_agent_report_chunks (
  report_id TEXT NOT NULL REFERENCES app_agent_reports(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY(report_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS app_agent_report_chunks_report_idx
  ON app_agent_report_chunks(report_id, chunk_index);


-- OAuth 2.1 state for the GuardRails MCP resource server. Tokens and
-- authorization codes are stored only as SHA-256 hashes.

CREATE TABLE IF NOT EXISTS app_oauth_clients (
  client_id TEXT PRIMARY KEY NOT NULL,
  client_name TEXT NOT NULL DEFAULT '',
  redirect_uris_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_oauth_authorization_codes (
  code_hash TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES app_oauth_clients(client_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS app_oauth_codes_user_idx ON app_oauth_authorization_codes(user_id, expires_at);

CREATE TABLE IF NOT EXISTS app_oauth_access_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES app_oauth_clients(client_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS app_oauth_tokens_user_idx ON app_oauth_access_tokens(user_id, expires_at);


-- Keep worker claims and candidate deduplication bounded as the scan queue grows.
CREATE INDEX IF NOT EXISTS app_scan_jobs_claim_build_idx
  ON app_scan_jobs(status, expected_scanner_build, created_at);

CREATE INDEX IF NOT EXISTS app_scan_jobs_public_identity_idx
  ON app_scan_jobs(scan_purpose, expected_scanner_build, extension_id, version, status);


CREATE TABLE IF NOT EXISTS app_oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES app_oauth_clients(client_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS app_oauth_refresh_tokens_user_idx ON app_oauth_refresh_tokens(user_id, expires_at);


-- Machine credentials for Cloudflare-backed GuardRails workspaces. Only the
-- SHA-256 digest is stored; the raw key is returned once at creation time.
CREATE TABLE IF NOT EXISTS app_workspace_api_keys (
  id TEXT PRIMARY KEY NOT NULL,
  team_id TEXT NOT NULL REFERENCES app_teams(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL DEFAULT '["gate:read","collector:write"]',
  created_by TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  last_used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS app_workspace_api_keys_team_idx
  ON app_workspace_api_keys(team_id, created_at DESC);


-- Optional visitor telemetry and operational request health. No raw IPs, prompts,
-- provider responses, search text, full referrer URLs, or auth tokens.
CREATE TABLE IF NOT EXISTS app_analytics_events (
  id TEXT PRIMARY KEY NOT NULL,
  occurred_at TEXT NOT NULL,
  name TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '',
  session_id TEXT NOT NULL DEFAULT '',
  user_id TEXT,
  referrer TEXT NOT NULL DEFAULT '',
  utm_source TEXT NOT NULL DEFAULT '',
  utm_medium TEXT NOT NULL DEFAULT '',
  utm_campaign TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  browser TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  asn TEXT NOT NULL DEFAULT '',
  bot_score INTEGER,
  provider TEXT NOT NULL DEFAULT '',
  operation TEXT NOT NULL DEFAULT '',
  status INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS app_analytics_time_idx ON app_analytics_events(occurred_at);
CREATE INDEX IF NOT EXISTS app_analytics_name_idx ON app_analytics_events(name,occurred_at);
CREATE INDEX IF NOT EXISTS app_analytics_session_idx ON app_analytics_events(session_id,occurred_at);
CREATE TABLE IF NOT EXISTS app_analytics_limits (
  key TEXT PRIMARY KEY NOT NULL,
  hits INTEGER NOT NULL DEFAULT 1,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS app_analytics_limits_expiry_idx ON app_analytics_limits(expires_at);
CREATE TABLE IF NOT EXISTS app_blog_posts (
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published')),
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT
);
CREATE INDEX IF NOT EXISTS app_blog_public_idx ON app_blog_posts(status,published_at);


CREATE TABLE IF NOT EXISTS app_admin_members (
 user_id TEXT PRIMARY KEY REFERENCES app_users(id), role TEXT NOT NULL CHECK(role IN ('viewer','operator','editor','publisher','administrator')),
 active INTEGER NOT NULL DEFAULT 1, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_admin_audit (
 id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL, subject TEXT NOT NULL,
 outcome TEXT NOT NULL, details_json TEXT NOT NULL DEFAULT '{}', occurred_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS app_admin_audit_time ON app_admin_audit(occurred_at);
CREATE TABLE IF NOT EXISTS app_admin_incidents (
 fingerprint TEXT PRIMARY KEY, kind TEXT NOT NULL, subject TEXT NOT NULL, severity TEXT NOT NULL,
 summary TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open', first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
 acknowledged_by TEXT, acknowledged_at TEXT, notification_state TEXT NOT NULL DEFAULT 'pending', notified_at TEXT
);
CREATE TABLE IF NOT EXISTS app_report_notices (
 scan_id TEXT PRIMARY KEY, extension_id TEXT NOT NULL, version TEXT NOT NULL, artifact_sha256 TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('under_review','corrected','withdrawn','resolved')),
 public_note TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS app_report_notice_release ON app_report_notices(extension_id,version);
CREATE TABLE IF NOT EXISTS app_quality_cases (
 id TEXT PRIMARY KEY, scan_id TEXT NOT NULL, extension_id TEXT NOT NULL, release_version TEXT NOT NULL,
 rule_id TEXT NOT NULL, label TEXT NOT NULL CHECK(label IN ('unconfirmed','confirmed_issue','false_positive','disputed')),
 rationale TEXT NOT NULL, evidence_url TEXT NOT NULL, last_review_id TEXT, revision INTEGER NOT NULL DEFAULT 1, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_quality_reviews (
 id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES app_quality_cases(id), label TEXT NOT NULL,
 rationale TEXT NOT NULL, actor_id TEXT NOT NULL, occurred_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_llm_usage (
 id TEXT PRIMARY KEY, provider TEXT NOT NULL, model TEXT NOT NULL, input_tokens INTEGER, output_tokens INTEGER,
 input_usd_per_million REAL, output_usd_per_million REAL, pricing_version TEXT, occurred_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS app_llm_usage_time ON app_llm_usage(occurred_at);
CREATE TABLE IF NOT EXISTS app_llm_pricing (
 provider TEXT NOT NULL, model TEXT NOT NULL, input_usd_per_million REAL NOT NULL CHECK(input_usd_per_million>=0),
 output_usd_per_million REAL NOT NULL CHECK(output_usd_per_million>=0), revision INTEGER NOT NULL DEFAULT 1,
 updated_by TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(provider,model)
);
CREATE TABLE IF NOT EXISTS app_product_facts (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, statement TEXT NOT NULL, source_url TEXT NOT NULL,
 lifecycle TEXT NOT NULL CHECK(lifecycle IN ('shipped','beta','planned')), state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','approved','withdrawn')),
 revision INTEGER NOT NULL DEFAULT 1, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL, approved_by TEXT, approved_at TEXT, expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_social_posts (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, caption TEXT NOT NULL, hashtags_json TEXT NOT NULL,
 slides_json TEXT NOT NULL, facts_json TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'draft'
 CHECK(state IN ('draft','in_review','approved','scheduled','preparing','processing','publishing','published','failed','unknown','cancelled','blocked')),
 revision INTEGER NOT NULL DEFAULT 1, artifact_hash TEXT NOT NULL, approved_hash TEXT, approved_by TEXT, approved_at TEXT,
 scheduled_at TEXT, company_urn TEXT, document_urn TEXT, remote_post_urn TEXT, publish_attempted_at TEXT,
 lease_until TEXT, last_error TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS app_social_posts_due ON app_social_posts(state,scheduled_at);
CREATE TABLE IF NOT EXISTS app_admin_sso_tickets (
 token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, challenge TEXT NOT NULL, expires_at TEXT NOT NULL
);

ALTER TABLE app_workspace_api_keys ADD COLUMN expires_at TEXT;
CREATE TABLE IF NOT EXISTS app_api_key_usage (
 key_id TEXT NOT NULL, day TEXT NOT NULL, requests INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(key_id,day)
);


-- Private batches live in ABSCISSA_SCAN_DATA. Only admitted work needs a job.
CREATE TABLE IF NOT EXISTS app_scan_batches (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL CHECK (length(trim(idempotency_key)) > 0),
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','partial','failed')),
  total_items INTEGER NOT NULL CHECK (total_items BETWEEN 1 AND 5),
  completed_items INTEGER NOT NULL DEFAULT 0 CHECK (completed_items >= 0),
  failed_items INTEGER NOT NULL DEFAULT 0 CHECK (failed_items >= 0),
  incomplete_items INTEGER NOT NULL DEFAULT 0 CHECK (incomplete_items >= 0),
  reused_items INTEGER NOT NULL DEFAULT 0 CHECK (reused_items BETWEEN 0 AND completed_items),
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL,
  CHECK (completed_items + failed_items + incomplete_items <= total_items),
  UNIQUE (user_id, idempotency_key)
) STRICT;
CREATE INDEX IF NOT EXISTS app_scan_batches_history_idx ON app_scan_batches(user_id, created_at DESC, id);
CREATE INDEX IF NOT EXISTS app_scan_batches_queue_idx ON app_scan_batches(status, created_at, id);

CREATE TABLE IF NOT EXISTS app_scan_batch_items (
  id TEXT PRIMARY KEY NOT NULL,
  batch_id TEXT NOT NULL REFERENCES app_scan_batches(id) ON DELETE CASCADE,
  extension_id TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(extension_id)) > 0 AND extension_id = trim(extension_id)),
  version TEXT NOT NULL CHECK (length(trim(version)) > 0),
  registry TEXT NOT NULL CHECK (registry IN ('vs-marketplace','openvsx')),
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 5),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','reserved','dispatched','scanning','completed','failed')),
  analysis_status TEXT NOT NULL DEFAULT 'pending' CHECK (analysis_status IN ('pending','complete','incomplete','unknown')),
  report_status TEXT NOT NULL DEFAULT 'pending' CHECK (report_status IN ('pending','ready','unavailable')),
  result_source TEXT CHECK (result_source IN ('new','shared','reused')),
  current_attempt_id TEXT,
  scan_id TEXT REFERENCES app_scan_reports(scan_id) ON DELETE SET NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 3),
  error_code TEXT,
  error_message TEXT,
  started_at TEXT,
  finished_at TEXT,
  UNIQUE (batch_id, extension_id),
  UNIQUE (batch_id, position),
  FOREIGN KEY (id, current_attempt_id) REFERENCES app_scan_batch_attempts(batch_item_id, id)
) STRICT;
CREATE INDEX IF NOT EXISTS app_scan_batch_items_report_idx ON app_scan_batch_items(scan_id);
CREATE INDEX IF NOT EXISTS app_scan_batch_items_queue_idx ON app_scan_batch_items(status, batch_id, position);

CREATE TABLE IF NOT EXISTS app_scan_batch_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  batch_item_id TEXT NOT NULL REFERENCES app_scan_batch_items(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL CHECK (attempt_number BETWEEN 1 AND 3),
  scan_job_id TEXT REFERENCES app_scan_jobs(id) ON DELETE SET NULL,
  -- Joining an existing single scan must never exempt that scan from its quota.
  creates_job INTEGER NOT NULL DEFAULT 0 CHECK (creates_job IN (0,1)),
  scan_id TEXT REFERENCES app_scan_reports(scan_id) ON DELETE SET NULL,
  github_run_id INTEGER,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','reserved','dispatched','scanning','completed','failed')),
  dispatch_count INTEGER NOT NULL DEFAULT 0 CHECK (dispatch_count >= 0),
  last_dispatch_at TEXT,
  next_dispatch_at TEXT,
  last_progress_at TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE (batch_item_id, attempt_number),
  UNIQUE (batch_item_id, id)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS app_scan_batch_origin_idx ON app_scan_batch_attempts(scan_job_id) WHERE creates_job = 1;
CREATE INDEX IF NOT EXISTS app_scan_batch_attempts_job_idx ON app_scan_batch_attempts(scan_job_id);
CREATE INDEX IF NOT EXISTS app_scan_batch_attempts_report_idx ON app_scan_batch_attempts(scan_id);
CREATE INDEX IF NOT EXISTS app_scan_batch_recovery_idx ON app_scan_batch_attempts(status, next_dispatch_at);

-- One row per UTC calendar date. An invalid SQLite date yields NULL.
CREATE TABLE IF NOT EXISTS app_scan_batch_usage (
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  usage_date TEXT NOT NULL CHECK (date(usage_date, '+0 days') IS usage_date),
  batches_used INTEGER NOT NULL DEFAULT 0 CHECK (batches_used BETWEEN 0 AND 3 + bonus_batches),
  bonus_batches INTEGER NOT NULL DEFAULT 0 CHECK (bonus_batches >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, usage_date)
) STRICT;

-- Expiry prompts reconciliation. Only the matching lease holder can release a slot.
CREATE TABLE IF NOT EXISTS app_scan_batch_slots (
  slot_id INTEGER PRIMARY KEY CHECK (slot_id > 0),
  attempt_id TEXT UNIQUE REFERENCES app_scan_batch_attempts(id) ON DELETE RESTRICT,
  reserved_at TEXT,
  lease_expires_at TEXT,
  lease_token TEXT UNIQUE,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (
    (attempt_id IS NULL AND reserved_at IS NULL AND lease_expires_at IS NULL AND lease_token IS NULL)
    OR (attempt_id IS NOT NULL AND reserved_at IS NOT NULL AND lease_expires_at IS NOT NULL
        AND lease_expires_at > reserved_at AND lease_token IS NOT NULL AND length(lease_token) > 0)
  )
) STRICT;
INSERT INTO app_scan_batch_slots(slot_id) VALUES (1), (2) ON CONFLICT(slot_id) DO NOTHING;


CREATE INDEX IF NOT EXISTS app_release_extension_lookup
  ON app_scan_publication_release_reports(release_id, lower(extension_id), version);


-- Apply only to a new writable scan metadata generation after ordinary schema
-- migrations. Do not add this to the live migration directory: building an
-- index on either full historical D1 database can require unavailable space.
CREATE INDEX IF NOT EXISTS app_scan_jobs_public_identity_ci_idx
  ON app_scan_jobs(scan_purpose, expected_scanner_build, lower(extension_id), version, status);
CREATE INDEX IF NOT EXISTS app_scan_reports_fresh_release_idx
  ON app_scan_reports(lower(extension_id), version, created_at DESC);
CREATE INDEX IF NOT EXISTS app_scan_reports_fresh_page_idx
  ON app_scan_reports(created_at DESC, scan_id DESC);

