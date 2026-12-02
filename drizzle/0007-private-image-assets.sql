CREATE TABLE report_assets (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('background', 'photo')),
  employee_code TEXT,
  storage_key TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL CHECK (length(original_name) BETWEEN 1 AND 120),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg')),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  width INTEGER NOT NULL CHECK (width BETWEEN 1 AND 10000),
  height INTEGER NOT NULL CHECK (height BETWEEN 1 AND 10000),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  CHECK ((kind = 'photo' AND employee_code IS NOT NULL AND length(employee_code) BETWEEN 1 AND 128)
    OR (kind = 'background' AND employee_code IS NULL))
) STRICT;

CREATE INDEX report_assets_kind_created ON report_assets(kind, created_at DESC, id DESC);
CREATE INDEX report_assets_employee_photo ON report_assets(employee_code, created_at DESC, id DESC)
  WHERE kind = 'photo';
