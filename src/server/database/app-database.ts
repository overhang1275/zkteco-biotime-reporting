import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { isDatabaseReady, openDatabase } from "./sqlite";

type DatabaseCache = { path: string; database: SqliteDatabase };
const globalDatabase = globalThis as typeof globalThis & { __biotimeReportingDatabase?: DatabaseCache };

export function getAppDatabase(): SqliteDatabase {
  const dataDirectory = resolve(process.env.DATA_DIR ?? "./data");
  const path = resolve(dataDirectory, "database", "reporting.sqlite");
  const cached = globalDatabase.__biotimeReportingDatabase;
  if (cached?.path === path) return cached.database;
  if (cached) throw new Error("DATA_DIR cambió con la aplicación activa; reinicia el proceso.");
  if (!existsSync(path) || !isDatabaseReady(path)) throw new Error("La base local no está lista. Ejecuta npm run db:migrate.");

  const database = openDatabase(path);
  const currentVersion = database.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (currentVersion.version < 12) {
    database.close();
    throw new Error("La base local requiere las migraciones de instalación. Ejecuta npm run db:migrate.");
  }

  globalDatabase.__biotimeReportingDatabase = { path, database };
  return database;
}
