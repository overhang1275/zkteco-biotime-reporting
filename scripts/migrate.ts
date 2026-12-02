import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { openDatabase, runMigrations } from "../src/server/database/sqlite.js";

const dataDirectory = resolve(process.env.DATA_DIR ?? "./data");
const databasePath = resolve(dataDirectory, "database", "reporting.sqlite");
mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });

const database = openDatabase(databasePath);
try {
  runMigrations(database, resolve("drizzle"));
  console.info("SQLite schema is ready.");
} finally {
  database.close();
}
