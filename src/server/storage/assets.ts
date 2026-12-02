import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { renameSync } from "node:fs";
import { resolve } from "node:path";
import type { Database as SqliteDatabase } from "better-sqlite3";
import sharp from "sharp";
import { writeAuditEvent } from "../security/audit";

const MAX_ASSET_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 20_000_000;
const MAX_STORAGE_BYTES = 250 * 1024 * 1024;
const ASSET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type AssetKind = "background" | "photo";
export type AssetMetadata = {
  id: string;
  kind: AssetKind;
  employeeCode: string | null;
  originalName: string;
  mimeType: "image/png" | "image/jpeg";
  sizeBytes: number;
  width: number;
  height: number;
  createdAt: number;
  archivedAt: number | null;
  references: AssetReference[];
};
export type AssetReference = "template" | "employee" | "report";

type AssetRow = {
  id: string;
  kind: AssetKind;
  employee_code: string | null;
  storage_key: string;
  original_name: string;
  mime_type: AssetMetadata["mimeType"];
  sha256: string;
  size_bytes: number;
  width: number;
  height: number;
  created_at: number;
  archived_at: number | null;
};

export class AssetInputError extends Error {}
export class AssetStorageLimitError extends Error {}
export class AssetNotFoundError extends Error {}
export class AssetArchivedError extends Error {
  constructor() { super("Restaura el recurso antes de reemplazarlo."); }
}
export class AssetInUseError extends Error {
  constructor(readonly references: AssetReference[]) {
    super(`El recurso está en uso por ${references.map(referenceLabel).join(", ")}.`);
  }
}

