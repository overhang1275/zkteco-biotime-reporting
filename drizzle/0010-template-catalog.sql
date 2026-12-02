UPDATE report_templates
SET is_default = 0
WHERE is_default = 1
  AND id <> COALESCE((
    SELECT id FROM report_templates
    WHERE is_default = 1
    ORDER BY CASE WHEN id = 'default' THEN 0 ELSE 1 END, id
    LIMIT 1
  ), '');

CREATE UNIQUE INDEX report_templates_single_default
ON report_templates(is_default)
WHERE is_default = 1;

ALTER TABLE report_jobs ADD COLUMN template_id TEXT;
