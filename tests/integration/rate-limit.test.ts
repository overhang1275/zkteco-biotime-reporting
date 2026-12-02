import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { consumeRateLimit } from "../../src/server/security/rate-limit";

const directories: string[] = [];
const databases: Array<{ close: () => void }> = [];

function createDatabase() {
  const directory = mkdtempSync(join(tmpdir(), "biotime-rate-limit-"));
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

describe("SQLite rate limit", () => {
  it("atomically allows only the configured attempts in each time window", () => {
    const database = createDatabase();
    const options = { scope: "login", key: "user@example.test", hmacKey: "test-secret", limit: 2, windowMs: 60_000 };

    expect(consumeRateLimit(database, { ...options, now: 1_000 })).toBe(true);
    expect(consumeRateLimit(database, { ...options, now: 2_000 })).toBe(true);
    expect(consumeRateLimit(database, { ...options, now: 3_000 })).toBe(false);
    expect(consumeRateLimit(database, { ...options, now: 61_000 })).toBe(true);
    expect(database.prepare("SELECT key_digest FROM rate_limit_buckets").all()).not.toContain("user@example.test");
  });

  it("cleans expired buckets even when the next request uses another key", () => {
    const database = createDatabase();
    const common = { hmacKey: "test-secret", limit: 2, windowMs: 60_000 };
    consumeRateLimit(database, { ...common, scope: "login", key: "old-key", now: 1_000 });
    consumeRateLimit(database, { ...common, scope: "login", key: "new-key", now: 60_000 });

    expect(database.prepare("SELECT count(*) AS count FROM rate_limit_buckets").get()).toEqual({ count: 1 });
  });
});
