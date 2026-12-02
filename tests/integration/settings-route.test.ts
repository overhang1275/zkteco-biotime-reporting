import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Database } from "better-sqlite3";
import { AuthorizationError } from "../../src/server/auth/session";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { decryptSecret } from "../../src/server/security/encryption";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";

const mocks = vi.hoisted(() => ({ database: null as unknown, getPrincipal: vi.fn(), inspect: vi.fn() }));
vi.mock("@/server/database/app-database", () => ({ getAppDatabase: () => mocks.database }));
vi.mock("@/server/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/auth/session")>();
  return { ...actual, getActivePrincipal: mocks.getPrincipal };
});
vi.mock("@/server/biotime/pool", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/biotime/pool")>();
  return { ...actual, inspectReadOnlyProfile: mocks.inspect };
});

import { GET as getSettings, PUT as updateCompany } from "../../src/app/api/v1/settings/route";
import { PUT as updateBioTime } from "../../src/app/api/v1/settings/biotime/route";

const origin = "http://localhost:3000";
const encryptionKey = Buffer.alloc(32, 13);
let database: Database | undefined;

afterEach(() => {
  database?.close();
  database = undefined;
  mocks.database = null;
  mocks.getPrincipal.mockReset();
  mocks.inspect.mockReset();
  vi.unstubAllEnvs();
});

function setup() {
  database = openDatabase(":memory:");
  runMigrations(database, "drizzle");
  const admin = createUserWithPasswordHash(database, {
    login: "admin", displayName: "Admin sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "admin",
  });
  mocks.database = database;
  mocks.getPrincipal.mockResolvedValue({ id: admin.id, role: "admin", name: admin.displayName, sessionVersion: 0 });
  mocks.inspect.mockResolvedValue({ databaseVersion: "16.2", columns: {}, transactionTimezone: "UTC", sourceId: "synthetic" });
  vi.stubEnv("APP_ORIGIN", origin);
  vi.stubEnv("CREDENTIAL_ENCRYPTION_KEY", encryptionKey.toString("base64url"));
}

function request(path: string, method: string, body?: unknown, requestOrigin = origin) {
  return new NextRequest(`${origin}${path}`, {
    method,
    headers: { ...(requestOrigin ? { origin: requestOrigin } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const connection = {
  host: "127.0.0.1", port: 5432, databaseName: "biotime", schemaName: "public",
  username: "biotime_reader", password: "synthetic-biotime-password", sslMode: "disable",
};

describe("admin settings API", () => {
  it("does not return or persist company and BioTime secrets in plaintext", async () => {
    setup();
    expect((await updateCompany(request("/api/v1/settings", "PUT", {
      companyName: "Empresa sintética", reportTimezone: "America/Mexico_City", dateFormat: "dd/MM/yyyy",
    }))).status).toBe(200);
    expect((await updateBioTime(request("/api/v1/settings/biotime", "PUT", connection))).status).toBe(200);

    const response = await getSettings();
    const body = await response.json();
    expect(body.company.companyName).toBe("Empresa sintética");
    expect(body.biotime).toMatchObject({ configured: true, host: connection.host, username: connection.username, passwordConfigured: true });
    expect(JSON.stringify(body)).not.toContain(connection.password);
    const encrypted = database!.prepare("SELECT password_encrypted_json FROM biotime_connection WHERE id = 1").get() as { password_encrypted_json: string };
    expect(JSON.parse(encrypted.password_encrypted_json).ciphertext).not.toContain(connection.password);
    expect(decryptSecret(JSON.parse(encrypted.password_encrypted_json), encryptionKey)).toBe(connection.password);
  });

  it("keeps the prior connection if a new read-only inspection fails", async () => {
    setup();
    await updateBioTime(request("/api/v1/settings/biotime", "PUT", connection));
    mocks.inspect.mockRejectedValue(new Error("synthetic schema/permissions failure"));
    const response = await updateBioTime(request("/api/v1/settings/biotime", "PUT", { ...connection, host: "192.0.2.10" }));
    expect(response.status).toBe(422);
    expect(database!.prepare("SELECT host FROM biotime_connection WHERE id = 1").get()).toEqual({ host: connection.host });
  });

  it("rejects cross-origin and non-admin settings changes", async () => {
    setup();
    expect((await updateCompany(request("/api/v1/settings", "PUT", {}, "https://attacker.invalid"))).status).toBe(403);
    mocks.getPrincipal.mockRejectedValue(new AuthorizationError(403));
    expect((await getSettings()).status).toBe(403);
    expect((await updateBioTime(request("/api/v1/settings/biotime", "PUT", connection))).status).toBe(403);
  });
});
