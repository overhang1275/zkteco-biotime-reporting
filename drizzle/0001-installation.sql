CREATE TABLE installation (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  initialized_at INTEGER,
  company_name TEXT,
  locale TEXT NOT NULL DEFAULT 'es-MX',
  report_timezone TEXT NOT NULL DEFAULT 'America/Mexico_City',
  date_format TEXT NOT NULL DEFAULT 'dd/MM/yyyy',
  week_start INTEGER NOT NULL DEFAULT 0 CHECK (week_start BETWEEN 0 AND 6),
  fortnight_convention TEXT NOT NULL DEFAULT 'calendar_1_15_16_end'
) STRICT;

INSERT INTO installation (id) VALUES (1);
