import type { Database as SqliteDatabase } from "better-sqlite3";
import { ApiError } from "../api/http";
import { getAppDatabase } from "../database/app-database";
import { withReadOnlyBioTime } from "./pool";
import { employeeSearchSchema } from "./schema";
import type { AttendancePeriod } from "./dates";

const MAX_EMPLOYEES = 500;
const MAX_EVENTS = 50_000;
const MAX_JOINED_ROWS = MAX_EMPLOYEES + MAX_EVENTS + 2;

export type BioTimeDepartment = { id: string; name: string; visible: boolean; sortOrder: number };
export type BioTimeEmployee = {
  id: string;
  code: string;
  firstName: string | null;
  lastName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  positionName: string | null;
};
export type BioTimePunch = { at: string; date: string; time: string; terminalAlias: string | null };
export type AttendanceEmployee = BioTimeEmployee & { punches: BioTimePunch[] };
export type AttendanceSelection =
  | { kind: "department"; departmentId: string }
  | { kind: "department-name"; departmentName: string }
  | { kind: "employee-ids"; employeeIds: string[] }
  | { kind: "employee-code"; employeeCode: string };
export type AttendanceRead = { sourceId: string; period: AttendancePeriod; employees: AttendanceEmployee[]; eventCount: number };
export type AttendanceReadOptions = { includeEmployeesWithoutPunches?: boolean };

type AttendanceRow = {
  employee_id: string;
  code: string;
  first_name: string | null;
  last_name: string | null;
  department_id: string | null;
  department_name: string | null;
  position_name: string | null;
  punch_at: Date | string | null;
  punch_date: string | null;
  punch_time: string | null;
  terminal_alias: string | null;
};

export async function listDepartments(database?: SqliteDatabase): Promise<BioTimeDepartment[]> {
  return withReadOnlyBioTime(async (client, profile) => {
    const schema = profile.schema;
    const { rows } = await client.query<{ id: string; name: string }>(`
      SELECT id::text AS id, dept_name AS name
      FROM ${schema}.personnel_department
      ORDER BY dept_name, id
    `);
    const preferences = database?.prepare(`
      SELECT source_department_id AS id, visible, sort_order
      FROM department_preferences
    `).all() as Array<{ id: string; visible: number; sort_order: number }> | undefined;
    const byId = new Map(preferences?.map((row) => [row.id, row]));
    return rows.map((department, index) => {
      const preference = byId.get(department.id);
      return {
        ...department,
        visible: preference ? preference.visible === 1 : true,
        sortOrder: preference?.sort_order ?? index,
      };
    }).sort((left, right) => left.sortOrder - right.sortOrder || left.name.localeCompare(right.name));
  }, database);
}

export async function searchEmployees(input: unknown, database?: SqliteDatabase): Promise<{
  items: BioTimeEmployee[];
  nextOffset: number | null;
}> {
  const filter = employeeSearchSchema.parse(input);
  const hiddenDepartmentIds = getHiddenDepartmentIds(database);
  return withReadOnlyBioTime(async (client, profile) => {
    const schema = profile.schema;
    const values: unknown[] = [];
    const where: string[] = [];
    if (filter.departmentId) {
      values.push(filter.departmentId);
      where.push(`e.department_id::text = $${values.length}`);
    }
    if (filter.q) {
      const escaped = filter.q.replace(/[\\%_]/g, "\\$&");
      values.push(`%${escaped}%`);
      const parameter = `$${values.length}`;
      where.push(`(e.emp_code::text ILIKE ${parameter} ESCAPE '\\' OR COALESCE(e.first_name, '') ILIKE ${parameter} ESCAPE '\\' OR COALESCE(e.last_name, '') ILIKE ${parameter} ESCAPE '\\')`);
    }
    addVisibleDepartmentFilter(where, values, hiddenDepartmentIds);
    values.push(filter.limit + 1, filter.offset);
    const limitParam = `$${values.length - 1}`;
    const offsetParam = `$${values.length}`;
    const { rows } = await client.query<{
      id: string; code: string; first_name: string | null; last_name: string | null;
      department_id: string | null; department_name: string | null; position_name: string | null;
    }>(`
      SELECT e.id::text AS id, e.emp_code::text AS code, e.first_name, e.last_name,
        e.department_id::text AS department_id, d.dept_name AS department_name, p.position_name
      FROM ${schema}.personnel_employee e
      LEFT JOIN ${schema}.personnel_department d ON d.id = e.department_id
      LEFT JOIN ${schema}.personnel_position p ON p.id = e.position_id
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY e.emp_code::text, e.id
      LIMIT ${limitParam} OFFSET ${offsetParam}
    `, values);
    const hasMore = rows.length > filter.limit;
    return {
      items: rows.slice(0, filter.limit).map((row) => ({
        id: row.id,
        code: row.code,
        firstName: row.first_name,
        lastName: row.last_name,
        departmentId: row.department_id,
        departmentName: row.department_name,
        positionName: row.position_name,
      })),
      nextOffset: hasMore ? filter.offset + filter.limit : null,
    };
  }, database);
}

