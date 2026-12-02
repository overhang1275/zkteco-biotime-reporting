import { createHmac } from "node:crypto";
import type { Database as SqliteDatabase } from "better-sqlite3";

type RateLimitKey = { scope: string; key: string; hmacKey: string };

function digestKey({ scope, key, hmacKey }: RateLimitKey): string {
  return createHmac("sha256", hmacKey).update(`${scope}\0${key}`).digest("hex");
}

export function consumeRateLimit(
  database: SqliteDatabase,
  input: RateLimitKey & { limit: number; windowMs: number; now?: number },
): boolean {
  if (!Number.isSafeInteger(input.limit) || input.limit < 1 || !Number.isSafeInteger(input.windowMs) || input.windowMs < 1) {
    throw new Error("El límite y la ventana deben ser enteros positivos.");
  }

  const now = input.now ?? Date.now();
  const windowStart = Math.floor(now / input.windowMs) * input.windowMs;
  const expiresAt = windowStart + input.windowMs;
  const keyDigest = digestKey(input);

  return database.transaction(() => {
    database.prepare("DELETE FROM rate_limit_buckets WHERE expires_at <= ?").run(now);
    database
      .prepare(`
        INSERT INTO rate_limit_buckets (scope, key_digest, window_start, attempts, expires_at)
        VALUES (?, ?, ?, 0, ?)
        ON CONFLICT (scope, key_digest, window_start) DO NOTHING
      `)
      .run(input.scope, keyDigest, windowStart, expiresAt);
    const result = database
      .prepare(`
        UPDATE rate_limit_buckets SET attempts = attempts + 1
        WHERE scope = ? AND key_digest = ? AND window_start = ? AND attempts < ?
      `)
      .run(input.scope, keyDigest, windowStart, input.limit);
    return result.changes === 1;
  })();
}

export function resetRateLimit(database: SqliteDatabase, input: RateLimitKey): void {
  database.prepare("DELETE FROM rate_limit_buckets WHERE scope = ? AND key_digest = ?").run(input.scope, digestKey(input));
}
