import { randomUUID } from "node:crypto";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { z } from "zod";
import { ApiError } from "../api/http";
import type { AttendanceEmployee } from "../biotime/queries";
import type { AttendancePeriod } from "../biotime/dates";

const SNAPSHOT_TTL_MS = 15 * 60_000;
const SNAPSHOT_HARD_TTL_MS = 24 * 60 * 60_000;
const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;
const MAX_OWNER_STORAGE_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_STORAGE_BYTES = 100 * 1024 * 1024;
const employeeSchema = z.object({
  id: z.string(),
  code: z.string(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  departmentId: z.string().nullable(),
  departmentName: z.string().nullable(),
  positionName: z.string().nullable(),
  punches: z.array(z.object({
    at: z.string().datetime(),
    date: z.string(),
    time: z.string(),
    terminalAlias: z.string().nullable(),
  }).strict()),
}).strict();
const payloadSchema = z.object({ version: z.literal(1), employees: z.array(employeeSchema).max(500) }).strict();

export type StoredAttendanceSnapshot = {
  id: string;
  ownerId: string;
  sourceId: string;
  period: AttendancePeriod;
  employees: AttendanceEmployee[];
  eventCount: number;
  createdAt: number;
  expiresAt: number;
  hardExpiresAt: number;
};
export type SnapshotPage = {
  snapshotId: string;
  period: AttendancePeriod;
  employeeCount: number;
  eventCount: number;
  expiresAt: number;
  items: AttendanceEmployee[];
  nextCursor: string | null;
};

export type SnapshotSelection = {
  period: AttendancePeriod;
  employees: AttendanceEmployee[];
  expiresAt: number;
  hardExpiresAt: number;
};

export function storeAttendanceSnapshot(
  database: SqliteDatabase,
  input: Omit<StoredAttendanceSnapshot, "id" | "createdAt" | "expiresAt" | "hardExpiresAt">,
  now = Date.now(),
): Pick<StoredAttendanceSnapshot, "id" | "createdAt" | "expiresAt" | "hardExpiresAt"> {
  const employees = payloadSchema.shape.employees.parse(input.employees);
  const eventCount = employees.reduce((count, employee) => count + employee.punches.length, 0);
  if (employees.length > 500 || eventCount > 50_000 || eventCount !== input.eventCount) {
    throw new ApiError(422, "snapshot_limit", "El resultado supera los límites de captura.");
  }
  const payload = JSON.stringify({ version: 1, employees });
  if (Buffer.byteLength(payload, "utf8") > MAX_PAYLOAD_BYTES) {
    throw new ApiError(422, "snapshot_limit", "El resultado es demasiado grande; reduce el periodo o la selección.");
  }
  const payloadBytes = Buffer.byteLength(payload, "utf8");
  database.prepare("DELETE FROM attendance_snapshots WHERE expires_at <= ?").run(now);
  const id = randomUUID();
  const expiresAt = now + SNAPSHOT_TTL_MS;
  database.transaction(() => {
    const usage = database.prepare(`
      SELECT COALESCE(SUM(length(CAST(payload_json AS BLOB))), 0) AS total_bytes,
        COALESCE(SUM(CASE WHEN owner_user_id = ? THEN length(CAST(payload_json AS BLOB)) ELSE 0 END), 0) AS owner_bytes
      FROM attendance_snapshots
    `).get(input.ownerId) as { total_bytes: number; owner_bytes: number };
    if (usage.owner_bytes + payloadBytes > MAX_OWNER_STORAGE_BYTES || usage.total_bytes + payloadBytes > MAX_TOTAL_STORAGE_BYTES) {
      throw new ApiError(429, "snapshot_quota", "Se alcanzó el espacio temporal para consultas; espera a que venzan capturas anteriores.");
    }
    database.prepare(`
      INSERT INTO attendance_snapshots
        (id, owner_user_id, source_id, from_date, to_date, timezone, employee_count, event_count, payload_json, created_at, expires_at, hard_expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, input.ownerId, input.sourceId, input.period.from, input.period.to, input.period.timezone,
      employees.length, eventCount, payload, now, expiresAt, now + SNAPSHOT_HARD_TTL_MS,
    );
  })();
  return { id, createdAt: now, expiresAt, hardExpiresAt: now + SNAPSHOT_HARD_TTL_MS };
}

export function readAttendanceSnapshot(
  database: SqliteDatabase,
  id: string,
  ownerId: string,
  sourceId: string,
  options: { cursor?: string; limit?: number } = {},
  now = Date.now(),
): SnapshotPage {
  const row = database.prepare(`
    SELECT owner_user_id, source_id, from_date, to_date, timezone, employee_count, event_count,
      payload_json, expires_at
    FROM attendance_snapshots WHERE id = ?
  `).get(id) as {
    owner_user_id: string; source_id: string; from_date: string; to_date: string; timezone: string;
    employee_count: number; event_count: number; payload_json: string; expires_at: number;
  } | undefined;
  if (!row || row.owner_user_id !== ownerId) throw new ApiError(404, "snapshot_not_found", "La consulta no está disponible.");
  if (row.expires_at <= now) throw new ApiError(410, "snapshot_expired", "La consulta venció; vuelve a consultar BioTime.");
  if (row.source_id !== sourceId) throw new ApiError(409, "source_changed", "La conexión a BioTime cambió; realiza una nueva consulta.");

  const limit = options.limit ?? 25;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new ApiError(400, "invalid_page_size", "El tamaño de página debe estar entre 1 y 100.");
  const offset = readOffset(options.cursor);
  const payload = payloadSchema.parse(JSON.parse(row.payload_json));
  const items = payload.employees.slice(offset, offset + limit);
  const nextOffset = offset + items.length;
  return {
    snapshotId: id,
    period: { from: row.from_date, to: row.to_date, timezone: row.timezone },
    employeeCount: row.employee_count,
    eventCount: row.event_count,
    expiresAt: row.expires_at,
    items,
    nextCursor: nextOffset < row.employee_count ? Buffer.from(String(nextOffset)).toString("base64url") : null,
  };
}

export function readAttendanceSnapshotSelection(
  database: SqliteDatabase,
  id: string,
  ownerId: string,
  sourceId: string,
  employeeIds: string[],
  now = Date.now(),
): SnapshotSelection {
  const row = database.prepare(`
    SELECT owner_user_id, source_id, from_date, to_date, timezone, payload_json, expires_at, hard_expires_at
    FROM attendance_snapshots WHERE id = ?
  `).get(id) as {
    owner_user_id: string; source_id: string; from_date: string; to_date: string; timezone: string;
    payload_json: string; expires_at: number; hard_expires_at: number;
  } | undefined;
  if (!row || row.owner_user_id !== ownerId) throw new ApiError(404, "snapshot_not_found", "La consulta no está disponible.");
  if (row.expires_at <= now || row.hard_expires_at <= now) throw new ApiError(410, "snapshot_expired", "La consulta venció; vuelve a consultar BioTime.");
  if (row.source_id !== sourceId) throw new ApiError(409, "source_changed", "La conexión a BioTime cambió; realiza una nueva consulta.");

  const payload = payloadSchema.parse(JSON.parse(row.payload_json));
  const employees = new Map(payload.employees.map((employee) => [employee.id, employee]));
  const selected = employeeIds.map((employeeId) => employees.get(employeeId));
  if (selected.some((employee) => !employee)) throw new ApiError(422, "invalid_selection", "La selección incluye empleados fuera de la consulta.");
  return {
    period: { from: row.from_date, to: row.to_date, timezone: row.timezone },
    employees: selected as AttendanceEmployee[],
    expiresAt: row.expires_at,
    hardExpiresAt: row.hard_expires_at,
  };
}

function readOffset(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  if (!/^(?:0|[1-9]\d*)$/.test(Buffer.from(cursor, "base64url").toString("utf8"))) {
    throw new ApiError(400, "invalid_cursor", "El cursor no es válido.");
  }
  const offset = Number(Buffer.from(cursor, "base64url").toString("utf8"));
  if (!Number.isSafeInteger(offset) || offset > 500) throw new ApiError(400, "invalid_cursor", "El cursor no es válido.");
  return offset;
}
