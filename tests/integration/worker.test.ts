import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { getBioTimeSourceId } from "../../src/server/biotime/pool";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { enqueueReport, getJob } from "../../src/server/reporting/jobs";
import { storeAttendanceSnapshot } from "../../src/server/reporting/snapshots";

const directories: string[] = [];
const databases: Array<{ close: () => void }> = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("report worker", () => {
  it("renders and publishes a CSV using the snapshot without a BioTime connection", async () => {
    const directory = mkdtempSync(join(tmpdir(), "biotime-worker-"));
    directories.push(directory);
    const database = openDatabase(join(directory, "app.sqlite"));
    databases.push(database);
    runMigrations(database, join(process.cwd(), "drizzle"));
    const now = Date.now();
    const owner = createUserWithPasswordHash(database, {
      login: "worker-operator", displayName: "Operador sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "operator",
    }, now);
    const admin = createUserWithPasswordHash(database, {
      login: "worker-settings-admin", displayName: "Admin sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "admin",
    }, now + 1);
    const { defaultExportSettings, saveExportSettings } = await import("../../src/server/settings/export");
    saveExportSettings(database, { id: admin.id, name: admin.displayName, role: admin.role, sessionVersion: admin.sessionVersion }, {
      ...defaultExportSettings, layout: "daily", csvBom: true,
    }, "worker-export-settings");
    const principal = { id: owner.id, name: owner.displayName, role: owner.role, sessionVersion: owner.sessionVersion };
    database.prepare(`
      INSERT INTO biotime_connection (id, host, port, database_name, schema_name, username, password_encrypted_json, ssl_mode, checked_at)
      VALUES (1, '127.0.0.1', 5432, 'biotime', 'public', 'reader', '{}', 'disable', ?)
    `).run(now);
    const sourceId = getBioTimeSourceId(database);
    const snapshot = storeAttendanceSnapshot(database, {
      ownerId: owner.id, sourceId, period: { from: "2024-01-01", to: "2024-01-15", timezone: "America/Mexico_City" }, eventCount: 1,
      employees: [{
        id: "employee-1", code: "0007", firstName: "Prueba", lastName: "Sintética", departmentId: "1", departmentName: "Demo",
        positionName: "Analista", punches: [{ at: "2024-01-02T08:30:00.000Z", date: "2024-01-02", time: "02:30", terminalAlias: "Entrada" }],
      }],
    }, now);
    const queued = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "csv" }, now);
    const { processNextJob } = await import("../../src/worker/queue/sqlite-queue");

    expect(await processNextJob(database, directory, "worker-test", new AbortController().signal, now)).toBe(true);
    expect(getJob(database, principal, queued.id, now + 1)).toMatchObject({ state: "completed", downloadable: true, progress: { done: 1, total: 1 } });
    const file = database.prepare("SELECT storage_key FROM report_files WHERE job_id = ?").get(queued.id) as { storage_key: string };
    const csv = readFileSync(join(directory, "reports", file.storage_key), "utf8");
    expect(csv).toMatch(/^\uFEFF/);
    expect(csv).toContain("N° Empleado");
    expect(csv).toContain("Dispositivo H1");
    expect(csv).toContain("0007");
  });

  it("renders a PDF on the worker thread with an unconfigured white background", async () => {
    const directory = mkdtempSync(join(tmpdir(), "biotime-worker-pdf-"));
    directories.push(directory);
    const database = openDatabase(join(directory, "app.sqlite"));
    databases.push(database);
    runMigrations(database, join(process.cwd(), "drizzle"));
    const now = Date.now();
    const owner = createUserWithPasswordHash(database, {
      login: "worker-pdf", displayName: "Operador sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "operator",
    }, now);
    const principal = { id: owner.id, name: owner.displayName, role: owner.role, sessionVersion: owner.sessionVersion };
    database.prepare(`
      INSERT INTO biotime_connection (id, host, port, database_name, schema_name, username, password_encrypted_json, ssl_mode, checked_at)
      VALUES (1, '127.0.0.1', 5432, 'biotime', 'public', 'reader', '{}', 'disable', ?)
    `).run(now);
    const sourceId = getBioTimeSourceId(database);
    const snapshot = storeAttendanceSnapshot(database, {
      ownerId: owner.id, sourceId, period: { from: "2024-01-01", to: "2024-01-07", timezone: "America/Mexico_City" }, eventCount: 0,
      employees: [{
        id: "employee-1", code: "0007", firstName: "Ana", lastName: "Ejemplo", departmentId: "1", departmentName: "Demo",
        positionName: "Analista", punches: [],
      }],
    }, now);
    const queued = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "pdf" }, now);
    const { processNextJob } = await import("../../src/worker/queue/sqlite-queue");

    expect(await processNextJob(database, directory, "worker-pdf", new AbortController().signal, now)).toBe(true);
    const completed = getJob(database, principal, queued.id);
    expect(completed.errorCode).toBeNull();
    expect(completed).toMatchObject({ state: "completed", downloadable: true });
    const file = database.prepare("SELECT storage_key FROM report_files WHERE job_id = ?").get(queued.id) as { storage_key: string };
    expect(readFileSync(join(directory, "reports", file.storage_key)).subarray(0, 4).toString()).toBe("%PDF");
  });
});