export async function getEmployeeById(id: string, database?: SqliteDatabase): Promise<BioTimeEmployee | null> {
  const hiddenDepartmentIds = getHiddenDepartmentIds(database);
  const values: unknown[] = [id];
  const visibleDepartmentFilter = hiddenDepartmentIds.length
    ? `AND (e.department_id IS NULL OR NOT (e.department_id::text = ANY($2::text[])))`
    : "";
  if (hiddenDepartmentIds.length) values.push(hiddenDepartmentIds);
  return withReadOnlyBioTime(async (client, profile) => {
    const { rows } = await client.query<{
      id: string; code: string; first_name: string | null; last_name: string | null;
      department_id: string | null; department_name: string | null; position_name: string | null;
    }>(`
      SELECT e.id::text AS id, e.emp_code::text AS code, e.first_name, e.last_name,
        e.department_id::text AS department_id, d.dept_name AS department_name, p.position_name
      FROM ${profile.schema}.personnel_employee e
      LEFT JOIN ${profile.schema}.personnel_department d ON d.id = e.department_id
      LEFT JOIN ${profile.schema}.personnel_position p ON p.id = e.position_id
      WHERE e.id::text = $1 ${visibleDepartmentFilter}
      LIMIT 1
    `, values);
    return rows[0] ? toEmployee(rows[0]) : null;
  }, database);
}

