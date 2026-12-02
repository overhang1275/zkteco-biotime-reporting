import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { encryptSecret } from "../../src/server/security/encryption";
import { closeBioTimePool, inspectReadOnlyProfile } from "../../src/server/biotime/pool";
import { getEmployeeById, listDepartments, readAttendance, searchEmployees } from "../../src/server/biotime/queries";

const adminUrl = process.env.BIOTIME_TEST_ADMIN_URL;
const enabled = Boolean(adminUrl);
const describeWithPostgres = describe.skipIf(!enabled);
const cleanupRoles: string[] = [];
let admin: Pool | undefined;
let schemaName = "";
let appDatabase: ReturnType<typeof openDatabase> | undefined;
let readerConfig: { host: string; port: number; databaseName: string; schemaName: string; username: string; password: string; sslMode: "disable" };
let writerConfig: typeof readerConfig;

describeWithPostgres("BioTime adapter against isolated PostgreSQL", () => {
  beforeAll(async () => {
    const url = new URL(adminUrl!);
    if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname) || !/^\/biotime_test_[A-Za-z0-9_]+$/.test(url.pathname)) {
      throw new Error("BIOTIME_TEST_ADMIN_URL must target a local database named biotime_test_*.");
    }
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    schemaName = `biotime_fixture_${randomUUID().replaceAll("-", "")}`;
    const readerName = `reader_${randomUUID().replaceAll("-", "")}`;
    const writerName = `writer_${randomUUID().replaceAll("-", "")}`;
    cleanupRoles.push(readerName, writerName);
    const readerPassword = randomBytes(24).toString("base64url");
    const writerPassword = randomBytes(24).toString("base64url");
    const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;

    await admin.query(`CREATE SCHEMA ${quote(schemaName)}`);
    await admin.query(`SET search_path TO ${quote(schemaName)}`);
    await admin.query(readFileSync("tests/fixtures/biotime/schema.sql", "utf8"));
    await admin.query(`
      INSERT INTO personnel_department (id, dept_code, dept_name, is_default) VALUES (9, 'SYN', 'Departamento sintético', true);
      INSERT INTO personnel_department (id, dept_code, dept_name, is_default) VALUES (10, 'EMPTY', 'Sin empleados', false);
      INSERT INTO personnel_position (id, position_name) VALUES (2, 'Puesto sintético');
      INSERT INTO personnel_employee (id, emp_code, first_name, last_name, department_id, position_id)
        VALUES (1, 9007199254740993, 'Ana', 'Prueba', 9, 2), (2, 7, 'Sin', 'Marcajes', 9, NULL);
      INSERT INTO iclock_transaction (emp_id, punch_time, terminal_alias) VALUES
        (1, '2024-03-10 06:00:00+00', NULL),
        (1, '2024-03-11 05:59:00+00', 'Reloj 1'),
        (1, '2024-03-11 06:00:00+00', 'Reloj 2');
    `);
    await admin.query(`CREATE ROLE ${quote(readerName)} LOGIN PASSWORD '${readerPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
    await admin.query(`CREATE ROLE ${quote(writerName)} LOGIN PASSWORD '${writerPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
    await admin.query(`GRANT USAGE ON SCHEMA ${quote(schemaName)} TO ${quote(readerName)}, ${quote(writerName)}`);
    await admin.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${quote(schemaName)} TO ${quote(readerName)}, ${quote(writerName)}`);
    await admin.query(`GRANT UPDATE ON ${quote(schemaName)}.personnel_department TO ${quote(writerName)}`);

    readerConfig = {
      host: url.hostname,
      port: Number(url.port || 5432),
      databaseName: decodeURIComponent(url.pathname.slice(1)),
      schemaName,
      username: readerName,
      password: readerPassword,
      sslMode: "disable",
    };
    writerConfig = { ...readerConfig, username: writerName, password: writerPassword };
    vi.stubEnv("CREDENTIAL_ENCRYPTION_KEY", Buffer.alloc(32, 13).toString("base64url"));
    appDatabase = openDatabase(":memory:");
    runMigrations(appDatabase, "drizzle");
    appDatabase.prepare(`
      INSERT INTO biotime_connection
        (id, host, port, database_name, schema_name, username, password_encrypted_json, ssl_mode, checked_at)
      VALUES (1, ?, ?, ?, ?, ?, ?, 'disable', 1)
    `).run(
      readerConfig.host, readerConfig.port, readerConfig.databaseName, readerConfig.schemaName, readerConfig.username,
      JSON.stringify(encryptSecret(readerConfig.password)),
    );
  }, 20_000);

  afterAll(async () => {
    await closeBioTimePool().catch(() => undefined);
    appDatabase?.close();
    vi.unstubAllEnvs();
    if (admin && schemaName) {
      const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
      await admin.query(`DROP SCHEMA IF EXISTS ${quote(schemaName)} CASCADE`);
      for (const role of cleanupRoles) await admin.query(`DROP ROLE IF EXISTS ${quote(role)}`);
    }
    await admin?.end();
  });

  it("inspects effective read-only grants and verifies the timestamp and int8 profile", async () => {
    const profile = await inspectReadOnlyProfile(readerConfig);
    expect(profile.columns["iclock_transaction.punch_time"]).toBe("timestamptz");
    expect(profile.columns["personnel_employee.emp_code"]).toBe("int8");
    await expect(inspectReadOnlyProfile(writerConfig)).rejects.toThrow(/privilegios de escritura/i);
  });

  it("lists empty departments, preserves int8 employee codes, and returns only employees with period punches", async () => {
    const departments = await listDepartments(appDatabase);
    expect(departments).toEqual([
      { id: "9", name: "Departamento sintético", visible: true, sortOrder: 0 },
      { id: "10", name: "Sin empleados", visible: true, sortOrder: 1 },
    ]);
    const employees = await searchEmployees({ q: "9007199254740993", departmentId: "9" }, appDatabase);
    expect(employees.items[0]?.code).toBe("9007199254740993");

    const result = await readAttendance({ kind: "department", departmentId: "9" }, {
      from: "2024-03-10", to: "2024-03-10", timezone: "America/Mexico_City",
    }, appDatabase);
    expect(result.employees).toHaveLength(1);
    const withPunches = result.employees.find((employee) => employee.code === "9007199254740993");
    expect(withPunches?.punches.map((punch) => punch.time)).toEqual(["00:00:00", "23:59:00"]);
    expect(withPunches?.punches[0]?.terminalAlias).toBeNull();
    expect(result.employees.some((employee) => employee.code === "7")).toBe(false);
    expect(result.eventCount).toBe(2);

    const individual = await readAttendance({ kind: "employee-ids", employeeIds: ["2"] }, {
      from: "2024-03-10", to: "2024-03-10", timezone: "America/Mexico_City",
    }, appDatabase, { includeEmployeesWithoutPunches: true });
    expect(individual.employees).toMatchObject([{ code: "7", punches: [] }]);
  });

  it("does not expose a hidden department through employee search or attendance queries", async () => {
    appDatabase!.prepare(`
      INSERT INTO department_preferences (source_department_id, department_name, visible, sort_order)
      VALUES ('9', 'Departamento sintético', 0, 0)
    `).run();
    expect((await searchEmployees({ q: "9007199254740993" }, appDatabase)).items).toEqual([]);
    expect((await getEmployeeById("1", appDatabase))).toBeNull();
    const byId = await readAttendance({ kind: "employee-ids", employeeIds: ["1"] }, {
      from: "2024-03-10", to: "2024-03-10", timezone: "America/Mexico_City",
    }, appDatabase);
    const byDepartment = await readAttendance({ kind: "department", departmentId: "9" }, {
      from: "2024-03-10", to: "2024-03-10", timezone: "America/Mexico_City",
    }, appDatabase);
    expect(byId.employees).toEqual([]);
    expect(byDepartment.employees).toEqual([]);
  });
});
