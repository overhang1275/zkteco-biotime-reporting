import { randomUUID } from "node:crypto";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { hashPassword } from "../security/credentials";
import type { Role } from "./permissions";

export type UserRecord = {
  id: string;
  login: string;
  loginNormalized: string;
  displayName: string;
  role: Role;
  active: boolean;
  sessionVersion: number;
  createdAt: number;
  updatedAt: number;
};

export type UserCredentials = UserRecord & { passwordHash: string };

type UserRow = {
  id: string;
  login: string;
  login_normalized: string;
  display_name: string;
  password_hash: string;
  role: Role;
  active: number;
  session_version: number;
  created_at: number;
  updated_at: number;
};

export function normalizeLogin(login: string): string {
  return login.normalize("NFKC").trim().toLowerCase();
}

function toUser(row: UserRow): UserRecord {
  return {
    id: row.id,
    login: row.login,
    loginNormalized: row.login_normalized,
    displayName: row.display_name,
    role: row.role,
    active: row.active === 1,
    sessionVersion: row.session_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SELECT_USER = `
  SELECT id, login, login_normalized, display_name, password_hash, role,
    active, session_version, created_at, updated_at
  FROM users
`;

export function findUserById(database: SqliteDatabase, id: string): UserRecord | null {
  const row = database.prepare(`${SELECT_USER} WHERE id = ?`).get(id) as UserRow | undefined;
  return row ? toUser(row) : null;
}

export function listUsers(database: SqliteDatabase): UserRecord[] {
  const rows = database.prepare(`${SELECT_USER} ORDER BY login_normalized`).all() as UserRow[];
  return rows.map(toUser);
}

export function findUserByLogin(database: SqliteDatabase, login: string): UserRecord | null {
  const row = database.prepare(`${SELECT_USER} WHERE login_normalized = ?`).get(normalizeLogin(login)) as UserRow | undefined;
  return row ? toUser(row) : null;
}

export function findUserCredentialsByLogin(database: SqliteDatabase, login: string): UserCredentials | null {
  const row = database.prepare(`${SELECT_USER} WHERE login_normalized = ?`).get(normalizeLogin(login)) as UserRow | undefined;
  if (!row) return null;
  return { ...toUser(row), passwordHash: row.password_hash };
}

export async function createUser(
  database: SqliteDatabase,
  input: { login: string; displayName: string; password: string; role: Role },
  now = Date.now(),
): Promise<UserRecord> {
  const identity = normalizeUserIdentity(input.login, input.displayName);
  const passwordHash = await hashPassword(input.password);
  return insertUser(database, { ...identity, role: input.role, passwordHash }, now);
}

export function createUserWithPasswordHash(
  database: SqliteDatabase,
  input: { login: string; displayName: string; passwordHash: string; role: Role },
  now = Date.now(),
): UserRecord {
  return insertUser(database, { ...normalizeUserIdentity(input.login, input.displayName), role: input.role, passwordHash: input.passwordHash }, now);
}

function normalizeUserIdentity(loginInput: string, nameInput: string): { login: string; loginNormalized: string; displayName: string } {
  const login = loginInput.normalize("NFKC").trim();
  const loginNormalized = normalizeLogin(login);
  const displayName = nameInput.normalize("NFKC").trim();
  if (loginNormalized.length < 3 || loginNormalized.length > 120 || /[\p{Cc}\p{Cf}]/u.test(loginNormalized)) {
    throw new Error("El identificador debe tener entre 3 y 120 caracteres válidos.");
  }
  if (!displayName || displayName.length > 160) throw new Error("El nombre debe tener entre 1 y 160 caracteres.");
  return { login, loginNormalized, displayName };
}

function insertUser(
  database: SqliteDatabase,
  input: { login: string; loginNormalized: string; displayName: string; passwordHash: string; role: Role },
  now: number,
): UserRecord {
  if (!/^scrypt\$32768\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/.test(input.passwordHash)) {
    throw new Error("El hash de contraseña no tiene un formato válido.");
  }
  const id = randomUUID();
  database
    .prepare(`
      INSERT INTO users (id, login, login_normalized, display_name, password_hash, role, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(id, input.login, input.loginNormalized, input.displayName, input.passwordHash, input.role, now, now);
  const user = findUserById(database, id);
  if (!user) throw new Error("No se pudo crear la cuenta.");
  return user;
}

export function setUserRole(database: SqliteDatabase, id: string, role: Role, now = Date.now()): UserRecord | null {
  const current = findUserById(database, id);
  if (!current) return null;
  if (current.role !== role) {
    database.prepare("UPDATE users SET role = ?, session_version = session_version + 1, updated_at = ? WHERE id = ?").run(role, now, id);
  }
  return findUserById(database, id);
}

export function setUserActive(database: SqliteDatabase, id: string, active: boolean, now = Date.now()): UserRecord | null {
  const current = findUserById(database, id);
  if (!current) return null;
  const activeValue = active ? 1 : 0;
  if (Number(current.active) !== activeValue) {
    database
      .prepare("UPDATE users SET active = ?, session_version = session_version + 1, updated_at = ? WHERE id = ?")
      .run(activeValue, now, id);
  }
  return findUserById(database, id);
}

export async function setUserPassword(
  database: SqliteDatabase,
  id: string,
  password: string,
  now = Date.now(),
): Promise<UserRecord | null> {
  if (!findUserById(database, id)) return null;
  const passwordHash = await hashPassword(password);
  database
    .prepare("UPDATE users SET password_hash = ?, session_version = session_version + 1, updated_at = ? WHERE id = ?")
    .run(passwordHash, now, id);
  return findUserById(database, id);
}
