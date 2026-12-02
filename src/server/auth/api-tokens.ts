import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { z } from "zod";
import { apiTokenScopes, type ApiTokenPrincipal, type ApiTokenRecord } from "../../lib/api-token-contract";

export { apiTokenScopes, type ApiTokenPrincipal, type ApiTokenRecord, type ApiTokenScope } from "../../lib/api-token-contract";
const scopesSchema = z.array(z.enum(apiTokenScopes)).min(1).max(apiTokenScopes.length)
  .refine((scopes) => new Set(scopes).size === scopes.length, "Los permisos no deben repetirse.");
const createTokenSchema = z.object({
  label: z.string().trim().min(1).max(120).refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value)),
  scopes: scopesSchema,
  expiresAt: z.number().int().positive().nullable(),
}).strict();

export function createApiToken(
  database: SqliteDatabase,
  createdBy: string,
  rawInput: unknown,
  now = Date.now(),
): ApiTokenRecord & { token: string } {
  const input = createTokenSchema.parse(rawInput);
  if (input.expiresAt !== null && input.expiresAt <= now) throw new Error("La fecha de expiración debe ser futura.");
  const id = randomUUID();
  const token = `btr_${randomBytes(32).toString("base64url")}`;
  const publicPrefix = token.slice(0, 12);
  database.prepare(`
    INSERT INTO api_tokens (id, label, public_prefix, secret_digest, scopes_json, created_by, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, input.label, publicPrefix, digest(token), JSON.stringify(input.scopes), createdBy, now, input.expiresAt);
  return { id, label: input.label, publicPrefix, scopes: input.scopes, createdAt: now, expiresAt: input.expiresAt, revokedAt: null, token };
}

export function authenticateApiToken(database: SqliteDatabase, token: string, now = Date.now()): ApiTokenPrincipal | null {
  if (!/^btr_[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const row = database.prepare(`
    SELECT id, scopes_json FROM api_tokens
    WHERE secret_digest = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
  `).get(digest(token), now) as { id: string; scopes_json: string } | undefined;
  if (!row) return null;
  const scopes = scopesSchema.safeParse(JSON.parse(row.scopes_json));
  return scopes.success ? { kind: "integration", id: row.id, scopes: scopes.data } : null;
}

export function listApiTokens(database: SqliteDatabase): ApiTokenRecord[] {
  const rows = database.prepare(`
    SELECT id, label, public_prefix, scopes_json, created_at, expires_at, revoked_at
    FROM api_tokens ORDER BY created_at DESC, id DESC
  `).all() as Array<{
    id: string; label: string; public_prefix: string; scopes_json: string; created_at: number;
    expires_at: number | null; revoked_at: number | null;
  }>;
  return rows.flatMap((row) => {
    const scopes = scopesSchema.safeParse(JSON.parse(row.scopes_json));
    return scopes.success ? [{
      id: row.id,
      label: row.label,
      publicPrefix: row.public_prefix,
      scopes: scopes.data,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
    }] : [];
  });
}

export function revokeApiToken(database: SqliteDatabase, id: string, now = Date.now()): boolean {
  return database.prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(now, id).changes === 1;
}

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
