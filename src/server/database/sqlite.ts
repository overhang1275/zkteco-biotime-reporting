import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { supportsWALResetFix } from "./sqlite-version";

const MIGRATION_FILE = /^(\d{4})-[a-z0-9-]+\.sql$/;

export function openDatabase(filename: string): SqliteDatabase {
  const database = new Database(filename);

  try {
    database.pragma("foreign_keys = ON");
    database.pragma("busy_timeout = 250");
    if (filename !== ":memory:") database.pragma("journal_mode = WAL");
    database.pragma("synchronous = FULL");

    const { version } = database.prepare("SELECT sqlite_version() AS version").get() as { version: string };
    if (!supportsWALResetFix(version)) {
      throw new Error(`SQLite ${version} is below the required 3.51.3 minimum.`);
    }

    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

export function isDatabaseReady(filename: string): boolean {
  if (!existsSync(filename)) return false;

  let database: SqliteDatabase | undefined;
  try {
    database = new Database(filename, { readonly: true, fileMustExist: true });
    const { version: sqliteVersion } = database.prepare("SELECT sqlite_version() AS version").get() as { version: string };
    if (!supportsWALResetFix(sqliteVersion)) return false;

    const migrationTable = database
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
      .get();
    if (!migrationTable) return false;

    const { version } = database.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as {
      version: number;
    };
    if (version < 12) return false;

    return Boolean(
      database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'installation'").get(),
    ) && Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'export_settings'").get())
      && database.prepare("PRAGMA table_info(report_jobs)").all().some((column) => (column as { name: string }).name === "export_settings_json");
  } catch {
    return false;
  } finally {
    database?.close();
  }
}

export function runMigrations(database: SqliteDatabase, directory: string): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    ) STRICT;
  `);

  const migrations = readdirSync(directory)
    .flatMap((name) => {
      const match = MIGRATION_FILE.exec(name);
      return match ? [{ version: Number(match[1]), name, sql: readFileSync(join(directory, name), "utf8") }] : [];
    })
    .sort((left, right) => left.version - right.version);

  for (let index = 1; index < migrations.length; index += 1) {
    if (migrations[index - 1].version === migrations[index].version) {
      throw new Error(`Duplicate migration version ${migrations[index].version}.`);
    }
  }

  const applied = database.prepare("SELECT version, name, checksum FROM schema_migrations ORDER BY version").all() as Array<{
    version: number;
    name: string;
    checksum: string;
  }>;
  const sources = new Map(migrations.map((migration) => [migration.version, migration]));

  for (const record of applied) {
    const migration = sources.get(record.version);
    if (!migration || migration.name !== record.name) {
      throw new Error(`Applied migration ${record.version} is missing from the source directory.`);
    }
    if (record.checksum !== checksum(migration.sql)) {
      throw new Error(`Migration ${record.version} checksum does not match its applied source.`);
    }
  }

  const appliedVersions = new Set(applied.map((record) => record.version));
  for (const migration of migrations) {
    if (appliedVersions.has(migration.version)) continue;

    database.transaction(() => {
      database.exec(migration.sql);
      database
        .prepare("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)")
        .run(migration.version, migration.name, checksum(migration.sql), Date.now());
    })();
  }
}

function checksum(sql: string): string {
  return createHash("sha256").update(sql).digest("hex");
}
