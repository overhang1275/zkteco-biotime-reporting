import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "better-sqlite3";
import { createUser } from "../../src/server/auth/users";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { readAttendanceSnapshot, storeAttendanceSnapshot } from "../../src/server/reporting/snapshots";

let database: Database | undefined;

afterEach(() => {
  database?.close();
  database = undefined;
});

describe("attendance snapshots", () => {
  it("serves the captured period and rows only to its owner until expiry", async () => {
    database = openDatabase(":memory:");
    runMigrations(database, "drizzle");
    const owner = await createUser(database, {
      login: "snapshot-owner", displayName: "Operador sintético", password: "synthetic-password-for-tests", role: "operator",
    }, 1_000);
    const outsider = await createUser(database, {
      login: "snapshot-outsider", displayName: "Consulta sintética", password: "another-synthetic-password", role: "viewer",
    }, 1_000);
    const snapshot = storeAttendanceSnapshot(database, {
      ownerId: owner.id,
      sourceId: "source-a",
      period: { from: "2024-01-01", to: "2024-01-31", timezone: "America/Mexico_City" },
      employees: [{
        id: "1", code: "0007", firstName: "Empleado", lastName: "Sintético", departmentId: "9",
        departmentName: "Pruebas", positionName: null,
        punches: [{ at: "2024-01-15T15:00:00.000Z", date: "2024-01-15", time: "09:00:00", terminalAlias: null }],
      }],
      eventCount: 1,
    }, 2_000);

    expect(readAttendanceSnapshot(database, snapshot.id, owner.id, "source-a", {}, 3_000).items[0]?.code).toBe("0007");
    expect(() => readAttendanceSnapshot(database!, snapshot.id, outsider.id, "source-a", {}, 3_000)).toThrow();
    expect(() => readAttendanceSnapshot(database!, snapshot.id, owner.id, "source-b", {}, 3_000)).toThrow();
    expect(() => readAttendanceSnapshot(database!, snapshot.id, owner.id, "source-a", {}, snapshot.expiresAt)).toThrow();
  });

  it("rejects a new capture when the active per-user storage quota is full", async () => {
    database = openDatabase(":memory:");
    runMigrations(database, "drizzle");
    const owner = await createUser(database, {
      login: "snapshot-quota", displayName: "Operador sintético", password: "synthetic-password-for-tests", role: "operator",
    }, 1_000);
    const payload = JSON.stringify("x".repeat(7 * 1024 * 1024));
    const seed = database.prepare(`
      INSERT INTO attendance_snapshots
        (id, owner_user_id, source_id, from_date, to_date, timezone, employee_count, event_count, payload_json, created_at, expires_at)
      VALUES (?, ?, 'source-a', '2024-01-01', '2024-01-01', 'UTC', 0, 0, ?, 1000, 900000)
    `);
    for (const id of ["large-1", "large-2", "large-3", "large-4"]) seed.run(id, owner.id, payload);

    expect(() => storeAttendanceSnapshot(database!, {
      ownerId: owner.id,
      sourceId: "source-a",
      period: { from: "2024-01-01", to: "2024-01-01", timezone: "UTC" },
      employees: [],
      eventCount: 0,
    }, 2_000)).toThrow(/espacio temporal/i);
  });
});
