import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import {
  createUser,
  findUserByLogin,
  findUserById,
  setUserActive,
  setUserPassword,
  setUserRole,
} from "../../src/server/auth/users";
import { verifyPassword } from "../../src/server/security/credentials";
import { authenticateCredentials } from "../../src/server/auth/credentials";
import { findActiveSessionUser } from "../../src/server/auth/session";

const directories: string[] = [];
const databases: Array<{ close: () => void }> = [];

function createAuthDatabase() {
  const directory = mkdtempSync(join(tmpdir(), "biotime-auth-"));
  directories.push(directory);
  const database = openDatabase(join(directory, "auth.sqlite"));
  databases.push(database);
  runMigrations(database, join(process.cwd(), "drizzle"));
  return database;
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("local users", () => {
  it("normalizes login identifiers and invalidates sessions when role or status changes", async () => {
    const database = createAuthDatabase();
    const created = await createUser(database, {
      login: "  Admin@Example.COM  ",
      displayName: "Administradora",
      password: "a-secure-passphrase-123",
      role: "admin",
    });
    await createUser(database, {
      login: "backup-admin",
      displayName: "Admin de respaldo",
      password: "another-secure-passphrase-123",
      role: "admin",
    });

    expect(findUserByLogin(database, "admin@example.com")).toMatchObject({ id: created.id, role: "admin", sessionVersion: 0 });
    expect(await setUserRole(database, created.id, "operator", 100)).toMatchObject({ role: "operator", sessionVersion: 1 });
    expect(await setUserPassword(database, created.id, "updated-secure-passphrase-456", 150)).toMatchObject({ sessionVersion: 2 });
    const updatedCredentials = database.prepare("SELECT password_hash FROM users WHERE id = ?").get(created.id) as { password_hash: string };
    await expect(verifyPassword("updated-secure-passphrase-456", updatedCredentials.password_hash)).resolves.toBe(true);
    expect(await setUserActive(database, created.id, false, 200)).toMatchObject({ active: false, sessionVersion: 3 });
    expect(findUserById(database, created.id)?.active).toBe(false);
  });

  it("does not permit removing the last active administrator", async () => {
    const database = createAuthDatabase();
    const created = await createUser(database, {
      login: "admin",
      displayName: "Admin",
      password: "a-secure-passphrase-123",
      role: "admin",
    });

    expect(() => setUserRole(database, created.id, "viewer", 100)).toThrow(/last active administrator/i);
    expect(() => setUserActive(database, created.id, false, 100)).toThrow(/last active administrator/i);
  });

  it("accepts a current session and rejects it after account revocation", async () => {
    const database = createAuthDatabase();
    const created = await createUser(database, {
      login: "admin",
      displayName: "Admin",
      password: "a-secure-passphrase-123",
      role: "operator",
    });

    expect(findActiveSessionUser(database, created.id, created.sessionVersion)?.id).toBe(created.id);
    const changedRole = setUserRole(database, created.id, "viewer", 100);
    expect(findActiveSessionUser(database, created.id, created.sessionVersion)).toBeNull();
    expect(changedRole).toMatchObject({ sessionVersion: 1 });
    const changedPassword = await setUserPassword(database, created.id, "replacement-secure-passphrase-456", 200);
    expect(changedPassword).toMatchObject({ sessionVersion: 2 });
    expect(findActiveSessionUser(database, created.id, changedRole!.sessionVersion)).toBeNull();
    setUserActive(database, created.id, false, 300);
    expect(findActiveSessionUser(database, created.id, changedPassword!.sessionVersion)).toBeNull();
  });

  it("rejects duplicate normalized login identifiers", async () => {
    const database = createAuthDatabase();
    const input = { login: "operador", displayName: "Operador", password: "a-secure-passphrase-123", role: "operator" as const };
    await createUser(database, input);
    await expect(createUser(database, { ...input, login: " OPERADOR " })).rejects.toThrow(/UNIQUE/i);
  });

  it("returns the same public failure for wrong and unknown credentials without auditing the login", async () => {
    const database = createAuthDatabase();
    const authKey = "0123456789abcdef0123456789abcdef";
    const created = await createUser(database, {
      login: "operador",
      displayName: "Operador",
      password: "a-secure-passphrase-123",
      role: "operator",
    });

    await expect(authenticateCredentials(database, "operador", "a-secure-passphrase-123", authKey, 1_000)).resolves.toMatchObject({
      id: created.id,
      role: "operator",
    });
    await expect(authenticateCredentials(database, "operador", "incorrect-passphrase", authKey, 2_000)).resolves.toBeNull();
    await expect(authenticateCredentials(database, "not-a-user", "incorrect-passphrase", authKey, 3_000)).resolves.toBeNull();

    expect(database.prepare("SELECT action, outcome FROM audit_events ORDER BY occurred_at").all()).toEqual([
      { action: "auth.login", outcome: "success" },
      { action: "auth.login", outcome: "failure" },
      { action: "auth.login", outcome: "failure" },
    ]);
    const auditData = JSON.stringify(database.prepare("SELECT * FROM audit_events").all());
    expect(auditData).not.toContain("operador");
    expect(auditData).not.toContain("incorrect-passphrase");
  });
});
