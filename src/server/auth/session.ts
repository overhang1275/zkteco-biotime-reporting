import type { Database as SqliteDatabase } from "better-sqlite3";
import { getServerSession } from "next-auth/next";
import type { Session } from "next-auth";
import { hasPermission, type Permission, type Role } from "./permissions";
import { findUserById, type UserRecord } from "./users";

export type ActivePrincipal = { id: string; name: string; role: Role; sessionVersion: number };

export class AuthorizationError extends Error {
  constructor(readonly status: 401 | 403) {
    super(status === 401 ? "Inicia sesión para continuar." : "No tienes permiso para realizar esta acción.");
  }
}

export function findActiveSessionUser(database: SqliteDatabase, id: string, sessionVersion: number): UserRecord | null {
  const user = findUserById(database, id);
  return user?.active && user.sessionVersion === sessionVersion ? user : null;
}

export function requirePermission(session: Session | null, permission: Permission): ActivePrincipal {
  const user = session?.user;
  if (!user?.id || !user.role || !Number.isSafeInteger(user.sessionVersion)) throw new AuthorizationError(401);
  if (!hasPermission(user.role, permission)) throw new AuthorizationError(403);
  return { id: user.id, name: user.name ?? "", role: user.role, sessionVersion: user.sessionVersion };
}

export async function getActivePrincipal(permission: Permission): Promise<ActivePrincipal> {
  const { getAuthOptions } = await import("./options");
  return requirePermission(await getServerSession(getAuthOptions()), permission);
}