export async function readAttendance(
  selection: AttendanceSelection,
  period: AttendancePeriod,
  database?: SqliteDatabase,
  options: AttendanceReadOptions = {},
): Promise<AttendanceRead> {
  const hiddenDepartmentIds = getHiddenDepartmentIds(database);
  return withReadOnlyBioTime(async (client, profile) => {
    const schema = profile.schema;
    const values: unknown[] = [period.from, period.to, period.timezone];
    const where: string[] = [];
    switch (selection.kind) {
      case "department":
        values.push(selection.departmentId);
        where.push(`e.department_id::text = $${values.length}`);
        break;
      case "department-name":
        values.push(selection.departmentName);
        where.push(`d.dept_name = $${values.length}`);
        break;
      case "employee-ids":
        if (!selection.employeeIds.length || selection.employeeIds.length > MAX_EMPLOYEES || new Set(selection.employeeIds).size !== selection.employeeIds.length) {
          throw new ApiError(422, "invalid_selection", "La selección de empleados no es válida.");
        }
        values.push(selection.employeeIds);
        where.push(`e.id::text = ANY($${values.length}::text[])`);
        break;
      case "employee-code":
        values.push(selection.employeeCode);
        where.push(`e.emp_code::text = $${values.length}`);
        break;
    }
    addVisibleDepartmentFilter(where, values, hiddenDepartmentIds);
    values.push(MAX_JOINED_ROWS);
    const employeePunchJoin = options.includeEmployeesWithoutPunches ? "LEFT JOIN" : "INNER JOIN";
    const { rows } = await client.query<AttendanceRow>(`
      SELECT e.id::text AS employee_id, e.emp_code::text AS code, e.first_name, e.last_name,
        e.department_id::text AS department_id, d.dept_name AS department_name, p.position_name,
        t.punch_time AS punch_at,
        to_char(t.punch_time AT TIME ZONE $3, 'YYYY-MM-DD') AS punch_date,
        to_char(t.punch_time AT TIME ZONE $3, 'HH24:MI:SS') AS punch_time,
        t.terminal_alias
      FROM ${schema}.personnel_employee e
      LEFT JOIN ${schema}.personnel_department d ON d.id = e.department_id
      LEFT JOIN ${schema}.personnel_position p ON p.id = e.position_id
      ${employeePunchJoin} ${schema}.iclock_transaction t ON t.emp_id = e.id
        AND t.punch_time >= ($1::date::timestamp AT TIME ZONE $3)
        AND t.punch_time < (($2::date + 1)::timestamp AT TIME ZONE $3)
      WHERE ${where.join(" AND ")}
      ORDER BY e.emp_code::text, e.id, t.punch_time, t.terminal_alias NULLS FIRST
      LIMIT $${values.length}
    `, values);
    if (rows.length >= MAX_JOINED_ROWS) throw new ApiError(422, "result_limit", "El resultado supera el límite; reduce el periodo o la selección.");

    const employees = new Map<string, AttendanceEmployee>();
    let eventCount = 0;
    for (const row of rows) {
      let employee = employees.get(row.employee_id);
      if (!employee) {
        if (employees.size >= MAX_EMPLOYEES) throw new ApiError(422, "employee_limit", "La consulta supera el límite de 500 empleados.");
        employee = { ...toEmployee({ ...row, id: row.employee_id }), punches: [] };
        employees.set(row.employee_id, employee);
      }
      if (row.punch_at !== null) {
        eventCount += 1;
        if (eventCount > MAX_EVENTS) throw new ApiError(422, "event_limit", "El resultado supera el límite de checadas; reduce el periodo o la selección.");
        const at = row.punch_at instanceof Date ? row.punch_at : new Date(row.punch_at);
        if (Number.isNaN(at.valueOf()) || !row.punch_date || !row.punch_time) throw new Error("BioTime devolvió una fecha incompatible.");
        employee.punches.push({ at: at.toISOString(), date: row.punch_date, time: row.punch_time, terminalAlias: row.terminal_alias });
      }
    }
    return { sourceId: profile.sourceId, period, employees: [...employees.values()], eventCount };
  }, database);
}

function getHiddenDepartmentIds(database?: SqliteDatabase): string[] {
  const localDatabase = database ?? getAppDatabase();
  return (localDatabase.prepare(`SELECT source_department_id FROM department_preferences WHERE visible = 0`).all() as Array<{ source_department_id: string }>)
    .map(({ source_department_id }) => source_department_id);
}

function addVisibleDepartmentFilter(where: string[], values: unknown[], hiddenDepartmentIds: string[]): void {
  if (!hiddenDepartmentIds.length) return;
  values.push(hiddenDepartmentIds);
  const parameter = `$${values.length}`;
  where.push(`(e.department_id IS NULL OR NOT (e.department_id::text = ANY(${parameter}::text[])))`);
}

function toEmployee(row: {
  id: string; code: string; first_name: string | null; last_name: string | null;
  department_id: string | null; department_name: string | null; position_name: string | null;
}): BioTimeEmployee {
  return {
    id: row.id,
    code: row.code,
    firstName: row.first_name,
    lastName: row.last_name,
    departmentId: row.department_id,
    departmentName: row.department_name,
    positionName: row.position_name,
  };
}
