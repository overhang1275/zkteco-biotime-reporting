CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
  public_prefix TEXT NOT NULL UNIQUE,
  secret_digest TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL CHECK (json_valid(scopes_json)),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER
) STRICT;

CREATE INDEX api_tokens_active ON api_tokens(public_prefix, expires_at) WHERE revoked_at IS NULL;

CREATE TABLE attendance_snapshots (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  from_date TEXT NOT NULL CHECK (length(from_date) = 10),
  to_date TEXT NOT NULL CHECK (length(to_date) = 10),
  timezone TEXT NOT NULL,
  employee_count INTEGER NOT NULL CHECK (employee_count BETWEEN 0 AND 500),
  event_count INTEGER NOT NULL CHECK (event_count BETWEEN 0 AND 50000),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json) AND length(CAST(payload_json AS BLOB)) <= 8388608),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at)
) STRICT;

CREATE INDEX attendance_snapshots_expiry ON attendance_snapshots(expires_at);
CREATE INDEX attendance_snapshots_user_recent ON attendance_snapshots(owner_user_id, created_at DESC);
