import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { defaultPdfTemplate } from "../../src/lib/pdf-template";
import { savePdfTemplate } from "../../src/server/reporting/templates";
import { getBioTimeSourceId } from "../../src/server/biotime/pool";
import { storeAttendanceSnapshot } from "../../src/server/reporting/snapshots";
import { isDatabaseReady, openDatabase, runMigrations } from "../../src/server/database/sqlite";

const directories: string[] = [];
const databases: Array<{ close: () => void }> = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("report job schema", () => {
  it("migrates durable jobs and output metadata in the app database", () => {
    const directory = mkdtempSync(join(tmpdir(), "biotime-jobs-"));
    directories.push(directory);
    const filename = join(directory, "app.sqlite");
    const database = openDatabase(filename);
    databases.push(database);

    runMigrations(database, join(process.cwd(), "drizzle"));
    const { version } = database.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number };
    const columns = database.prepare("PRAGMA table_info(report_jobs)").all() as Array<{ name: string }>;
    const fileColumns = database.prepare("PRAGMA table_info(report_files)").all() as Array<{ name: string }>;
    const snapshotColumns = database.prepare("PRAGMA table_info(attendance_snapshots)").all() as Array<{ name: string }>;

    expect(version).toBe(12);
    expect(columns.map(({ name }) => name)).toEqual(expect.arrayContaining([
      "id", "requested_by_user_id", "requested_by_session_version", "snapshot_id", "format", "selection_json", "state", "attempt",
      "worker_id", "lease_until", "progress_done", "progress_total", "error_code", "created_at", "finished_at",
      "export_settings_json",
    ]));
    expect(fileColumns.map(({ name }) => name)).toEqual(expect.arrayContaining(["job_id", "storage_key", "mime_type", "byte_size", "sha256", "expires_at"]));
    expect(snapshotColumns.map(({ name }) => name)).toContain("hard_expires_at");
    expect(isDatabaseReady(filename)).toBe(true);
  });
});

function setupJobDatabase(filename = ":memory:") {
  const database = openDatabase(filename);
  databases.push(database);
  runMigrations(database, join(process.cwd(), "drizzle"));
  const owner = createUserWithPasswordHash(database, {
    login: "job-operator", displayName: "Operador sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "operator",
  }, 1_000);
  const principal = { id: owner.id, name: owner.displayName, role: owner.role, sessionVersion: owner.sessionVersion };
  database.prepare(`
    INSERT INTO biotime_connection (id, host, port, database_name, schema_name, username, password_encrypted_json, ssl_mode, checked_at)
    VALUES (1, '127.0.0.1', 5432, 'biotime', 'public', 'reader', '{}', 'disable', 1000)
  `).run();
  const sourceId = getBioTimeSourceId(database);
  const snapshot = storeAttendanceSnapshot(database, {
    ownerId: owner.id,
    sourceId,
    period: { from: "2024-01-01", to: "2024-01-15", timezone: "America/Mexico_City" },
    employees: [
      { id: "employee-1", code: "0007", firstName: "Empleado", lastName: "Uno", departmentId: "9", departmentName: "Sintético", positionName: null, punches: [] },
      { id: "employee-2", code: "0008", firstName: "Empleado", lastName: "Dos", departmentId: "9", departmentName: "Sintético", positionName: null, punches: [] },
    ],
    eventCount: 0,
  }, 2_000);
  return { database, principal, owner, sourceId, snapshot };
}

