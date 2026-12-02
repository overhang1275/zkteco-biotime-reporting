export type ReportPreset =
  | "current-week"
  | "previous-week"
  | "current-fortnight"
  | "previous-fortnight"
  | "current-month"
  | "previous-month";

export type CivilPeriod = { from: string; to: string };

export function getReportPeriod(preset: ReportPreset, today: string): CivilPeriod {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error("La fecha debe usar el formato YYYY-MM-DD.");
  const date = new Date(`${today}T00:00:00.000Z`);
  if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== today) throw new Error("La fecha indicada no existe.");

  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const startOfMonth = new Date(Date.UTC(year, month - 1, 1));
  const previousMonth = new Date(Date.UTC(year, month - 2, 1));
  const monthEnd = new Date(Date.UTC(year, month, 0));
  const previousMonthEnd = new Date(Date.UTC(year, month - 1, 0));
  const format = (value: Date) => value.toISOString().slice(0, 10);

  switch (preset) {
    case "current-week":
    case "previous-week": {
      const from = new Date(date);
      from.setUTCDate(day - date.getUTCDay() - (preset === "previous-week" ? 7 : 0));
      const to = new Date(from);
      to.setUTCDate(from.getUTCDate() + 6);
      return { from: format(from), to: format(to) };
    }
    case "current-fortnight":
      return day <= 15
        ? { from: format(startOfMonth), to: `${today.slice(0, 7)}-15` }
        : { from: `${today.slice(0, 7)}-16`, to: format(monthEnd) };
    case "previous-fortnight":
      return day <= 15
        ? { from: `${previousMonth.toISOString().slice(0, 7)}-16`, to: format(previousMonthEnd) }
        : { from: format(startOfMonth), to: `${today.slice(0, 7)}-15` };
    case "current-month":
      return { from: format(startOfMonth), to: format(monthEnd) };
    case "previous-month":
      return { from: format(previousMonth), to: format(previousMonthEnd) };
  }
}

export function localCivilDate(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
