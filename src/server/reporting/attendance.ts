import type { Database as SqliteDatabase } from "better-sqlite3";
import { z } from "zod";
import { AuthorizationError } from "../auth/session";
import type { ActivePrincipal } from "../auth/session";
import { getBioTimeSourceId } from "../biotime/pool";
import { parseAttendancePeriod } from "../biotime/dates";
import { readAttendance, type AttendanceRead, type AttendanceReadOptions, type AttendanceSelection } from "../biotime/queries";
import { findActiveSessionUser } from "../auth/session";
import { ApiError } from "../api/http";
import { readAttendanceSnapshot, storeAttendanceSnapshot, type SnapshotPage } from "./snapshots";

const snapshotQuerySchema = z.object({
  from: z.string(),
  to: z.string(),
  departmentId: z.string().min(1).max(128).optional(),
  employeeIds: z.array(z.string().min(1).max(128)).min(1).max(100).optional(),
}).strict().refine((value) => Boolean(value.departmentId) !== Boolean(value.employeeIds), {
  message: "Selecciona un departamento o una lista de empleados.",
}).refine((value) => !value.employeeIds || new Set(value.employeeIds).size === value.employeeIds.length, {
  path: ["employeeIds"],
  message: "No repitas empleados en la selección.",
});

export type AttendanceQueryInput = z.infer<typeof snapshotQuerySchema>;

export async function queryAttendance(
  input: AttendanceQueryInput,
  database: SqliteDatabase,
): Promise<AttendanceRead> {
  let selection: AttendanceSelection;
  if (input.employeeIds) selection = { kind: "employee-ids", employeeIds: input.employeeIds };
  else if (input.departmentId) selection = { kind: "department", departmentId: input.departmentId };
  else throw new ApiError(400, "invalid_selection", "Selecciona un departamento o empleados.");
  const result = await readAttendanceForPeriod(selection, input.from, input.to, database);
  if (input.employeeIds && result.employees.length !== input.employeeIds.length) {
    throw new ApiError(404, "employee_not_found", "Uno o más empleados no están disponibles.");
  }
  return result;
}

export async function readAttendanceForPeriod(
  selection: AttendanceSelection,
  from: unknown,
  to: unknown,
  database: SqliteDatabase,
  options: AttendanceReadOptions = {},
) {
  let period;
  try {
    period = parseAttendancePeriod({ from, to, timezone: getReportTimezone(database) });
  } catch (error) {
    throw new ApiError(400, "invalid_period", error instanceof Error ? error.message : "El periodo no es válido.");
  }
  const result = await readAttendance(selection, period, database, options);
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > 8 * 1024 * 1024) {
    throw new ApiError(422, "result_too_large", "El resultado supera el límite de respuesta; reduce el periodo o la selección.");
  }
  return result;
}

export async function createAttendanceSnapshot(
  database: SqliteDatabase,
  principal: ActivePrincipal,
  rawInput: unknown,
  now = Date.now(),
): Promise<SnapshotPage> {
  const input = snapshotQuerySchema.parse(rawInput);
  assertCurrentPrincipal(database, principal);
  const result = await queryAttendance(input, database);
  assertCurrentPrincipal(database, principal);
  if (getBioTimeSourceId(database) !== result.sourceId) {
    throw new ApiError(409, "source_changed", "La conexión a BioTime cambió durante la consulta.");
  }
  const saved = storeAttendanceSnapshot(database, {
    ownerId: principal.id,
    sourceId: result.sourceId,
    period: result.period,
    employees: result.employees,
    eventCount: result.eventCount,
  }, now);
  return readAttendanceSnapshot(database, saved.id, principal.id, result.sourceId, {}, now);
}

export function getAttendanceSnapshotPage(
  database: SqliteDatabase,
  principal: ActivePrincipal,
  id: string,
  options: { cursor?: string; limit?: number } = {},
  now = Date.now(),
): SnapshotPage {
  assertCurrentPrincipal(database, principal);
  return readAttendanceSnapshot(database, id, principal.id, getBioTimeSourceId(database), options, now);
}

function getReportTimezone(database: SqliteDatabase): string {
  const row = database.prepare(`SELECT report_timezone FROM installation WHERE id = 1 AND initialized_at IS NOT NULL`).get() as
    | { report_timezone: string }
    | undefined;
  if (!row) throw new ApiError(409, "installation_incomplete", "Completa la configuración inicial.");
  return row.report_timezone;
}

function assertCurrentPrincipal(database: SqliteDatabase, principal: ActivePrincipal): void {
  if (!findActiveSessionUser(database, principal.id, principal.sessionVersion)) throw new AuthorizationError(401);
}
