import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "better-sqlite3";
import { createUser } from "../../src/server/auth/users";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { authenticateApiToken, createApiToken, revokeApiToken } from "../../src/server/auth/api-tokens";

let database: Database | undefined;

afterEach(() => {
  database?.close();
  database = undefined;
});

describe("machine API credentials", () => {
  it("returns a token once, authenticates its scopes, and rejects it after revocation", async () => {
    database = openDatabase(":memory:");
    runMigrations(database, "drizzle");
    const admin = await createUser(database, {
      login: "admin-token-test", displayName: "Admin sintético", password: "synthetic-password-for-tests", role: "admin",
    });
    const created = createApiToken(database, admin.id, {
      label: "Integración de pruebas",
      scopes: ["departments:read", "attendance:read"],
      expiresAt: 20_000,
    }, 10_000);

    expect(created.token).toMatch(/^btr_[A-Za-z0-9_-]{43}$/);
    expect(authenticateApiToken(database, created.token, 11_000)).toMatchObject({
      id: created.id,
      scopes: ["departments:read", "attendance:read"],
    });
    expect(authenticateApiToken(database, created.token, 20_000)).toBeNull();
    expect(revokeApiToken(database, created.id, 12_000)).toBe(true);
    expect(authenticateApiToken(database, created.token, 13_000)).toBeNull();
    expect(database.prepare("SELECT secret_digest FROM api_tokens").get()).not.toEqual({ secret_digest: created.token });
  });
});
