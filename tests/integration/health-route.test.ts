import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { GET } from "../../src/app/api/v1/health/route";

const directories: string[] = [];
const originalDataDirectory = process.env.DATA_DIR;

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  if (originalDataDirectory === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDirectory;
});

describe("health route", () => {
  it("reports only readiness and waits for the migrated SQLite schema", () => {
    const directory = mkdtempSync(join(tmpdir(), "biotime-health-"));
    directories.push(directory);
    process.env.DATA_DIR = directory;

    expect(GET().status).toBe(503);
    const databasePath = join(directory, "database", "reporting.sqlite");
    mkdirSync(join(directory, "database"));
    const database = openDatabase(databasePath);
    runMigrations(database, join(process.cwd(), "drizzle"));
    database.close();

    const response = GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return expect(response.json()).resolves.toEqual({ status: "ready" });
  });
});
