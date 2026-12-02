import { createHash } from "node:crypto";
import { chmod, copyFile, lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import Database from "better-sqlite3";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { z } from "zod";
import { decryptSecret, type EncryptedSecret } from "../security/encryption";

const FORMAT_VERSION = 1;
const DATABASE_FILE = "database/reporting.sqlite";
const ASSET_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?:-[0-9a-f-]{36})?\.(?:png|jpg)$/i;
const REPORT_KEY = /^[0-9a-f-]{36}-[1-5]\.(?:pdf|xlsx|csv|json)$/i;
const manifestSchema = z.object({
  formatVersion: z.literal(FORMAT_VERSION),
  applicationVersion: z.string().min(1),
  schemaVersion: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  includesReports: z.boolean(),
  files: z.array(z.object({ path: z.string().min(1), size: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).min(1),
}).strict();

export type BackupManifest = z.infer<typeof manifestSchema>;
type BackupOptions = { sourceDataDirectory: string; outputDirectory: string; encryptionKey?: Buffer; includeReports?: boolean; now?: number };
type RestoreOptions = { backupDirectory: string; destinationDataDirectory: string; encryptionKey?: Buffer };
type AssetRow = { id: string; kind: string; storage_key: string; sha256: string; size_bytes: number };
type ReportFileRow = { storage_key: string; sha256: string; byte_size: number };
const require = createRequire(import.meta.url);
const applicationVersion = (require("../../../package.json") as { version: string }).version;

export async function createBackup(options: BackupOptions): Promise<BackupManifest> {
  const sourceRoot = resolve(options.sourceDataDirectory);
  const outputRoot = resolve(options.outputDirectory);
  if (isWithin(sourceRoot, outputRoot)) throw new Error("El respaldo debe guardarse fuera de DATA_DIR.");
  const sourceDatabasePath = join(sourceRoot, DATABASE_FILE);
  await assertRegularFile(sourceDatabasePath);
  await mkdir(dirname(outputRoot), { recursive: true, mode: 0o700 });
  await mkdir(outputRoot, { mode: 0o700 });
  const createdAt = new Date(options.now ?? Date.now()).toISOString();
  let database: SqliteDatabase | undefined;

  try {
    await mkdir(join(outputRoot, "database"), { mode: 0o700 });
    const source = new Database(sourceDatabasePath, { readonly: true, fileMustExist: true });
    try {
      await source.backup(join(outputRoot, DATABASE_FILE));
    } finally {
      source.close();
    }
    await chmod(join(outputRoot, DATABASE_FILE), 0o600);
    database = new Database(join(outputRoot, DATABASE_FILE));
    database.pragma("foreign_keys = ON");
    validateDatabase(database);
    verifyEncryptionKey(database, options.encryptionKey);

    const includeReports = options.includeReports ?? false;
    if (includeReports) assertNoActiveReports(database);
    sanitizeBackupCopy(database, Date.parse(createdAt), includeReports);
    database.close();
    database = undefined;

    const manifestFiles = [{ path: DATABASE_FILE, ...(await hashFile(join(outputRoot, DATABASE_FILE))) }];
    const snapshot = new Database(join(outputRoot, DATABASE_FILE), { readonly: true, fileMustExist: true });
    try {
      const assets = snapshot.prepare("SELECT id, kind, storage_key, sha256, size_bytes FROM report_assets ORDER BY id").all() as AssetRow[];
      for (const asset of assets) {
        const path = assetPath(asset);
        manifestFiles.push(await copyManagedFile(
          join(sourceRoot, path), join(outputRoot, path), path, asset.size_bytes, asset.sha256,
        ));
      }
      if (includeReports) {
        const reports = snapshot.prepare("SELECT storage_key, sha256, byte_size FROM report_files ORDER BY storage_key").all() as ReportFileRow[];
        for (const report of reports) {
          if (!REPORT_KEY.test(report.storage_key)) throw new Error("La instalación contiene una ruta de reporte no válida.");
          const path = `reports/${report.storage_key}`;
          manifestFiles.push(await copyManagedFile(join(sourceRoot, path), join(outputRoot, path), path, report.byte_size, report.sha256));
        }
      }
      validateDatabase(snapshot);
    } finally {
      snapshot.close();
    }

    const manifest = manifestSchema.parse({
      formatVersion: FORMAT_VERSION,
      applicationVersion,
      schemaVersion: getSchemaVersion(join(outputRoot, DATABASE_FILE)),
      createdAt,
      includesReports: includeReports,
      files: manifestFiles.sort((left, right) => left.path.localeCompare(right.path)),
    });
    await writeFile(join(outputRoot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    return manifest;
  } catch (error) {
    database?.close();
    await rm(outputRoot, { recursive: true, force: true });
    throw error;
  }
}

export async function restoreBackup(options: RestoreOptions): Promise<BackupManifest> {
  const backupRoot = resolve(options.backupDirectory);
  const destinationRoot = resolve(options.destinationDataDirectory);
  if (isWithin(backupRoot, destinationRoot) || isWithin(destinationRoot, backupRoot)) {
    throw new Error("El respaldo y el destino deben ser directorios independientes.");
  }
  await assertDirectory(backupRoot);
  const manifestPath = join(backupRoot, "manifest.json");
  await assertRegularFile(manifestPath);
  const manifest = manifestSchema.parse(JSON.parse(await readFile(manifestPath, "utf8")) as unknown);
  if (manifest.applicationVersion !== applicationVersion) throw new Error("La versión de la aplicación no coincide con el respaldo.");
  if (manifest.files.filter(({ path }) => path === DATABASE_FILE).length !== 1) throw new Error("El manifiesto no contiene una base SQLite única.");
  if (!manifest.includesReports && manifest.files.some(({ path }) => path.startsWith("reports/"))) {
    throw new Error("El manifiesto declara que excluye reportes, pero contiene archivos de reportes.");
  }
  const filePaths = new Set<string>();
  for (const file of manifest.files) {
    validateManifestPath(file.path, manifest.includesReports);
    if (filePaths.has(file.path)) throw new Error("El manifiesto contiene rutas duplicadas.");
    filePaths.add(file.path);
    await assertSafeBackupFile(backupRoot, file.path);
    const actual = await hashFile(join(backupRoot, file.path));
    if (actual.size !== file.size || actual.sha256 !== file.sha256) throw new Error("El respaldo está dañado o fue modificado.");
  }

  const parent = dirname(destinationRoot);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  await mkdir(destinationRoot, { mode: 0o700 });
  let database: SqliteDatabase | undefined;
  try {
    for (const file of manifest.files) {
      const destination = join(destinationRoot, file.path);
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      await copyFile(join(backupRoot, file.path), destination);
      await chmod(destination, 0o600);
    }
    database = new Database(join(destinationRoot, DATABASE_FILE));
    database.pragma("foreign_keys = ON");
    validateDatabase(database);
    if (getSchemaVersion(join(destinationRoot, DATABASE_FILE)) !== manifest.schemaVersion) {
      throw new Error("La versión del esquema SQLite no coincide con el manifiesto.");
    }
    verifyEncryptionKey(database, options.encryptionKey);
    await validateManagedFiles(database, destinationRoot, manifest.includesReports, filePaths);
    database.close();
    database = undefined;
    return manifest;
  } catch (error) {
    database?.close();
    await rm(destinationRoot, { recursive: true, force: true });
    throw error;
  }
}

function sanitizeBackupCopy(database: SqliteDatabase, now: number, includeReports: boolean): void {
  database.transaction(() => {
    database.prepare("DELETE FROM setup_tickets").run();
    database.prepare("DELETE FROM rate_limit_buckets").run();
    database.prepare("UPDATE api_tokens SET revoked_at = COALESCE(revoked_at, ?)").run(now);
    database.prepare("UPDATE users SET session_version = session_version + 1").run();
    if (!includeReports) {
      database.prepare("UPDATE report_jobs SET retry_of = NULL").run();
      database.prepare("DELETE FROM report_jobs").run();
      database.prepare("DELETE FROM attendance_snapshots").run();
    }
  }).immediate();
}

function assertNoActiveReports(database: SqliteDatabase): void {
  const active = database.prepare("SELECT count(*) AS count FROM report_jobs WHERE state IN ('running', 'cancel_requested')").get() as { count: number };
  if (active.count) throw new Error("Detén el worker y espera a que no haya reportes en proceso antes de incluir reportes.");
}

function validateDatabase(database: SqliteDatabase): void {
  const integrity = database.pragma("integrity_check") as Array<{ integrity_check: string }>;
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") throw new Error("La comprobación de integridad de SQLite falló.");
  const foreignKeys = database.pragma("foreign_key_check") as unknown[];
  if (foreignKeys.length) throw new Error("La comprobación de llaves foráneas de SQLite falló.");
}

function verifyEncryptionKey(database: SqliteDatabase, key?: Buffer): void {
  const row = database.prepare("SELECT password_encrypted_json FROM biotime_connection WHERE id = 1").get() as { password_encrypted_json: string } | undefined;
  if (!row) return;
  if (!key) throw new Error("Proporciona CREDENTIAL_ENCRYPTION_KEY para respaldar o restaurar las credenciales de BioTime.");
  try {
    decryptSecret(JSON.parse(row.password_encrypted_json) as EncryptedSecret, key);
  } catch {
    throw new Error("CREDENTIAL_ENCRYPTION_KEY no puede descifrar la conexión guardada.");
  }
}

function assetPath(asset: AssetRow): string {
  if ((asset.kind !== "photo" && asset.kind !== "background") || !ASSET_KEY.test(asset.storage_key) || basename(asset.storage_key) !== asset.storage_key) {
    throw new Error("La instalación contiene una ruta de recurso no válida.");
  }
  return `assets/${asset.kind}/${asset.storage_key}`;
}

async function copyManagedFile(source: string, destination: string, manifestPath: string, expectedSize: number, expectedHash: string): Promise<BackupManifest["files"][number]> {
  const sourceStat = await assertRegularFile(source);
  if (sourceStat.size !== expectedSize) throw new Error("Un recurso administrado no coincide con su tamaño registrado.");
  const sourceHash = await hashFile(source);
  if (sourceHash.sha256 !== expectedHash) throw new Error("Un recurso administrado no coincide con su checksum registrado.");
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  await copyFile(source, destination);
  await chmod(destination, 0o600);
  return { path: manifestPath, size: sourceStat.size, sha256: sourceHash.sha256 };
}

async function validateManagedFiles(database: SqliteDatabase, dataDirectory: string, includeReports: boolean, manifestPaths: Set<string>): Promise<void> {
  const assets = database.prepare("SELECT id, kind, storage_key, sha256, size_bytes FROM report_assets").all() as AssetRow[];
  for (const asset of assets) {
    const path = assetPath(asset);
    if (!manifestPaths.has(path)) throw new Error("Falta un recurso registrado en el manifiesto.");
    const actual = await hashFile(join(dataDirectory, path));
    if (actual.size !== asset.size_bytes || actual.sha256 !== asset.sha256) throw new Error("Un recurso restaurado no coincide con SQLite.");
  }
  const reports = database.prepare("SELECT storage_key, sha256, byte_size FROM report_files").all() as ReportFileRow[];
  if (!includeReports && reports.length) throw new Error("El respaldo excluido todavía contiene archivos de reporte.");
  for (const report of reports) {
    if (!REPORT_KEY.test(report.storage_key)) throw new Error("SQLite contiene una ruta de reporte no válida.");
    const path = `reports/${report.storage_key}`;
    if (!manifestPaths.has(path)) throw new Error("Falta un reporte registrado en el manifiesto.");
    const actual = await hashFile(join(dataDirectory, path));
    if (actual.size !== report.byte_size || actual.sha256 !== report.sha256) throw new Error("Un reporte restaurado no coincide con SQLite.");
  }
}

function validateManifestPath(path: string, includeReports: boolean): void {
  if (path === DATABASE_FILE) return;
  if (path.startsWith("assets/")) {
    const parts = path.split("/");
    if (parts.length === 3 && ["background", "photo"].includes(parts[1]) && ASSET_KEY.test(parts[2]) && basename(parts[2]) === parts[2]) return;
  }
  if (includeReports && path.startsWith("reports/") && REPORT_KEY.test(path.slice("reports/".length))) return;
  if (isAbsolute(path) || path.split(/[\\/]/).includes("..")) throw new Error("El manifiesto contiene una ruta insegura.");
  throw new Error("El manifiesto contiene un tipo de archivo no permitido.");
}

async function assertDirectory(path: string): Promise<void> {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("El directorio del respaldo no es seguro.");
}

async function assertSafeBackupFile(root: string, path: string): Promise<void> {
  const parts = path.split("/");
  let current = root;
  for (let index = 0; index < parts.length; index += 1) {
    current = join(current, parts[index]);
    const stat = await lstat(current);
    if (stat.isSymbolicLink() || (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())) {
      throw new Error("El respaldo contiene una ruta de archivo no segura.");
    }
  }
}

async function assertRegularFile(path: string) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("El archivo del respaldo no es seguro.");
  return stat;
}

async function hashFile(path: string): Promise<{ size: number; sha256: string }> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    size += chunk.length;
    hash.update(chunk);
  }
  return { size, sha256: hash.digest("hex") };
}

function getSchemaVersion(path: string): number {
  const database = new Database(path, { readonly: true, fileMustExist: true });
  try {
    return (database.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number }).version;
  } finally {
    database.close();
  }
}

function isWithin(parent: string, candidate: string): boolean {
  const path = relative(parent, candidate);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}
