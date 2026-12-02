CREATE TABLE export_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  config_json TEXT NOT NULL CHECK (json_valid(config_json) AND length(CAST(config_json AS BLOB)) <= 65536),
  updated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;