describe("persistent report jobs", () => {
  it("permanently deletes a completed job and its artifact while retaining an audit event", async () => {
    const directory = mkdtempSync(join(tmpdir(), "biotime-job-delete-"));
    directories.push(directory);
    const { database, principal, snapshot } = setupJobDatabase(join(directory, "app.sqlite"));
    const { enqueueReport, claimNextJob, completeJob, deleteJob } = await import("../../src/server/reporting/jobs");
    const queued = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "csv" }, 3_000);
    const claim = claimNextJob(database, "delete-test", 4_000)!;
    const bytes = Buffer.from("synthetic report\n", "utf8");
    const storageKey = `${claim.id}-${claim.attempt}.csv`;
    mkdirSync(join(directory, "reports"));
    writeFileSync(join(directory, "reports", storageKey), bytes);
    expect(completeJob(database, claim, {
      storageKey, mimeType: "text/csv; charset=utf-8", byteSize: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"), expiresAt: 7_000 + 7 * 24 * 60 * 60_000,
    }, 7_000)).toBe(true);

    await deleteJob(database, principal, queued.id, directory, 8_000);

    expect(database.prepare("SELECT 1 FROM report_jobs WHERE id = ?").get(queued.id)).toBeUndefined();
    expect(database.prepare("SELECT 1 FROM report_files WHERE job_id = ?").get(queued.id)).toBeUndefined();
    expect(existsSync(join(directory, "reports", storageKey))).toBe(false);
    expect(database.prepare("SELECT action, outcome FROM audit_events ORDER BY occurred_at DESC LIMIT 1").get())
      .toEqual({ action: "report.delete", outcome: "success" });
  });

  it("rejects active-job deletion without changing its state", async () => {
    const { database, principal, snapshot } = setupJobDatabase();
    const { enqueueReport, deleteJob } = await import("../../src/server/reporting/jobs");
    const queued = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "csv" }, 3_000);

    await expect(deleteJob(database, principal, queued.id, "/tmp", 4_000)).rejects.toMatchObject({ status: 409 });
    expect(database.prepare("SELECT state FROM report_jobs WHERE id = ?").get(queued.id)).toEqual({ state: "queued" });
  });

  it("hides another user's job from deletion and lets an administrator delete it", async () => {
    const { database, principal, owner, snapshot } = setupJobDatabase();
    const outsider = createUserWithPasswordHash(database, {
      login: "delete-outsider", displayName: "Operador sintético externo", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "operator",
    }, 1_001);
    const admin = createUserWithPasswordHash(database, {
      login: "delete-admin", displayName: "Admin sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "admin",
    }, 1_002);
    const { enqueueReport, requestJobCancellation, deleteJob } = await import("../../src/server/reporting/jobs");
    const queued = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "csv" }, 3_000);
    requestJobCancellation(database, principal, queued.id, 3_001);
    const viewer = { id: outsider.id, name: outsider.displayName, role: outsider.role, sessionVersion: outsider.sessionVersion };
    const administrator = { id: admin.id, name: admin.displayName, role: admin.role, sessionVersion: admin.sessionVersion };

    await expect(deleteJob(database, viewer, queued.id, "/tmp", 4_000)).rejects.toMatchObject({ status: 404 });
    await deleteJob(database, administrator, queued.id, "/tmp", 4_000);
    expect(database.prepare("SELECT 1 FROM report_jobs WHERE id = ?").get(queued.id)).toBeUndefined();
    expect(owner.id).toBe(principal.id);
  });

  it("detaches a surviving retry before deleting its original job", async () => {
    const { database, principal, snapshot } = setupJobDatabase();
    const { enqueueReport, claimNextJob, failJob, retryJob, deleteJob } = await import("../../src/server/reporting/jobs");
    const original = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "csv" }, 3_000);
    const claim = claimNextJob(database, "delete-retry-test", 4_000)!;
    expect(failJob(database, claim, "synthetic_failure", false, 5_000)).toBe(true);
    const retry = retryJob(database, principal, original.id, 6_000);

    await deleteJob(database, principal, original.id, "/tmp", 7_000);

    expect(database.prepare("SELECT retry_of, state FROM report_jobs WHERE id = ?").get(retry.id))
      .toEqual({ retry_of: null, state: "queued" });
  });

  it("deletes a completed job when its artifact file is already missing", async () => {
    const directory = mkdtempSync(join(tmpdir(), "biotime-job-missing-artifact-"));
    directories.push(directory);
    const { database, principal, snapshot } = setupJobDatabase(join(directory, "app.sqlite"));
    const { enqueueReport, claimNextJob, completeJob, deleteJob } = await import("../../src/server/reporting/jobs");
    const queued = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "csv" }, 3_000);
    const claim = claimNextJob(database, "delete-missing-file", 4_000)!;
    const bytes = Buffer.from("synthetic report\n", "utf8");
    const storageKey = `${claim.id}-${claim.attempt}.csv`;
    expect(completeJob(database, claim, {
      storageKey, mimeType: "text/csv; charset=utf-8", byteSize: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"), expiresAt: 7_000 + 7 * 24 * 60 * 60_000,
    }, 7_000)).toBe(true);

    await expect(deleteJob(database, principal, queued.id, directory, 8_000)).resolves.toBeUndefined();
    expect(database.prepare("SELECT 1 FROM report_jobs WHERE id = ?").get(queued.id)).toBeUndefined();
  });

  it("does not follow an invalid artifact path outside report storage", async () => {
    const directory = mkdtempSync(join(tmpdir(), "biotime-job-invalid-key-"));
    directories.push(directory);
    const { database, principal, snapshot } = setupJobDatabase(join(directory, "app.sqlite"));
    const { enqueueReport, claimNextJob, completeJob, deleteJob } = await import("../../src/server/reporting/jobs");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const queued = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "csv" }, 3_000);
    const claim = claimNextJob(database, "delete-invalid-key", 4_000)!;
    const bytes = Buffer.from("synthetic\n", "utf8");
    const storageKey = `${claim.id}-${claim.attempt}.csv`;
    mkdirSync(join(directory, "reports"));
    writeFileSync(join(directory, "outside.csv"), "keep");
    expect(completeJob(database, claim, {
      storageKey, mimeType: "text/csv; charset=utf-8", byteSize: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"), expiresAt: 7_000 + 7 * 24 * 60 * 60_000,
    }, 7_000)).toBe(true);
    database.prepare("UPDATE report_files SET storage_key = ? WHERE job_id = ?").run("../outside.csv", queued.id);

    await deleteJob(database, principal, queued.id, directory, 8_000);

    expect(existsSync(join(directory, "outside.csv"))).toBe(true);
    expect(database.prepare("SELECT 1 FROM report_jobs WHERE id = ?").get(queued.id)).toBeUndefined();
    expect(log).toHaveBeenCalledWith("report_artifact_cleanup_failed", { jobId: queued.id });
    log.mockRestore();
  });

  it("captures export settings when queued", async () => {
    const { database, principal, snapshot } = setupJobDatabase();
    const { defaultExportSettings, saveExportSettings } = await import("../../src/server/settings/export");
    const { claimNextJob, enqueueReport } = await import("../../src/server/reporting/jobs");
    saveExportSettings(database, { ...principal, role: "admin" }, { ...defaultExportSettings, layout: "daily", csvBom: true }, "settings-before-queue");
    const request = { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "csv", idempotencyKey: "settings-capture" };
    const queued = enqueueReport(database, principal, request, 3_000);
    saveExportSettings(database, { ...principal, role: "admin" }, defaultExportSettings, "settings-after-queue");
    expect(enqueueReport(database, principal, request, 3_500).id).toBe(queued.id);
    expect(claimNextJob(database, "worker-settings", 4_000)?.exportSettings).toMatchObject({ layout: "daily", csvBom: true });
  });

  it("preserves the original export settings on a manual retry", async () => {
    const { database, principal, snapshot } = setupJobDatabase();
    const { defaultExportSettings, saveExportSettings } = await import("../../src/server/settings/export");
    const { claimNextJob, enqueueReport, failJob, retryJob } = await import("../../src/server/reporting/jobs");
    saveExportSettings(database, { ...principal, role: "admin" }, { ...defaultExportSettings, layout: "daily" }, "retry-settings-before");
    const original = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "csv" }, 3_000);
    const claim = claimNextJob(database, "worker-settings-retry", 4_000)!;
    expect(failJob(database, claim, "render_failed", false, 5_000)).toBe(true);
    saveExportSettings(database, { ...principal, role: "admin" }, defaultExportSettings, "retry-settings-after");
    const retry = retryJob(database, principal, original.id, 6_000);
    const retryClaim = claimNextJob(database, "worker-settings-retry-2", 7_000)!;
    expect(retryClaim.id).toBe(retry.id);
    expect(retryClaim.exportSettings).toMatchObject({ layout: "daily" });
    expect(claimNextJob(database, "worker-settings-retry-3", 8_000)).toBeNull();
  });

  it("allows administrators to list the installation's jobs", async () => {
    const { database, principal, snapshot } = setupJobDatabase();
    const admin = createUserWithPasswordHash(database, {
      login: "job-admin", displayName: "Admin sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "admin",
    }, 1_001);
    const { enqueueReport, listJobs } = await import("../../src/server/reporting/jobs");
    const queued = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "csv" }, 3_000);
    const adminPrincipal = { id: admin.id, name: admin.displayName, role: admin.role, sessionVersion: admin.sessionVersion };

    expect(listJobs(database, adminPrincipal).map(({ id }) => id)).toEqual([queued.id]);
  });

  it("queues a validated snapshot selection with an idempotency key and pins its lifetime", async () => {
    const { database, principal, snapshot } = setupJobDatabase();
    const { enqueueReport } = await import("../../src/server/reporting/jobs");
    const request = { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "csv", idempotencyKey: "same-request" };

    const first = enqueueReport(database, principal, request, 3_000);
    const duplicate = enqueueReport(database, principal, request, 4_000);
    const row = database.prepare("SELECT expires_at, hard_expires_at FROM attendance_snapshots WHERE id = ?").get(snapshot.id) as { expires_at: number; hard_expires_at: number };

    expect(first).toMatchObject({ state: "queued", format: "csv", selectedCount: 1, progress: { done: 0, total: 1 } });
    expect(duplicate.id).toBe(first.id);
    expect(row.expires_at).toBe(row.hard_expires_at);
  });

  it("rejects IDs outside the snapshot, repeated IDs, expired snapshots, and more than 100 employees", async () => {
    const { database, principal, snapshot } = setupJobDatabase();
    const { enqueueReport } = await import("../../src/server/reporting/jobs");

    expect(() => enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["not-in-snapshot"], format: "json" }, 3_000)).toThrow();
    expect(() => enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1", "employee-1"], format: "json" }, 3_000)).toThrow();
    expect(() => enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: Array.from({ length: 101 }, (_, index) => `employee-${index}`), format: "json" }, 3_000)).toThrow();
    expect(() => enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "json" }, snapshot.hardExpiresAt)).toThrow();
    expect(database.prepare("SELECT count(*) AS count FROM report_jobs").get()).toEqual({ count: 0 });
  });

  it("fences an expired claim, rejects its artifact, and allows one worker to claim the job", async () => {
    const directory = mkdtempSync(join(tmpdir(), "biotime-jobs-race-"));
    directories.push(directory);
    const filename = join(directory, "app.sqlite");
    const { database, principal, snapshot } = setupJobDatabase(filename);
    const secondConnection = openDatabase(filename);
    databases.push(secondConnection);
    const { claimNextJob, completeJob, enqueueReport, renewJobLease } = await import("../../src/server/reporting/jobs");
    enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "json" }, 3_000);

    const first = claimNextJob(database, "worker-a", 4_000)!;
    expect(claimNextJob(secondConnection, "worker-b", 4_001)).toBeNull();
    const recovered = claimNextJob(secondConnection, "worker-b", first.leaseUntil + 1)!;

    expect(recovered).toMatchObject({ id: first.id, workerId: "worker-b", attempt: first.attempt + 1 });
    expect(renewJobLease(database, first, 1, first.leaseUntil + 2)).toBe(false);
    expect(completeJob(database, first, {
      storageKey: `${first.id}-1.csv`, mimeType: "text/csv; charset=utf-8", byteSize: 16, sha256: "0".repeat(64),
      expiresAt: first.leaseUntil + 24 * 60 * 60_000,
    }, first.leaseUntil + 2)).toBe(false);
    expect(database.prepare("SELECT count(*) AS count FROM report_files").get()).toEqual({ count: 0 });
  });

  it("allows only one active report across multiple worker processes", async () => {
    const { database, principal, snapshot } = setupJobDatabase();
    const { claimNextJob, enqueueReport } = await import("../../src/server/reporting/jobs");
    enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "csv" }, 3_000);
    enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-2"], format: "csv" }, 3_001);

    expect(claimNextJob(database, "worker-a", 4_000)).not.toBeNull();
    expect(claimNextJob(database, "worker-b", 4_001)).toBeNull();
  });

  it("terminalizes an expired job cleanly when the BioTime source changes", async () => {
    const { database, principal, snapshot } = setupJobDatabase();
    const { claimNextJob, enqueueReport } = await import("../../src/server/reporting/jobs");
    enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "csv" }, 3_000);
    const claim = claimNextJob(database, "worker-old-source", 4_000)!;
    database.prepare("UPDATE biotime_connection SET host = '192.0.2.1' WHERE id = 1").run();

    expect(claimNextJob(database, "worker-new-source", claim.leaseUntil + 1)).toBeNull();
    expect(database.prepare("SELECT state, worker_id, lease_until, error_code FROM report_jobs WHERE id = ?").get(claim.id))
      .toEqual({ state: "failed", worker_id: null, lease_until: null, error_code: "source_changed" });
  });

  it("retries transient errors only up to the configured attempt limit", async () => {
    const { database, principal, snapshot } = setupJobDatabase();
    const { claimNextJob, enqueueReport, failJob, getJob } = await import("../../src/server/reporting/jobs");
    const queued = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "json" }, 3_000);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const claim = claimNextJob(database, `worker-${attempt}`, 4_000 + attempt * 100_000)!;
      expect(claim.attempt).toBe(attempt);
      expect(failJob(database, claim, "temporary_failure", true, claim.leaseUntil - 1)).toBe(true);
    }

    expect(getJob(database, principal, queued.id, 400_000)).toMatchObject({ state: "failed", attempt: 3, errorCode: "temporary_failure" });
  });

  it("hides another person's job and denies report creation to a viewer", async () => {
    const { database, principal, owner, snapshot } = setupJobDatabase();
    const outsider = createUserWithPasswordHash(database, {
      login: "job-outsider", displayName: "Consulta sintética", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "viewer",
    }, 1_000);
    const { enqueueReport, getJob } = await import("../../src/server/reporting/jobs");
    const queued = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "json" }, 3_000);
    const viewer = { id: outsider.id, name: outsider.displayName, role: outsider.role, sessionVersion: outsider.sessionVersion };

    expect(() => getJob(database, viewer, queued.id)).toThrow(/permiso/i);
    expect(() => enqueueReport(database, viewer, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "json" })).toThrow(/permiso/i);
    expect(getJob(database, principal, queued.id)).toMatchObject({ id: queued.id, state: "queued" });
    expect(owner.id).toBe(principal.id);
  });

  it("pins PDF definition and lets the owner request cancellation", async () => {
    const { database, principal, owner, snapshot } = setupJobDatabase();
    savePdfTemplate(database, owner.id, 0, defaultPdfTemplate, 2_500);
    const { claimNextJob, enqueueReport, requestJobCancellation } = await import("../../src/server/reporting/jobs");
    const queued = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "pdf" }, 3_000);
    const cancelled = requestJobCancellation(database, principal, queued.id, 3_001);

    expect(cancelled.state).toBe("cancelled");
    expect(claimNextJob(database, "worker-a", 3_002)).toBeNull();
  });

  it("pins a selected PDF template and rejects templates from other departments", async () => {
    const { database, principal, snapshot } = setupJobDatabase();
    const { enqueueReport, claimNextJob } = await import("../../src/server/reporting/jobs");
    const definition = structuredClone(defaultPdfTemplate);
    definition.elements[0].x = 611;
    database.prepare("INSERT INTO department_preferences (source_department_id, department_name, visible, sort_order) VALUES ('9', 'Sintético', 1, 0)").run();
    database.prepare("INSERT INTO report_templates (id, name, config_json, version, active, is_default) VALUES ('weekly', 'Semanal', ?, 1, 1, 0)")
      .run(JSON.stringify(definition));
    database.prepare("INSERT INTO report_template_departments (template_id, source_department_id) VALUES ('weekly', '9')").run();
    database.prepare("INSERT INTO department_preferences (source_department_id, department_name, visible, sort_order) VALUES ('10', 'Otro', 1, 1)").run();
    database.prepare("INSERT INTO report_templates (id, name, config_json, version, active, is_default) VALUES ('other', 'Otro', ?, 1, 1, 0)")
      .run(JSON.stringify(defaultPdfTemplate));
    database.prepare("INSERT INTO report_template_departments (template_id, source_department_id) VALUES ('other', '10')").run();

    const job = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "pdf", templateId: "weekly" }, 3_000);
    const claim = claimNextJob(database, "worker-template", 4_000)!;
    expect(database.prepare("SELECT template_id, template_version FROM report_jobs WHERE id = ?").get(job.id)).toEqual({ template_id: "weekly", template_version: 1 });
    expect(claim).toMatchObject({ templateId: "weekly", templateVersion: 1, template: definition });
    expect(() => enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "pdf", templateId: "missing" }, 5_000)).toThrow();
    expect(() => enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "pdf", templateId: "other" }, 5_000)).toThrow(/departamentos/i);
  });

  it("creates one manual retry while retaining the source snapshot and pinned template", async () => {
    const { database, principal, snapshot } = setupJobDatabase();
    const { claimNextJob, enqueueReport, failJob, retryJob } = await import("../../src/server/reporting/jobs");
    const original = enqueueReport(database, principal, { snapshotId: snapshot.id, employeeIds: ["employee-1"], format: "pdf" }, 3_000);
    const claim = claimNextJob(database, "worker-retry", 4_000)!;
    expect(failJob(database, claim, "invalid_template", false, 5_000)).toBe(true);

    const retry = retryJob(database, principal, original.id, 6_000);
    const repeated = retryJob(database, principal, original.id, 7_000);
    const row = database.prepare("SELECT retry_of, snapshot_id, template_id, template_version, template_config_json FROM report_jobs WHERE id = ?").get(retry.id) as
      { retry_of: string; snapshot_id: string; template_id: string; template_version: number; template_config_json: string };

    expect(retry.state).toBe("queued");
    expect(repeated.id).toBe(retry.id);
    expect(row).toMatchObject({ retry_of: original.id, snapshot_id: snapshot.id, template_id: "default", template_version: 0 });
    expect(JSON.parse(row.template_config_json)).toEqual(expect.objectContaining({ schemaVersion: 1 }));
  });
});
