import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "better-sqlite3";
import { AuthorizationError } from "../../src/server/auth/session";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { writeAuditEvent } from "../../src/server/security/audit";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";

const mocks = vi.hoisted(() => ({ database: null as unknown, getPrincipal: vi.fn() }));
vi.mock("@/server/database/app-database", () => ({ getAppDatabase: () => mocks.database }));
vi.mock("@/server/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/auth/session")>();
  return { ...actual, getActivePrincipal: mocks.getPrincipal };
});

import { GET as getAuditEvents } from "../../src/app/api/v1/audit/route";

let database: Database | undefined;

afterEach(() => {
  database?.close(); database = undefined;
  mocks.database = null; mocks.getPrincipal.mockReset();
});

function setup() {
  database = openDatabase(":memory:");
  runMigrations(database, "drizzle");
  const admin = createUserWithPasswordHash(database, { login: "admin", displayName: "Admin sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "admin" });
  mocks.database = database;
  mocks.getPrincipal.mockResolvedValue({ id: admin.id, role: "admin", name: admin.displayName, sessionVersion: 0 });
  writeAuditEvent(database, { actorUserId: admin.id, action: "user.created", outcome: "success", now: 1_800_000_000_000 });
  return admin;
}

describe("audit read API", () => {
  it("returns bounded operational events without attendance records", async () => {
    setup();
    const response = await getAuditEvents(new Request("http://localhost:3000/api/v1/audit?limit=10"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.items).toMatchObject([{ action: "user.created", outcome: "success", actorName: "Admin sintético", occurredAt: 1_800_000_000_000 }]);
    expect(body).not.toHaveProperty("punches");
    expect(JSON.stringify(body)).not.toContain("password_hash");
  });

  it("denies readers without audit permission", async () => {
    setup();
    mocks.getPrincipal.mockRejectedValue(new AuthorizationError(403));
    expect((await getAuditEvents(new Request("http://localhost:3000/api/v1/audit"))).status).toBe(403);
  });
});
