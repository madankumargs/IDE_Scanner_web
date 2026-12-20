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
