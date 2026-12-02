import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Database } from "better-sqlite3";
import { AuthorizationError } from "../../src/server/auth/session";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";

const mocks = vi.hoisted(() => ({ database: null as unknown, getPrincipal: vi.fn(), protectedPrincipal: vi.fn(), departments: vi.fn() }));
vi.mock("@/server/database/app-database", () => ({ getAppDatabase: () => mocks.database }));
vi.mock("@/server/api/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/api/http")>();
  return { ...actual, getProtectedPrincipal: mocks.protectedPrincipal };
});
vi.mock("@/server/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/auth/session")>();
  return { ...actual, getActivePrincipal: mocks.getPrincipal };
});
vi.mock("@/server/biotime/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/biotime/queries")>();
  return { ...actual, listDepartments: mocks.departments };
});

import { GET as getDepartmentSettings, PUT as saveDepartmentSettings } from "../../src/app/api/v1/settings/departments/route";
import { GET as getVisibleDepartments } from "../../src/app/api/v1/departments/route";

const origin = "http://localhost:3000";
let database: Database | undefined;
const catalog = [
  { id: "9", name: "Operación", visible: true, sortOrder: 0 },
  { id: "10", name: "Administración", visible: true, sortOrder: 1 },
];

afterEach(() => {
  database?.close(); database = undefined;
  mocks.database = null; mocks.getPrincipal.mockReset(); mocks.protectedPrincipal.mockReset(); mocks.departments.mockReset();
  vi.unstubAllEnvs();
});

function setup() {
  database = openDatabase(":memory:");
  runMigrations(database, "drizzle");
  const admin = createUserWithPasswordHash(database, { login: "admin", displayName: "Admin sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "admin" });
  mocks.database = database;
  mocks.getPrincipal.mockResolvedValue({ id: admin.id, role: "admin", name: admin.displayName, sessionVersion: 0 });
  mocks.departments.mockResolvedValue(catalog);
  vi.stubEnv("APP_ORIGIN", origin);
}

function request(method: string, body?: unknown, requestOrigin = origin) {
  return new NextRequest(`${origin}/api/v1/settings/departments`, {
    method,
    headers: { ...(requestOrigin ? { origin: requestOrigin } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("department preferences API", () => {
  it("persists visibility and order by stable BioTime ID, retaining the database name", async () => {
    setup();
    const response = await saveDepartmentSettings(request("PUT", { departments: [
      { id: "10", visible: false, sortOrder: 0 }, { id: "9", visible: true, sortOrder: 1 },
    ] }));
    expect(response.status).toBe(200);
    expect((await response.json()).items).toEqual([
      { id: "10", name: "Administración", visible: false, sortOrder: 0 },
      { id: "9", name: "Operación", visible: true, sortOrder: 1 },
    ]);
    expect(database!.prepare("SELECT source_department_id, department_name, visible, sort_order FROM department_preferences ORDER BY sort_order").all()).toEqual([
      { source_department_id: "10", department_name: "Administración", visible: 0, sort_order: 0 },
      { source_department_id: "9", department_name: "Operación", visible: 1, sort_order: 1 },
    ]);
  });

  it("rejects unknown or incomplete catalogs, all-hidden submissions and non-admin access", async () => {
    setup();
    expect((await saveDepartmentSettings(request("PUT", { departments: [{ id: "99", visible: true, sortOrder: 0 }] }))).status).toBe(409);
    expect((await saveDepartmentSettings(request("PUT", { departments: catalog.map((item) => ({ ...item, visible: false })) }))).status).toBe(400);
    expect((await saveDepartmentSettings(request("PUT", { departments: catalog }, "https://attacker.invalid"))).status).toBe(403);
    mocks.getPrincipal.mockRejectedValue(new AuthorizationError(403));
    expect((await getDepartmentSettings()).status).toBe(403);
  });

  it("does not expose hidden departments through the regular catalog API", async () => {
    setup();
    mocks.protectedPrincipal.mockResolvedValue({ kind: "user", id: "user-1", role: "admin" });
    mocks.departments.mockResolvedValue([
      { ...catalog[0]!, visible: false }, catalog[1]!,
    ]);
    const response = await getVisibleDepartments(new NextRequest(`${origin}/api/v1/departments`));
    expect(response.status).toBe(200);
    expect((await response.json()).items).toEqual([catalog[1]]);
  });
});
