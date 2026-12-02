CREATE TABLE users (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  login_normalized TEXT NOT NULL UNIQUE CHECK (length(login_normalized) BETWEEN 3 AND 120),
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 160),
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  session_version INTEGER NOT NULL DEFAULT 0 CHECK (session_version >= 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TRIGGER keep_one_active_admin
BEFORE UPDATE OF role, active ON users
WHEN OLD.active = 1 AND OLD.role = 'admin'
  AND (NEW.active = 0 OR NEW.role <> 'admin')
  AND (SELECT count(*) FROM users WHERE active = 1 AND role = 'admin') <= 1
BEGIN
  SELECT RAISE(ABORT, 'last active administrator');
END;

CREATE TABLE setup_tickets (
  id TEXT PRIMARY KEY,
  token_digest TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  consumed_at INTEGER
) STRICT;

CREATE TABLE setup_drafts (
  ticket_id TEXT PRIMARY KEY REFERENCES setup_tickets(id) ON DELETE CASCADE,
  public_input_json TEXT NOT NULL DEFAULT '{}',
  admin_password_hash TEXT,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE rate_limit_buckets (
  scope TEXT NOT NULL,
  key_digest TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts >= 0),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (scope, key_digest, window_start)
) STRICT;

CREATE INDEX rate_limit_buckets_expiry ON rate_limit_buckets(expires_at);

CREATE TABLE audit_events (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failure')),
  request_id TEXT,
  occurred_at INTEGER NOT NULL
) STRICT;

CREATE INDEX audit_events_recent ON audit_events(occurred_at DESC, id DESC);
