import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AdapterUser } from "next-auth/adapters";
import type { JWT } from "next-auth/jwt";
import type { User } from "next-auth";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { createUser, setUserRole } from "../../src/server/auth/users";
import { createAuthOptions } from "../../src/server/auth/options";
import { authenticateCredentials } from "../../src/server/auth/credentials";

const directories: string[] = [];
const databases: Array<{ close: () => void }> = [];

function createDatabase() {
  const directory = mkdtempSync(join(tmpdir(), "biotime-auth-options-"));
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

describe("NextAuth credentials and JWT session", () => {
  it("issues a minimal session for valid credentials and removes it after role change", async () => {
    const database = createDatabase();
    const authSecret = "0123456789abcdef0123456789abcdef";
    const created = await createUser(database, {
      login: "operador",
      displayName: "Operador",
      password: "a-secure-passphrase-123",
      role: "operator",
    });
    const options = createAuthOptions(database, authSecret);
    expect(await authenticateCredentials(database, "operador", "a-secure-passphrase-123", authSecret)).toMatchObject({ id: created.id });
    const provider = options.providers[0];
    if (!("authorize" in provider) || !provider.authorize) throw new Error("Credentials provider unavailable");

    const authorize = "options" in provider ? provider.options?.authorize : undefined;
    if (!authorize) throw new Error("Credentials authorize configuration unavailable");
    const user = await authorize({ login: "operador", password: "a-secure-passphrase-123" }, {} as never);
    expect(user).toEqual({ id: created.id, name: "Operador", role: "operator", sessionVersion: 0 });

    const jwtCallback = options.callbacks?.jwt;
    const sessionCallback = options.callbacks?.session;
    if (!jwtCallback || !sessionCallback) throw new Error("JWT callbacks unavailable");
    const token = await jwtCallback({ token: {} as JWT, user: user as User, account: null, trigger: "signIn" });
    const callbackSession = {
      session: { expires: new Date(100_000).toISOString(), user: {} },
      token,
      user: {} as AdapterUser,
    } as Parameters<typeof sessionCallback>[0];
    expect(await sessionCallback(callbackSession)).toMatchObject({ user: { id: created.id, role: "operator", sessionVersion: 0 } });

    setUserRole(database, created.id, "viewer", 200);
    expect(await sessionCallback(callbackSession)).toMatchObject({ user: undefined });
  });
});
