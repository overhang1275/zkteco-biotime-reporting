CREATE TRIGGER report_template_versions_no_update
BEFORE UPDATE ON report_template_versions
BEGIN
  SELECT RAISE(ABORT, 'las revisiones de plantilla son inmutables');
END;

CREATE TRIGGER report_template_versions_no_delete
BEFORE DELETE ON report_template_versions
BEGIN
  SELECT RAISE(ABORT, 'las revisiones de plantilla son inmutables');
END;
