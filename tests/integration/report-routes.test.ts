import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { getBioTimeSourceId } from "../../src/server/biotime/pool";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { enqueueReport, claimNextJob, completeJob } from "../../src/server/reporting/jobs";
import { storeAttendanceSnapshot } from "../../src/server/reporting/snapshots";

const mocks = vi.hoisted(() => ({ database: null as unknown, principal: null as unknown, getPrincipal: vi.fn() }));
vi.mock("@/server/database/app-database", () => ({ getAppDatabase: () => mocks.database }));
vi.mock("@/server/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/auth/session")>();
  return { ...actual, getActivePrincipal: mocks.getPrincipal };
});

import { GET as listJobs } from "../../src/app/api/v1/jobs/route";
import { DELETE as deleteJobRoute } from "../../src/app/api/v1/jobs/[id]/route";
import { POST as createReport } from "../../src/app/api/v1/reports/route";
import { GET as downloadReport } from "../../src/app/api/v1/reports/[id]/download/route";

const origin = "http://localhost:3000";
const directories: string[] = [];
let database: Database | undefined;
let principal: { id: string; name: string; role: "operator"; sessionVersion: number };
let snapshotId = "";
let now = 0;

afterEach(() => {
  database?.close();
  database = undefined;
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  mocks.principal = null;
  mocks.database = null;
  mocks.getPrincipal.mockReset();
  vi.unstubAllEnvs();
});

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "biotime-report-routes-"));
  directories.push(directory);
  database = openDatabase(join(directory, "app.sqlite"));
  runMigrations(database, join(process.cwd(), "drizzle"));
  now = Date.now();
  const user = createUserWithPasswordHash(database, {
    login: "reports-operator", displayName: "Operador sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "operator",
  }, now);
  principal = { id: user.id, name: user.displayName, role: "operator", sessionVersion: user.sessionVersion };
  database.prepare(`
    INSERT INTO biotime_connection (id, host, port, database_name, schema_name, username, password_encrypted_json, ssl_mode, checked_at)
    VALUES (1, '127.0.0.1', 5432, 'biotime', 'public', 'reader', '{}', 'disable', ?)
  `).run(now);
  const sourceId = getBioTimeSourceId(database);
  const snapshot = storeAttendanceSnapshot(database, {
    ownerId: user.id, sourceId, period: { from: "2024-01-01", to: "2024-01-07", timezone: "America/Mexico_City" }, eventCount: 0,
    employees: [{ id: "employee-1", code: "0007", firstName: "Prueba", lastName: "Sintética", departmentId: "1", departmentName: "Demo", positionName: null, punches: [] }],
  }, now);
  snapshotId = snapshot.id;
  process.env.DATA_DIR = directory;
  vi.stubEnv("APP_ORIGIN", origin);
  vi.stubEnv("AUTH_SECRET", "synthetic-auth-secret-for-report-tests-0123456789");
  mocks.database = database;
  mocks.principal = principal;
  mocks.getPrincipal.mockImplementation(async () => mocks.principal);
  return directory;
}

describe("report API routes", () => {
  it("rejects cross-origin job deletion and permanently deletes the owner's cancelled job", async () => {
    setup();
    const { enqueueReport, requestJobCancellation } = await import("../../src/server/reporting/jobs");
    const queued = enqueueReport(database!, principal, { snapshotId, employeeIds: ["employee-1"], format: "csv" }, now);
    requestJobCancellation(database!, principal, queued.id, now + 1);
    const context = { params: Promise.resolve({ id: queued.id }) };
    const crossOrigin = new Request(`${origin}/api/v1/jobs/${queued.id}`, {
      method: "DELETE", headers: { origin: "https://attacker.example" },
    });

    expect((await deleteJobRoute(crossOrigin, context)).status).toBe(403);
    expect(database!.prepare("SELECT 1 FROM report_jobs WHERE id = ?").get(queued.id)).toBeDefined();

    const sameOrigin = new Request(`${origin}/api/v1/jobs/${queued.id}`, { method: "DELETE", headers: { origin } });
    const response = await deleteJobRoute(sameOrigin, context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: true });
    expect(database!.prepare("SELECT 1 FROM report_jobs WHERE id = ?").get(queued.id)).toBeUndefined();
  });

  it("creates a job from a snapshot and lists only the authenticated operator's jobs", async () => {
    setup();
    const request = new Request(`${origin}/api/v1/reports`, {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ snapshotId, employeeIds: ["employee-1"], format: "csv" }),
    });
    const response = await createReport(request as never);
    expect(response.status).toBe(202);
    const job = (await response.json()).job;
    expect(job).toMatchObject({ format: "csv", state: "queued", selectedCount: 1 });
    const listed = await listJobs();
    expect(listed.status).toBe(200);
    expect((await listed.json()).jobs).toHaveLength(1);
  });

  it("serves only a completed, unexpired private artifact and verifies its bytes", async () => {
    const directory = setup();
    const queued = enqueueReport(database!, principal, { snapshotId, employeeIds: ["employee-1"], format: "csv" }, now);
    const claim = claimNextJob(database!, "route-test", now + 1)!;
    const bytes = Buffer.from("Código\r\n0007\r\n", "utf8");
    const storageKey = `${claim.id}-${claim.attempt}.csv`;
    mkdirSync(join(directory, "reports"), { recursive: true });
    writeFileSync(join(directory, "reports", storageKey), bytes, { mode: 0o600 });
    expect(completeJob(database!, claim, {
      storageKey, mimeType: "text/csv; charset=utf-8", byteSize: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      expiresAt: Date.now() + 60_000,
    })).toBe(true);

    const response = await downloadReport(new Request(`${origin}/api/v1/reports/${queued.id}/download`), { params: Promise.resolve({ id: queued.id }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("content-disposition")).toContain("reporte-");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);

    const csvPreview = await downloadReport(new Request(`${origin}/api/v1/reports/${queued.id}/download?inline=true`), { params: Promise.resolve({ id: queued.id }) });
    expect(csvPreview.status).toBe(415);

    const viewer = createUserWithPasswordHash(database!, {
      login: "report-viewer", displayName: "Consulta sintética", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "viewer",
    }, now);
    mocks.getPrincipal.mockResolvedValueOnce({ id: viewer.id, name: viewer.displayName, role: viewer.role, sessionVersion: viewer.sessionVersion });
    expect((await downloadReport(new Request(`${origin}/api/v1/reports/${queued.id}/download`), { params: Promise.resolve({ id: queued.id }) })).status).toBe(403);
  });

  it("serves a completed PDF inline only to an authorized owner", async () => {
    const directory = setup();
    const queued = enqueueReport(database!, principal, { snapshotId, employeeIds: ["employee-1"], format: "pdf" }, now);
    const claim = claimNextJob(database!, "pdf-preview-test", now + 1)!;
    const bytes = Buffer.from("%PDF-1.4 synthetic", "utf8");
    const storageKey = `${claim.id}-${claim.attempt}.pdf`;
    mkdirSync(join(directory, "reports"), { recursive: true });
    writeFileSync(join(directory, "reports", storageKey), bytes, { mode: 0o600 });
    expect(completeJob(database!, claim, {
      storageKey, mimeType: "application/pdf", byteSize: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"), expiresAt: Date.now() + 60_000,
    })).toBe(true);

    const response = await downloadReport(new Request(`${origin}/api/v1/reports/${queued.id}/download?inline=true`), { params: Promise.resolve({ id: queued.id }) });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("content-disposition")).toContain("inline;");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  });
});
