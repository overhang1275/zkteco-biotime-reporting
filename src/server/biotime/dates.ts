export type AttendancePeriod = { from: string; to: string; timezone: string };

export function parseCivilDate(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("La fecha debe usar el formato YYYY-MM-DD.");
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (value.startsWith("0000") || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error("La fecha indicada no existe.");
  }
  return value;
}

export function sundayWeekNumber(value: string): string {
  const civilDate = parseCivilDate(value);
  const date = new Date(`${civilDate}T00:00:00.000Z`);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const dayOfYear = (date.getTime() - yearStart.getTime()) / 86_400_000;
  return String(Math.ceil((dayOfYear + yearStart.getUTCDay() + 1) / 7));
}

export function parseAttendancePeriod(input: unknown): AttendancePeriod {
  if (!input || typeof input !== "object") throw new Error("Indica un periodo de consulta válido.");
  const candidate = input as Record<string, unknown>;
  const from = parseCivilDate(candidate.from);
  const to = parseCivilDate(candidate.to);
  const timezone = candidate.timezone;
  if (typeof timezone !== "string" || timezone.length > 64) throw new Error("Indica una zona horaria IANA válida.");
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
  } catch {
    throw new Error("Indica una zona horaria IANA válida.");
  }
  const days = (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86_400_000;
  if (days < 0) throw new Error("La fecha final debe ser igual o posterior a la inicial.");
  if (days > 30) throw new Error("El periodo no puede superar 31 días.");
  return { from, to, timezone };
}
