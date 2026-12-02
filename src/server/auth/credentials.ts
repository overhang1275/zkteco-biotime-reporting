import { randomBytes } from "node:crypto";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { writeAuditEvent } from "../security/audit";
import { consumeRateLimit, resetRateLimit } from "../security/rate-limit";
import { hashPassword, verifyPassword } from "../security/credentials";
import { findUserCredentialsByLogin, normalizeLogin, type UserRecord } from "./users";

const LOGIN_LIMIT = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const dummyHash = hashPassword(randomBytes(32).toString("base64url"));

export async function authenticateCredentials(
  database: SqliteDatabase,
  login: string,
  password: string,
  hmacKey: string,
  now = Date.now(),
): Promise<UserRecord | null> {
  const normalizedLogin = normalizeLogin(login);
  const validKey = Buffer.byteLength(hmacKey, "utf8") >= 32;
  const key = validKey && normalizedLogin.length >= 3 && normalizedLogin.length <= 120 ? normalizedLogin : "invalid-login";
  const rateKey = { scope: "auth.login", key, hmacKey };
  const attemptAllowed = validKey && consumeRateLimit(database, { ...rateKey, limit: LOGIN_LIMIT, windowMs: LOGIN_WINDOW_MS, now });
  const credentials = attemptAllowed ? findUserCredentialsByLogin(database, normalizedLogin) : null;
  const candidateHash = credentials?.passwordHash ?? (await dummyHash);
  const passwordMatches = await verifyPassword(password, candidateHash);
  const user = credentials?.active && passwordMatches ? credentials : null;

  if (!user) {
    writeAuditEvent(database, { action: "auth.login", outcome: "failure", now });
    return null;
  }

  resetRateLimit(database, rateKey);
  writeAuditEvent(database, { actorUserId: user.id, action: "auth.login", outcome: "success", now });
  return {
    id: user.id,
    login: user.login,
    loginNormalized: user.loginNormalized,
    displayName: user.displayName,
    role: user.role,
    active: user.active,
    sessionVersion: user.sessionVersion,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}