export async function saveAsset(
  database: SqliteDatabase,
  dataDirectory: string,
  actorId: string,
  input: { kind: AssetKind; employeeCode?: string; fileName: string; mimeType: string; bytes: Uint8Array },
  now = Date.now(),
): Promise<AssetMetadata> {
  if (input.kind === "photo" && (!input.employeeCode || !input.employeeCode.trim() || input.employeeCode.length > 128 || /[\p{Cc}\p{Cf}]/u.test(input.employeeCode))) {
    throw new AssetInputError("Indica un código de empleado válido para asociar la fotografía.");
  }
  if (input.kind === "background" && input.employeeCode !== undefined) {
    throw new AssetInputError("Un fondo no se asocia a un empleado.");
  }
  if (input.bytes.byteLength < 1 || input.bytes.byteLength > MAX_ASSET_BYTES) {
    throw new AssetInputError("La imagen supera el límite de 10 MiB o está vacía.");
  }

  const processed = await processImage(input);
  const id = randomUUID();
  const storageKey = `${id}.${processed.storedExtension}`;
  const root = resolve(dataDirectory, "assets", input.kind);
  const temporaryPath = resolve(root, `${id}.upload`);
  const storedPath = resolve(root, storageKey);
  const metadata: AssetMetadata = {
    id,
    kind: input.kind,
    employeeCode: input.kind === "photo" ? input.employeeCode!.trim() : null,
    originalName: processed.originalName,
    mimeType: processed.mimeType,
    sizeBytes: processed.bytes.byteLength,
    width: processed.width,
    height: processed.height,
    createdAt: now,
    archivedAt: null,
    references: [],
  };

  await mkdir(root, { recursive: true, mode: 0o700 });
  const directoryStat = await lstat(root);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw new Error("El directorio privado de recursos no es seguro.");
  await chmod(root, 0o700);
  await writeFile(temporaryPath, processed.bytes, { flag: "wx", mode: 0o600 });
  try {
    database.transaction(() => {
      const { total } = database.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM report_assets").get() as { total: number };
      if (total + metadata.sizeBytes > MAX_STORAGE_BYTES) throw new AssetStorageLimitError("Se alcanzó el límite local de almacenamiento de recursos.");
      renameSync(temporaryPath, storedPath);
      database.prepare(`
        INSERT INTO report_assets (id, kind, employee_code, storage_key, original_name, mime_type, sha256, size_bytes, width, height, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, metadata.kind, metadata.employeeCode, storageKey, metadata.originalName, metadata.mimeType, processed.sha256, metadata.sizeBytes, metadata.width, metadata.height, actorId, now);
      writeAuditEvent(database, { actorUserId: actorId, action: `asset.upload.${input.kind}`, outcome: "success", now });
      return metadata;
    })();
  } catch (error) {
    await rm(temporaryPath, { force: true });
    await rm(storedPath, { force: true });
    throw error;
  }
  return metadata;
}

export async function replaceAsset(
  database: SqliteDatabase,
  dataDirectory: string,
  actorId: string,
  id: string,
  input: { fileName: string; mimeType: string; bytes: Uint8Array },
  now = Date.now(),
): Promise<AssetMetadata> {
  const current = findAsset(database, id);
  if (!current) throw new AssetNotFoundError();
  const references = getAssetReferences(database, current).filter((reference) => reference !== "employee");
  if (current.archived_at !== null) throw new AssetArchivedError();
  if (references.length) throw new AssetInUseError(references);

  const processed = await processImage({ ...input, kind: current.kind });
  const storageKey = `${id}-${randomUUID()}.${processed.storedExtension}`;
  const root = resolve(dataDirectory, "assets", current.kind);
  const temporaryPath = resolve(root, `${id}-${randomUUID()}.upload`);
  const storedPath = resolve(root, storageKey);
  const directoryStat = await lstat(root).catch(() => null);
  if (!directoryStat?.isDirectory() || directoryStat.isSymbolicLink()) throw new Error("El directorio privado de recursos no es seguro.");
  await writeFile(temporaryPath, processed.bytes, { flag: "wx", mode: 0o600 });
  let oldStorageKey = current.storage_key;
  let replaced: AssetRow;
  try {
    replaced = database.transaction(() => {
      const latest = findAsset(database, id);
      if (!latest) throw new AssetNotFoundError();
      const latestReferences = getAssetReferences(database, latest).filter((reference) => reference !== "employee");
      if (latest.archived_at !== null) throw new AssetArchivedError();
      if (latestReferences.length) throw new AssetInUseError(latestReferences);
      const { total } = database.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM report_assets").get() as { total: number };
      if (total - latest.size_bytes + processed.bytes.byteLength > MAX_STORAGE_BYTES) {
        throw new AssetStorageLimitError("Se alcanzó el límite local de almacenamiento de recursos.");
      }
      renameSync(temporaryPath, storedPath);
      oldStorageKey = latest.storage_key;
      database.prepare(`
        UPDATE report_assets SET storage_key = ?, original_name = ?, mime_type = ?, sha256 = ?, size_bytes = ?, width = ?, height = ?
        WHERE id = ?
      `).run(storageKey, processed.originalName, processed.mimeType, processed.sha256, processed.bytes.byteLength, processed.width, processed.height, id);
      writeAuditEvent(database, { actorUserId: actorId, action: `asset.replace.${current.kind}`, outcome: "success", now });
      return database.prepare(`
        SELECT id, kind, employee_code, storage_key, original_name, mime_type, sha256, size_bytes, width, height, created_at, archived_at
        FROM report_assets WHERE id = ?
      `).get(id) as AssetRow;
    })();
  } catch (error) {
    await rm(temporaryPath, { force: true });
    await rm(storedPath, { force: true });
    throw error;
  }
  await rm(resolve(root, oldStorageKey), { force: true }).catch(() => console.error("asset_orphan_cleanup_failed", { assetId: id }));
  return { ...toMetadata(replaced), references: getAssetReferences(database, replaced) };
}

export function archiveAsset(database: SqliteDatabase, actorId: string, id: string, archived: boolean, now = Date.now()): AssetMetadata {
  return database.transaction(() => {
    const row = findAsset(database, id);
    if (!row) throw new AssetNotFoundError();
    const archivedAt = archived ? (row.archived_at ?? now) : null;
    if (archivedAt !== row.archived_at) {
      database.prepare("UPDATE report_assets SET archived_at = ? WHERE id = ?").run(archivedAt, id);
      writeAuditEvent(database, { actorUserId: actorId, action: archived ? "asset.archived" : "asset.restored", outcome: "success", now });
    }
    return { ...toMetadata({ ...row, archived_at: archivedAt }), references: getAssetReferences(database, { ...row, archived_at: archivedAt }) };
  })();
}

export async function deleteAsset(database: SqliteDatabase, dataDirectory: string, actorId: string, id: string): Promise<void> {
  const row = database.transaction(() => {
    const asset = findAsset(database, id);
    if (!asset) throw new AssetNotFoundError();
    const references = getAssetReferences(database, asset);
    if (references.length) throw new AssetInUseError(references);
    database.prepare("DELETE FROM report_assets WHERE id = ?").run(id);
    writeAuditEvent(database, { actorUserId: actorId, action: `asset.delete.${asset.kind}`, outcome: "success" });
    return asset;
  })();
  await rm(resolve(dataDirectory, "assets", row.kind, row.storage_key), { force: true }).catch(() => console.error("asset_orphan_cleanup_failed", { assetId: id }));
}

export function listAssets(database: SqliteDatabase, input: { includeArchived?: boolean } = {}): AssetMetadata[] {
  const rows = database.prepare(`
    SELECT id, kind, employee_code, storage_key, original_name, mime_type, sha256, size_bytes, width, height, created_at, archived_at
    FROM report_assets ${input.includeArchived ? "" : "WHERE archived_at IS NULL"} ORDER BY created_at DESC, id DESC LIMIT 500
  `).all() as AssetRow[];
  return rows.map((row) => ({ ...toMetadata(row), references: getAssetReferences(database, row) }));
}

export async function readAsset(
  database: SqliteDatabase,
  dataDirectory: string,
  id: string,
): Promise<{ metadata: AssetMetadata; bytes: Uint8Array } | null> {
  if (!ASSET_ID.test(id)) return null;
  const row = database.prepare(`
    SELECT id, kind, employee_code, storage_key, original_name, mime_type, sha256, size_bytes, width, height, created_at, archived_at
    FROM report_assets WHERE id = ?
  `).get(id) as AssetRow | undefined;
  const extension = row?.mime_type === "image/png" ? "png" : "jpg";
  if (!row || !new RegExp(`^${row.id}(?:-[0-9a-f-]{36})?\\.${extension}$`).test(row.storage_key)) return null;
  const root = resolve(dataDirectory, "assets", row.kind);
  const rootStat = await lstat(root).catch(() => null);
  if (!rootStat?.isDirectory() || rootStat.isSymbolicLink()) return null;
  const path = resolve(root, row.storage_key);
  const stat = await lstat(path).catch(() => null);
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.size !== row.size_bytes) return null;
  const bytes = await readFile(path);
  if (createHash("sha256").update(bytes).digest("hex") !== row.sha256) return null;
  return { metadata: toMetadata(row), bytes };
}

export async function readEmployeePhoto(
  database: SqliteDatabase,
  dataDirectory: string,
  employeeCode: string,
): Promise<{ metadata: AssetMetadata; bytes: Uint8Array } | null> {
  const row = database.prepare(`
    SELECT id FROM report_assets WHERE kind = 'photo' AND employee_code = ? AND archived_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1
  `).get(employeeCode) as { id: string } | undefined;
  return row ? readAsset(database, dataDirectory, row.id) : null;
}

export function isAssetId(value: string): boolean {
  return ASSET_ID.test(value);
}

function toMetadata(row: AssetRow): AssetMetadata {
  return {
    id: row.id,
    kind: row.kind,
    employeeCode: row.employee_code,
    originalName: row.original_name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    width: row.width,
    height: row.height,
    createdAt: row.created_at,
    archivedAt: row.archived_at,
    references: [],
  };
}

function findAsset(database: SqliteDatabase, id: string): AssetRow | undefined {
  if (!ASSET_ID.test(id)) return undefined;
  return database.prepare(`
    SELECT id, kind, employee_code, storage_key, original_name, mime_type, sha256, size_bytes, width, height, created_at, archived_at
    FROM report_assets WHERE id = ?
  `).get(id) as AssetRow | undefined;
}

function getAssetReferences(database: SqliteDatabase, row: AssetRow): AssetReference[] {
  const references: AssetReference[] = [];
  if (row.kind === "background") {
    const templateUse = database.prepare(`
    SELECT EXISTS (
      SELECT 1 FROM report_templates WHERE json_extract(config_json, '$.backgroundAssetId') = ?
      UNION ALL
      SELECT 1 FROM report_template_versions WHERE json_extract(definition_json, '$.backgroundAssetId') = ?
    ) AS used
    `).get(row.id, row.id) as { used: number };
    if (templateUse.used) references.push("template");
  }
  if (row.kind === "photo" && row.archived_at === null && row.employee_code !== null) {
    const activePhoto = database.prepare(`
      SELECT id FROM report_assets WHERE kind = 'photo' AND employee_code = ? AND archived_at IS NULL
      ORDER BY created_at DESC, id DESC LIMIT 1
    `).get(row.employee_code) as { id: string } | undefined;
    if (activePhoto?.id === row.id) references.push("employee");
  }
  const jobUse = database.prepare("SELECT EXISTS (SELECT 1 FROM report_job_assets WHERE asset_id = ?) AS used").get(row.id) as { used: number };
  if (jobUse.used) references.push("report");
  return references;
}

function referenceLabel(reference: AssetReference): string {
  return { template: "una plantilla o una revisión guardada", employee: "el reporte de este empleado", report: "un reporte guardado" }[reference];
}

async function processImage(input: { kind: AssetKind; fileName: string; mimeType: string; bytes: Uint8Array }): Promise<{
  bytes: Buffer; mimeType: AssetMetadata["mimeType"]; storedExtension: "png" | "jpg";
  originalName: string; sha256: string; width: number; height: number;
}> {
  if (input.bytes.byteLength < 1 || input.bytes.byteLength > MAX_ASSET_BYTES) {
    throw new AssetInputError("La imagen supera el límite de 10 MiB o está vacía.");
  }
  const source = Buffer.from(input.bytes);
  const signature = detectImageFormat(source);
  const expectedMime = signature === "png" ? "image/png" : signature === "jpeg" ? "image/jpeg" : null;
  if (!expectedMime || input.mimeType !== expectedMime || extension(input.fileName) !== expectedMime) {
    throw new AssetInputError("El contenido debe ser un archivo PNG o JPEG válido y coincidir con su extensión.");
  }

  let bytes: Buffer;
  let width: number;
  let height: number;
  try {
    const sourceImage = sharp(source, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "warning", sequentialRead: true });
    const metadata = await sourceImage.metadata();
    if (metadata.format !== signature || metadata.pages && metadata.pages !== 1 || !metadata.width || !metadata.height || metadata.width * metadata.height > MAX_IMAGE_PIXELS) {
      throw new AssetInputError("La imagen tiene dimensiones o contenido no admitidos.");
    }
    const pipeline = sourceImage.rotate();
    const encoded = signature === "png"
      ? input.kind === "background" && metadata.depth === "ushort"
        ? pipeline.toColourspace("rgb16").png({ compressionLevel: 9 })
        : pipeline.png({ compressionLevel: 9 })
      : input.kind === "photo"
        ? pipeline.jpeg({ quality: 90, mozjpeg: true })
        : pipeline.jpeg({ quality: 100, chromaSubsampling: "4:4:4", mozjpeg: true });
    const result = await encoded.toBuffer({ resolveWithObject: true });
    bytes = result.data;
    width = result.info.width;
    height = result.info.height;
  } catch (error) {
    if (error instanceof AssetInputError) throw error;
    throw new AssetInputError("No se pudo decodificar la imagen PNG o JPEG.");
  }
  if (bytes.byteLength > MAX_ASSET_BYTES || width * height > MAX_IMAGE_PIXELS) {
    throw new AssetInputError("La imagen procesada supera los límites permitidos.");
  }
  return {
    bytes,
    mimeType: signature === "png" ? "image/png" : "image/jpeg",
    storedExtension: signature === "png" ? "png" : "jpg",
    originalName: safeFileName(input.fileName),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    width,
    height,
  };
}

function extension(fileName: string): string | null {
  const extension = fileName.slice(fileName.lastIndexOf(".")).toLowerCase();
  return extension === ".png" ? "image/png" : extension === ".jpg" || extension === ".jpeg" ? "image/jpeg" : null;
}

function safeFileName(fileName: string): string {
  const name = fileName.split(/[\\/]/).at(-1)?.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 120);
  return name || "imagen";
}

function detectImageFormat(bytes: Uint8Array): "png" | "jpeg" | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).every((byte, index) => byte === [137, 80, 78, 71, 13, 10, 26, 10][index])) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  return null;
}
