import writeExcelFile from "write-excel-file/node";
import type { AttendanceEmployee } from "../biotime/queries";
import type { AttendancePeriod } from "../biotime/dates";
import { defaultExportSettings, type ExportSettings } from "../settings/export";
import type { ReportFormat } from "./jobs";

const punchHeaders = ["Código", "Nombre", "Apellidos", "Puesto", "Departamento", "Fecha", "Hora", "Dispositivo"];
const MAX_EMPLOYEES = 100;
const MAX_PUNCHES = 50_000;
const MAX_XLSX_COLUMNS = 16_384;

export type ExportRows = { headers: string[]; rows: string[][] };

export function buildExportRows(employees: AttendanceEmployee[], settings: ExportSettings): ExportRows {
  validateEmployees(employees);
  return settings.layout === "daily" ? dailyRows(employees, settings) : punchRows(employees, settings);
}

export function renderCsv(employees: AttendanceEmployee[], settings: ExportSettings = defaultExportSettings): Buffer {
  const { headers, rows } = buildExportRows(employees, settings);
  const csv = [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
  return Buffer.from(`${settings.csvBom ? "\uFEFF" : ""}${csv}\r\n`, "utf8");
}

export function renderJson(employees: AttendanceEmployee[], period: AttendancePeriod): Buffer {
  validateEmployees(employees);
  const value = {
    schemaVersion: 1,
    period: { from: period.from, to: period.to, timezone: period.timezone },
    employees: employees.map(({ code, firstName, lastName, positionName, departmentName, punches }) => ({
      code, firstName, lastName, positionName, departmentName,
      punches: punches.map(({ date, time, terminalAlias }) => ({ date, time, terminalAlias })),
    })),
  };
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export async function renderXlsx(
  employees: AttendanceEmployee[],
  period: AttendancePeriod,
  settings: ExportSettings = defaultExportSettings,
): Promise<Buffer> {
  const { headers, rows } = buildExportRows(employees, settings);
  if (headers.length > MAX_XLSX_COLUMNS) throw new Error("El diseño diario supera el límite de columnas de Excel; usa CSV o reduce las checadas del día.");
  const workbookRows = [
    ["Periodo", period.from, period.to, "Zona horaria", period.timezone],
    [],
    headers,
    ...rows,
  ];
  return writeExcelFile(workbookRows.map((row) => row.map((value) => value === "" ? null : value)), {
    sheet: "Asistencia",
    columns: headers.map((header) => ({ width: header === "Departamento" || header.startsWith("Dispositivo") ? 24 : 18 })),
  }).toBuffer();
}

export function exportMimeType(format: ReportFormat): string {
  return {
    pdf: "application/pdf",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    csv: "text/csv; charset=utf-8",
    json: "application/json; charset=utf-8",
  }[format];
}

function punchRows(employees: AttendanceEmployee[], settings: ExportSettings): ExportRows {
  const rows: string[][] = [];
  let hasEmployeeRows = false;
  for (const employee of employees) {
    if (hasEmployeeRows && settings.blankRowBetweenEmployees) rows.push(Array(punchHeaders.length).fill(""));
    rows.push(...(employee.punches.length
      ? employee.punches.map((punch) => [
        employee.code, employee.firstName ?? "", employee.lastName ?? "", employee.positionName ?? "", employee.departmentName ?? "",
        punch.date, punch.time, punch.terminalAlias ?? "",
      ])
      : [[employee.code, employee.firstName ?? "", employee.lastName ?? "", employee.positionName ?? "", employee.departmentName ?? "", "", "", ""]]));
    hasEmployeeRows = true;
  }
  return { headers: [...punchHeaders], rows };
}

function dailyRows(employees: AttendanceEmployee[], settings: ExportSettings): ExportRows {
  const byEmployee = employees.map((employee) => {
    const byDate = new Map<string, typeof employee.punches>();
    for (const punch of employee.punches) {
      const sameDay = byDate.get(punch.date);
      if (sameDay) sameDay.push(punch);
      else byDate.set(punch.date, [punch]);
    }
    return { employee, days: [...byDate.entries()] };
  }).filter(({ days }) => days.length > 0);
  const maximumPunches = Math.max(6, ...byEmployee.flatMap(({ days }) => days.map(([, punches]) => punches.length)));
  const headers = ["N° Empleado", "Nombre(s)", "Apellidos", "Area", "Tipo", "Dia Semana", "Fecha"];
  for (let number = 1; number <= maximumPunches; number++) headers.push(`H${number}`);
  for (let number = 1; number <= maximumPunches; number++) headers.push(`Dispositivo H${number}`);
  headers.push("Extras Entrada", "Retardo", "Extras Salida");
  const rows: string[][] = [];

  byEmployee.forEach(({ employee, days }, employeeIndex) => {
    if (employeeIndex > 0 && settings.blankRowBetweenEmployees) rows.push(Array(headers.length).fill(""));
    for (const [date, punches] of days) {
      const first = punches[0];
      const last = punches.at(-1);
      const punchValues = Array.from({ length: maximumPunches }, (_, index) => punches[index]?.time ?? "");
      const aliases = Array.from({ length: maximumPunches }, (_, index) => punches[index]?.terminalAlias ?? "");
      const early = settings.rules.earlyBonus;
      const late = settings.rules.lateness;
      const overtime = settings.rules.exitOvertime;
      const earlyMinutes = first ? minutesSinceMidnight(first.time) : null;
      const lateMinutes = earlyMinutes;
      const exitMinutes = last ? minutesSinceMidnight(last.time) : null;
      const earlyBonus = early.enabled && earlyMinutes !== null
        && earlyMinutes >= early.startMinute && earlyMinutes < early.endMinuteExclusive
        && !early.excludedDepartmentIds.includes(employee.departmentId ?? "") ? String(early.hours) : "";
      const lateMinutesOver = lateMinutes !== null ? Math.floor(lateMinutes) - late.referenceMinute : 0;
      const lateness = late.enabled && lateMinutes !== null
        && lateMinutes >= late.startMinuteInclusive && lateMinutes <= late.endMinuteInclusive
        ? `${Math.floor(lateMinutesOver / 60)}:${String(lateMinutesOver % 60).padStart(2, "0")}`
        : "";
      const overtimeMinutes = exitMinutes !== null ? exitMinutes - overtime.afterMinuteExclusive : 0;
      const overtimeHours = overtime.enabled && exitMinutes !== null && exitMinutes > overtime.afterMinuteExclusive
        ? String(Math.floor(overtimeMinutes / overtime.blockMinutes) * overtime.blockMinutes / 60)
        : "";
      const weekday = new Intl.DateTimeFormat("es-MX", { timeZone: "UTC", weekday: "long" }).format(new Date(`${date}T00:00:00.000Z`));
      rows.push([
        employee.code, employee.firstName ?? "", employee.lastName ?? "", employee.positionName ?? "", employee.departmentName ?? "",
        weekday, date, ...punchValues, ...aliases, earlyBonus, lateness, overtimeHours,
      ]);
    }
  });
  return { headers, rows };
}

function minutesSinceMidnight(time: string): number | null {
  const match = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(time);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3] ?? 0);
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  return hours * 60 + minutes + seconds / 60;
}

function csvCell(value: string): string {
  const safe = /^[\p{Z}\p{Cc}\p{Cf}]*[=+\-@]/u.test(value) ? `'${value}` : value;
  return /[",\r\n]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function validateEmployees(employees: AttendanceEmployee[]): void {
  if (employees.length < 1 || employees.length > MAX_EMPLOYEES) throw new Error("La exportación debe incluir de 1 a 100 empleados.");
  const punches = employees.reduce((total, employee) => total + employee.punches.length, 0);
  if (punches > MAX_PUNCHES) throw new Error(`La exportación supera el límite de ${MAX_PUNCHES} checadas.`);
}
