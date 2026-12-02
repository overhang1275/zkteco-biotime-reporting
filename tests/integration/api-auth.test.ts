import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "better-sqlite3";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  database: null as unknown,
  getActivePrincipal: vi.fn(),
  listDepartments: vi.fn(),
  createAttendanceSnapshot: vi.fn(),
}));
vi.mock("@/server/database/app-database", () => ({ getAppDatabase: () => mocks.database }));
vi.mock("@/server/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/auth/session")>();
  return { ...actual, getActivePrincipal: mocks.getActivePrincipal };
});
vi.mock("@/server/biotime/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/biotime/queries")>();
  return { ...actual, listDepartments: mocks.listDepartments };
});
vi.mock("@/server/reporting/attendance", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/reporting/attendance")>();
  return { ...actual, createAttendanceSnapshot: mocks.createAttendanceSnapshot };
});
vi.mock("@/server/security/environment", () => ({ readRequiredSecret: () => "synthetic-auth-hmac-secret" }));

import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { createUser } from "../../src/server/auth/users";
import { createApiToken } from "../../src/server/auth/api-tokens";
import { AuthorizationError } from "../../src/server/auth/session";
import { GET as getDepartments } from "../../src/app/api/v1/departments/route";
import { POST as createSnapshot } from "../../src/app/api/v1/attendance/queries/route";

let database: Database | undefined;

afterEach(() => {
  database?.close();
  database = undefined;
  mocks.database = null;
  mocks.getActivePrincipal.mockReset();
  mocks.listDepartments.mockReset();
  mocks.createAttendanceSnapshot.mockReset();
});

describe("protected REST catalog", () => {
  it("requires identity and uses independently scoped machine credentials", async () => {
    database = openDatabase(":memory:");
    runMigrations(database, "drizzle");
    mocks.database = database;
    mocks.getActivePrincipal.mockRejectedValue(new AuthorizationError(401));
    mocks.listDepartments.mockResolvedValue([{ id: "9", name: "Departamento sintético", visible: true, sortOrder: 0 }]);
    const admin = await createUser(database, {
      login: "integration-admin", displayName: "Admin sintético", password: "synthetic-password-for-tests", role: "admin",
    });
    const departmentsToken = createApiToken(database, admin.id, {
      label: "Token sintético", scopes: ["departments:read"], expiresAt: null,
    }).token;
    const attendanceToken = createApiToken(database, admin.id, {
      label: "Token sintético limitado", scopes: ["attendance:read"], expiresAt: null,
    }).token;

    const anonymous = await getDepartments(new NextRequest("http://localhost/api/v1/departments"));
    expect(anonymous.status).toBe(401);

    const allowed = await getDepartments(new NextRequest("http://localhost/api/v1/departments", {
      headers: { authorization: `Bearer ${departmentsToken}` },
    }));
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("cache-control")).toContain("no-store");
    expect(await allowed.json()).toMatchObject({ items: [{ id: "9" }] });

    const denied = await getDepartments(new NextRequest("http://localhost/api/v1/departments", {
      headers: { authorization: `Bearer ${attendanceToken}` },
    }));
    expect(denied.status).toBe(403);
    expect(mocks.listDepartments).toHaveBeenCalledTimes(1);
  });

  it("limits expensive attendance snapshot requests per human user", async () => {
    database = openDatabase(":memory:");
    runMigrations(database, "drizzle");
    mocks.database = database;
    const admin = await createUser(database, {
      login: "snapshot-admin", displayName: "Admin sintético", password: "synthetic-password-for-tests", role: "admin",
    });
    mocks.getActivePrincipal.mockResolvedValue({
      id: admin.id, name: admin.displayName, role: admin.role, sessionVersion: admin.sessionVersion,
    });
    mocks.createAttendanceSnapshot.mockResolvedValue({ snapshotId: "snapshot-synthetic", items: [] });
    const sendRequest = () => createSnapshot(new NextRequest("http://localhost/api/v1/attendance/queries", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: "2024-01-01", to: "2024-01-01", departmentId: "9" }),
    }));

    const firstResponse = await sendRequest();
    expect(firstResponse.status).toBe(201);
    const requestId = firstResponse.headers.get("x-request-id");
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(database.prepare("SELECT request_id FROM audit_events WHERE action = 'attendance.query.created'").get())
      .toEqual({ request_id: requestId });
    for (let attempt = 1; attempt < 20; attempt += 1) expect((await sendRequest()).status).toBe(201);
    expect((await sendRequest()).status).toBe(429);
    expect(mocks.createAttendanceSnapshot).toHaveBeenCalledTimes(20);
  });
});
