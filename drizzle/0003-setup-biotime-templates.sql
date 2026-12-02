ALTER TABLE setup_drafts ADD COLUMN private_input_json TEXT;

CREATE TABLE biotime_connection (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  host TEXT NOT NULL,
  port INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
  database_name TEXT NOT NULL,
  schema_name TEXT NOT NULL,
  username TEXT NOT NULL,
  password_encrypted_json TEXT NOT NULL CHECK (json_valid(password_encrypted_json)),
  ssl_mode TEXT NOT NULL CHECK (ssl_mode IN ('disable', 'verify')),
  checked_at INTEGER NOT NULL
) STRICT;

CREATE TABLE department_preferences (
  source_department_id TEXT PRIMARY KEY,
  department_name TEXT NOT NULL,
  visible INTEGER NOT NULL CHECK (visible IN (0, 1)),
  sort_order INTEGER NOT NULL CHECK (sort_order >= 0)
) STRICT;

CREATE TABLE report_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  config_json TEXT NOT NULL CHECK (json_valid(config_json)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1))
) STRICT;

CREATE TABLE report_template_departments (
  template_id TEXT NOT NULL REFERENCES report_templates(id) ON DELETE CASCADE,
  source_department_id TEXT NOT NULL REFERENCES department_preferences(source_department_id) ON DELETE CASCADE,
  PRIMARY KEY (template_id, source_department_id)
) STRICT;
