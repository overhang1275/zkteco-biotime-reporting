import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Database } from "better-sqlite3";
import { AuthorizationError } from "../../src/server/auth/session";
import { createUserWithPasswordHash, findUserById } from "../../src/server/auth/users";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";

const mocks = vi.hoisted(() => ({ database: null as unknown, principal: null as unknown, getPrincipal: vi.fn() }));
vi.mock("@/server/database/app-database", () => ({ getAppDatabase: () => mocks.database }));
vi.mock("@/server/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/auth/session")>();
  return { ...actual, getActivePrincipal: mocks.getPrincipal };
});

import { GET as getUsers, POST as createManagedUser } from "../../src/app/api/v1/users/route";
import { PATCH as updateManagedUser, PUT as resetManagedPassword } from "../../src/app/api/v1/users/[id]/route";

const origin = "http://localhost:3000";
let database: Database | undefined;

afterEach(() => {
  database?.close();
  database = undefined;
  mocks.database = null;
  mocks.principal = null;
  mocks.getPrincipal.mockReset();
  vi.unstubAllEnvs();
});

function setup() {
  database = openDatabase(":memory:");
  runMigrations(database, "drizzle");
  const admin = createUserWithPasswordHash(database, {
    login: "admin",
    displayName: "Admin sintético",
    passwordHash: "scrypt$32768$8$1$YWJj$ZGVm",
    role: "admin",
  });
  mocks.database = database;
  mocks.principal = { id: admin.id, role: "admin", name: admin.displayName, sessionVersion: 0 };
  mocks.getPrincipal.mockImplementation(async () => mocks.principal);
  vi.stubEnv("APP_ORIGIN", origin);
  vi.stubEnv("AUTH_SECRET", "synthetic-auth-secret-for-user-route-tests-0123456789");
  return admin;
}

function request(path: string, method: string, body?: unknown, requestOrigin = origin) {
  return new NextRequest(`${origin}${path}`, {
    method,
    headers: {
      ...(requestOrigin ? { origin: requestOrigin } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("user administration API", () => {
  it("lists safe user fields and creates a user without returning its password hash", async () => {
    setup();
    const created = await createManagedUser(request("/api/v1/users", "POST", {
      login: "operador",
      displayName: "Operador sintético",
      role: "operator",
      password: "synthetic-password-1234",
    }));
    expect(created.status).toBe(201);
    const body = await created.json();
    expect(body.user).toMatchObject({ login: "operador", displayName: "Operador sintético", role: "operator", active: true });
    expect(JSON.stringify(body)).not.toContain("passwordHash");
    expect(JSON.stringify(body)).not.toContain("scrypt$");
    const list = await getUsers();
    expect((await list.json()).users).toHaveLength(2);
  });

  it("rejects cross-origin requests and non-admin callers", async () => {
    setup();
    expect((await createManagedUser(request("/api/v1/users", "POST", {}, "https://attacker.invalid"))).status).toBe(403);
    mocks.getPrincipal.mockRejectedValue(new AuthorizationError(403));
    expect((await getUsers()).status).toBe(403);
    expect((await createManagedUser(request("/api/v1/users", "POST", {}))).status).toBe(403);
  });

  it("invalidates sessions when role or password changes and protects the last administrator", async () => {
    const admin = setup();
    const target = createUserWithPasswordHash(database!, {
      login: "operador",
      displayName: "Operador sintético",
      passwordHash: "scrypt$32768$8$1$YWJj$ZGVm",
      role: "operator",
    });
    const changed = await updateManagedUser(request(`/api/v1/users/${target.id}`, "PATCH", { role: "viewer" }), { params: Promise.resolve({ id: target.id }) });
    expect(changed.status).toBe(200);
    expect(findUserById(database!, target.id)?.sessionVersion).toBe(1);

    const reset = await resetManagedPassword(request(`/api/v1/users/${target.id}`, "PUT", { password: "another-synthetic-password-4321" }), { params: Promise.resolve({ id: target.id }) });
    expect(reset.status).toBe(200);
    expect(findUserById(database!, target.id)?.sessionVersion).toBe(2);

    const lastAdmin = await updateManagedUser(request(`/api/v1/users/${admin.id}`, "PATCH", { active: false }), { params: Promise.resolve({ id: admin.id }) });
    expect(lastAdmin.status).toBe(409);
  });

  it("does not allow changing the signed-in administrator role or status", async () => {
    const admin = setup();
    const response = await updateManagedUser(request(`/api/v1/users/${admin.id}`, "PATCH", { role: "viewer" }), { params: Promise.resolve({ id: admin.id }) });
    expect(response.status).toBe(409);
    expect(findUserById(database!, admin.id)?.role).toBe("admin");
  });
});
