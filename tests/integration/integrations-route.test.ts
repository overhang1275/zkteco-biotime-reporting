import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Database } from "better-sqlite3";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";

const mocks = vi.hoisted(() => ({ database: null as unknown, principal: null as unknown, getPrincipal: vi.fn() }));
vi.mock("@/server/database/app-database", () => ({ getAppDatabase: () => mocks.database }));
vi.mock("@/server/api/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/api/http")>();
  return { ...actual, getProtectedPrincipal: mocks.getPrincipal };
});

import { GET as getIntegrations, POST as createIntegration } from "../../src/app/api/v1/integrations/route";
import { DELETE as revokeIntegration } from "../../src/app/api/v1/integrations/[id]/route";

const origin = "http://localhost:3000";
let database: Database | undefined;

afterEach(() => {
  database?.close(); database = undefined;
  mocks.database = null; mocks.principal = null; mocks.getPrincipal.mockReset();
  vi.unstubAllEnvs();
});

function setup() {
  database = openDatabase(":memory:");
  runMigrations(database, "drizzle");
  const admin = createUserWithPasswordHash(database, { login: "admin", displayName: "Admin sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "admin" });
  mocks.database = database;
  mocks.principal = { kind: "user", id: admin.id, role: "admin", name: admin.displayName, sessionVersion: 0 };
  mocks.getPrincipal.mockImplementation(async () => mocks.principal);
  vi.stubEnv("APP_ORIGIN", origin);
}

function request(path: string, method: string, body?: unknown, requestOrigin = origin) {
  return new NextRequest(`${origin}${path}`, {
    method,
    headers: { ...(requestOrigin ? { origin: requestOrigin } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("integration credential API", () => {
  it("reveals a new token only on creation and revokes it with same-origin protection", async () => {
    setup();
    const created = await createIntegration(request("/api/v1/integrations", "POST", {
      label: "Herramienta sintética", scopes: ["attendance:read"], expiresAt: null,
    }));
    expect(created.status).toBe(201);
    const token = await created.json();
    expect(token.token).toMatch(/^btr_/);

    const list = await getIntegrations(request("/api/v1/integrations", "GET"));
    const listBody = await list.json();
    expect(listBody.items).toMatchObject([{ label: "Herramienta sintética", scopes: ["attendance:read"] }]);
    expect(JSON.stringify(listBody)).not.toContain(token.token);
    expect((await revokeIntegration(request(`/api/v1/integrations/${token.id}`, "DELETE", undefined, "https://attacker.invalid"), { params: Promise.resolve({ id: token.id }) })).status).toBe(403);
    expect((await revokeIntegration(request(`/api/v1/integrations/${token.id}`, "DELETE"), { params: Promise.resolve({ id: token.id }) })).status).toBe(200);
    expect((await (await getIntegrations(request("/api/v1/integrations", "GET"))).json()).items[0].revokedAt).toBeTypeOf("number");
  });

  it("does not let machine credentials create integrations and rejects cross-origin creation", async () => {
    setup();
    mocks.getPrincipal.mockResolvedValue({ kind: "integration", id: "machine-synthetic", scopes: ["attendance:read"] });
    expect((await createIntegration(request("/api/v1/integrations", "POST", { label: "no", scopes: ["attendance:read"], expiresAt: null }))).status).toBe(403);
    mocks.getPrincipal.mockResolvedValue({ kind: "user", id: "synthetic", role: "admin", name: "Admin", sessionVersion: 0 });
    expect((await createIntegration(request("/api/v1/integrations", "POST", { label: "no", scopes: ["attendance:read"], expiresAt: null }, "https://attacker.invalid"))).status).toBe(403);
  });
});
