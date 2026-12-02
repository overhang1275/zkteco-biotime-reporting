ALTER TABLE report_assets ADD COLUMN archived_at INTEGER;
CREATE INDEX report_assets_active_kind ON report_assets(kind, archived_at, created_at DESC, id DESC);
CREATE INDEX report_assets_active_employee ON report_assets(employee_code, created_at DESC, id DESC)
  WHERE kind = 'photo' AND archived_at IS NULL;
