ALTER TABLE attendance_snapshots ADD COLUMN hard_expires_at INTEGER NOT NULL DEFAULT 0;
UPDATE attendance_snapshots SET hard_expires_at = created_at + 86400000 WHERE hard_expires_at = 0;

CREATE TABLE report_jobs (
  id TEXT PRIMARY KEY,
  requested_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  requested_by_session_version INTEGER NOT NULL CHECK (requested_by_session_version >= 0),
  snapshot_id TEXT NOT NULL REFERENCES attendance_snapshots(id) ON DELETE RESTRICT,
  source_id TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('pdf', 'xlsx', 'csv', 'json')),
  selection_json TEXT NOT NULL CHECK (json_valid(selection_json) AND length(CAST(selection_json AS BLOB)) <= 16384),
  resources_json TEXT NOT NULL CHECK (json_valid(resources_json) AND length(CAST(resources_json AS BLOB)) <= 16384),
  template_version INTEGER,
  template_config_json TEXT CHECK (template_config_json IS NULL OR json_valid(template_config_json)),
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'completed', 'failed', 'cancel_requested', 'cancelled')),
  attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 5),
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 5),
  worker_id TEXT,
  lease_until INTEGER,
  next_attempt_at INTEGER NOT NULL,
  progress_done INTEGER NOT NULL DEFAULT 0 CHECK (progress_done >= 0),
  progress_total INTEGER NOT NULL CHECK (progress_total BETWEEN 1 AND 100),
  error_code TEXT CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 80),
  idempotency_key TEXT CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 128),
  request_digest TEXT,
  retry_of TEXT UNIQUE REFERENCES report_jobs(id) ON DELETE RESTRICT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  CHECK (json_array_length(selection_json) = progress_total),
  CHECK (progress_done <= progress_total),
  CHECK ((idempotency_key IS NULL AND request_digest IS NULL)
    OR (idempotency_key IS NOT NULL AND request_digest IS NOT NULL)),
  CHECK ((state IN ('running', 'cancel_requested') AND worker_id IS NOT NULL AND lease_until IS NOT NULL)
    OR (state NOT IN ('running', 'cancel_requested') AND worker_id IS NULL AND lease_until IS NULL)),
  CHECK ((state IN ('completed', 'failed', 'cancelled') AND finished_at IS NOT NULL)
    OR (state NOT IN ('completed', 'failed', 'cancelled') AND finished_at IS NULL)),
  CHECK (template_version IS NULL OR template_version >= 0),
  CHECK ((format = 'pdf' AND template_version IS NOT NULL AND template_config_json IS NOT NULL)
    OR (format <> 'pdf' AND template_version IS NULL AND template_config_json IS NULL)),
  UNIQUE (requested_by_user_id, idempotency_key)
) STRICT;

CREATE INDEX report_jobs_claim ON report_jobs(next_attempt_at, created_at, id) WHERE state = 'queued';
CREATE INDEX report_jobs_lease ON report_jobs(lease_until) WHERE state IN ('running', 'cancel_requested');
CREATE INDEX report_jobs_owner_recent ON report_jobs(requested_by_user_id, created_at DESC, id DESC);
CREATE INDEX report_jobs_snapshot ON report_jobs(snapshot_id, state);

CREATE TABLE report_job_assets (
  job_id TEXT NOT NULL REFERENCES report_jobs(id) ON DELETE CASCADE,
  slot TEXT NOT NULL CHECK (length(slot) BETWEEN 1 AND 180),
  asset_id TEXT NOT NULL REFERENCES report_assets(id) ON DELETE RESTRICT,
  PRIMARY KEY (job_id, slot)
) STRICT;

CREATE INDEX report_job_assets_asset ON report_job_assets(asset_id);

CREATE TABLE report_files (
  job_id TEXT PRIMARY KEY REFERENCES report_jobs(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL UNIQUE CHECK (length(storage_key) BETWEEN 1 AND 180),
  mime_type TEXT NOT NULL CHECK (mime_type IN (
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/csv; charset=utf-8',
    'application/json; charset=utf-8'
  )),
  byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 104857600),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at)
) STRICT;

CREATE INDEX report_files_expiry ON report_files(expires_at);
