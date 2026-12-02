import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Database } from "better-sqlite3";
import { AuthorizationError } from "../../src/server/auth/session";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";

const mocks = vi.hoisted(() => ({ database: null as unknown, getPrincipal: vi.fn() }));
vi.mock("@/server/database/app-database", () => ({ getAppDatabase: () => mocks.database }));
vi.mock("@/server/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/auth/session")>();
  return { ...actual, getActivePrincipal: mocks.getPrincipal };
});

import { GET, PUT } from "../../src/app/api/v1/settings/export-rules/route";

const origin = "http://localhost:3000";
let database: Database | undefined;
afterEach(() => {
  database?.close();
  database = undefined;
  mocks.database = null;
  mocks.getPrincipal.mockReset();
  vi.unstubAllEnvs();
});

function setup() {
  database = openDatabase(":memory:");
  runMigrations(database, "drizzle");
  const admin = createUserWithPasswordHash(database, {
    login: "rules-admin", displayName: "Admin sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "admin",
  });
  mocks.database = database;
  mocks.getPrincipal.mockResolvedValue({ id: admin.id, role: "admin", name: admin.displayName, sessionVersion: 0 });
  vi.stubEnv("APP_ORIGIN", origin);
}

function request(method: string, body?: unknown, requestOrigin = origin) {
  return new NextRequest(`${origin}/api/v1/settings/export-rules`, {
    method,
    headers: { ...(requestOrigin ? { origin: requestOrigin } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("export settings API", () => {
  it("returns defaults and lets an admin save validated settings", async () => {
    setup();
    const initial = await GET();
    expect((await initial.json()).settings.layout).toBe("punches");
    const response = await PUT(request("PUT", { layout: "daily", blankRowBetweenEmployees: true, csvBom: true, rules: {
      earlyBonus: { enabled: false, startMinute: 300, endMinuteExclusive: 453, hours: 0.5, excludedDepartmentIds: ["0004"] },
      lateness: { enabled: false, startMinuteInclusive: 481, endMinuteInclusive: 720, referenceMinute: 480 },
      exitOvertime: { enabled: false, afterMinuteExclusive: 1110, blockMinutes: 30 },
    } }));
    expect(response.status).toBe(200);
    expect((await response.json()).settings).toMatchObject({ layout: "daily", csvBom: true, rules: { earlyBonus: { excludedDepartmentIds: ["0004"] } } });
    expect((await GET()).status).toBe(200);
  });

  it("rejects invalid configuration and cross-origin writes", async () => {
    setup();
    expect((await PUT(request("PUT", { layout: "unknown" }))).status).toBe(400);
    expect((await PUT(request("PUT", {}, "https://attacker.invalid"))).status).toBe(403);
  });

  it("requires admin permission", async () => {
    setup();
    mocks.getPrincipal.mockRejectedValue(new AuthorizationError(403));
    expect((await GET()).status).toBe(403);
    expect((await PUT(request("PUT", {}))).status).toBe(403);
  });
});
