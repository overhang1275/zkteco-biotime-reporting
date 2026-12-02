import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const directories: string[] = [];
const databases: Array<{ close: () => void }> = [];

function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "biotime-reporting-"));
  directories.push(directory);
  return directory;
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("SQLite installation database", () => {
  it("reports ready only after the required schema is migrated", async () => {
    const { isDatabaseReady, openDatabase, runMigrations } = await import("../../src/server/database/sqlite");
    const directory = temporaryDirectory();
    const filename = join(directory, "state.sqlite");

    expect(isDatabaseReady(filename)).toBe(false);
    const database = openDatabase(filename);
    databases.push(database);
    runMigrations(database, join(process.cwd(), "drizzle"));
    database.close();
    databases.pop();

    expect(isDatabaseReady(filename)).toBe(true);
  });

  it("does not report ready when migration metadata exists without the installation schema", async () => {
    const { isDatabaseReady, openDatabase } = await import("../../src/server/database/sqlite");
    const filename = join(temporaryDirectory(), "state.sqlite");
    const database = openDatabase(filename);
    databases.push(database);
    database.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
      INSERT INTO schema_migrations VALUES (1, '0001-installation.sql', 'unchecked', 0);
    `);

    expect(isDatabaseReady(filename)).toBe(false);
  });

  it("enables WAL and foreign keys on each connection", async () => {
    const { openDatabase } = await import("../../src/server/database/sqlite");
    const filename = join(temporaryDirectory(), "state.sqlite");
    const database = openDatabase(filename);
    const secondConnection = openDatabase(filename);
    databases.push(database, secondConnection);

    expect(database.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(database.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(database.pragma("busy_timeout", { simple: true })).toBe(250);
    expect(secondConnection.pragma("foreign_keys", { simple: true })).toBe(1);

    database.exec(`
      CREATE TABLE parent (id INTEGER PRIMARY KEY) STRICT;
      CREATE TABLE child (parent_id INTEGER REFERENCES parent(id)) STRICT;
    `);
    expect(() => secondConnection.prepare("INSERT INTO child (parent_id) VALUES (999)").run()).toThrow(/foreign key/i);
  });

  it("applies each SQL migration once and records its checksum", async () => {
    const { openDatabase, runMigrations } = await import("../../src/server/database/sqlite");
    const database = openDatabase(join(temporaryDirectory(), "state.sqlite"));
    databases.push(database);
    const migrations = join(process.cwd(), "drizzle");

    runMigrations(database, migrations);
    runMigrations(database, migrations);

    expect(database.prepare("SELECT version, checksum FROM schema_migrations").all()).toHaveLength(12);
    expect(database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'export_settings'").get()).toBeDefined();
    expect(database.prepare("PRAGMA table_info(report_jobs)").all()).toEqual(expect.arrayContaining([expect.objectContaining({ name: "export_settings_json" })]));
    expect(database.prepare("SELECT id, locale FROM installation").get()).toEqual({ id: 1, locale: "es-MX" });
  });

  it("rejects duplicate migration versions before applying either file", async () => {
    const { openDatabase, runMigrations } = await import("../../src/server/database/sqlite");
    const directory = temporaryDirectory();
    const database = openDatabase(join(directory, "state.sqlite"));
    databases.push(database);
    const migrations = join(directory, "migrations");
    mkdirSync(migrations);
    writeFileSync(join(migrations, "0001-first.sql"), "CREATE TABLE first_table (id INTEGER);");
    writeFileSync(join(migrations, "0001-second.sql"), "CREATE TABLE second_table (id INTEGER);");

    expect(() => runMigrations(database, migrations)).toThrow(/duplicate migration version/i);
    expect(database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%_table'").all()).toEqual([]);
  });

  it("rejects an applied migration whose source has changed", async () => {
    const { openDatabase, runMigrations } = await import("../../src/server/database/sqlite");
    const directory = temporaryDirectory();
    const database = openDatabase(join(directory, "state.sqlite"));
    databases.push(database);
    const migrations = join(directory, "migrations");
    mkdirSync(migrations);
    const migration = join(migrations, "0001-test.sql");
    writeFileSync(migration, "CREATE TABLE sample (id INTEGER PRIMARY KEY);");

    runMigrations(database, migrations);
    writeFileSync(migration, "CREATE TABLE sample (id INTEGER PRIMARY KEY, name TEXT);");

    expect(() => runMigrations(database, migrations)).toThrow(/checksum/i);
  });
});
