import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { defaultPdfTemplate, pdfTemplateSchema } from "../../src/lib/pdf-template";
import { savePdfTemplate } from "../../src/server/reporting/templates";
import { readAsset, readEmployeePhoto, replaceAsset, saveAsset } from "../../src/server/storage/assets";

const directories: string[] = [];
const databases: Array<{ close: () => void }> = [];
const background = new Uint8Array(readFileSync("tests/fixtures/pdf/background-16bit.png"));
const photo = new Uint8Array(readFileSync("tests/fixtures/pdf/photo-synthetic.jpg"));

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "biotime-assets-"));
  directories.push(directory);
  const database = openDatabase(join(directory, "app.sqlite"));
  databases.push(database);
  runMigrations(database, join(process.cwd(), "drizzle"));
  const admin = createUserWithPasswordHash(database, {
    login: "admin",
    displayName: "Administrador sintético",
    passwordHash: "scrypt$32768$8$1$YWJj$ZGVm",
    role: "admin",
  });
  return { database, directory, admin };
}

describe("private image assets", () => {
  it("stores an orientation-corrected photo without EXIF and resolves it by textual employee code", async () => {
    const { database, directory, admin } = setup();
    const withExif = new Uint8Array(await sharp(photo).withExif({ IFD0: { Artist: "Synthetic test person" } }).withMetadata({ orientation: 6 }).jpeg().toBuffer());
    const saved = await saveAsset(database, directory, admin.id, {
      kind: "photo",
      employeeCode: "0007",
      fileName: "synthetic.jpg",
      mimeType: "image/jpeg",
      bytes: withExif,
    });

    expect(saved).toMatchObject({ kind: "photo", employeeCode: "0007", mimeType: "image/jpeg", width: 48, height: 32 });
    const resolved = await readEmployeePhoto(database, directory, "0007");
    expect(resolved?.metadata.id).toBe(saved.id);
    expect((await sharp(resolved!.bytes).metadata()).exif).toBeUndefined();
  });

  it("does not make an older duplicate photo current when its file is replaced", async () => {
    const { database, directory, admin } = setup();
    const older = await saveAsset(database, directory, admin.id, {
      kind: "photo", employeeCode: "0007", fileName: "older.jpg", mimeType: "image/jpeg", bytes: photo,
    }, 1_000);
    const current = await saveAsset(database, directory, admin.id, {
      kind: "photo", employeeCode: "0007", fileName: "current.jpg", mimeType: "image/jpeg", bytes: photo,
    }, 2_000);

    await replaceAsset(database, directory, admin.id, older.id, {
      fileName: "older-replaced.jpg", mimeType: "image/jpeg", bytes: photo,
    }, 3_000);

    expect((await readEmployeePhoto(database, directory, "0007"))?.metadata.id).toBe(current.id);
    expect((await readAsset(database, directory, older.id))?.metadata.createdAt).toBe(1_000);
  });

  it("stores a decoded PNG background and returns its private bytes by asset ID", async () => {
    const { database, directory, admin } = setup();
    const saved = await saveAsset(database, directory, admin.id, {
      kind: "background",
      fileName: "background.png",
      mimeType: "image/png",
      bytes: background,
    });
    const resolved = await readAsset(database, directory, saved.id);
    const stored = join(directory, "assets", "background", `${saved.id}.png`);

    expect(saved).toMatchObject({ kind: "background", width: 32, height: 32 });
    expect(resolved?.metadata.id).toBe(saved.id);
    expect(await sharp(resolved!.bytes).metadata()).toMatchObject({ format: "png", depth: "ushort" });
    expect(statSync(stored).mode & 0o777).toBe(0o600);

    const definition = structuredClone(defaultPdfTemplate);
    definition.backgroundAssetId = saved.id;
    expect(savePdfTemplate(database, admin.id, 0, definition).definition.backgroundAssetId).toBe(saved.id);

    const tampered = readFileSync(stored);
    tampered[tampered.length - 5] ^= 0xff;
    writeFileSync(stored, tampered);
    expect(await readAsset(database, directory, saved.id)).toBeNull();
  });

  it("rejects a MIME mismatch and corrupt image bytes before writing metadata", async () => {
    const { database, directory, admin } = setup();

    await expect(saveAsset(database, directory, admin.id, {
      kind: "background",
      fileName: "image.jpg",
      mimeType: "image/jpeg",
      bytes: background,
    })).rejects.toThrow(/contenido|formato|imagen/i);
    await expect(saveAsset(database, directory, admin.id, {
      kind: "photo",
      employeeCode: "0007",
      fileName: "broken.jpg",
      mimeType: "image/jpeg",
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0x00]),
    })).rejects.toThrow(/contenido|formato|imagen/i);
    expect(database.prepare("SELECT count(*) AS count FROM report_assets").get()).toEqual({ count: 0 });
  });

  it("rejects unknown asset IDs without looking up paths supplied by callers", async () => {
    const { database, directory } = setup();
    expect(await readAsset(database, directory, "../../etc/passwd")).toBeNull();
  });

  it("defaults older template definitions to no uploaded background", () => {
    const legacy = structuredClone(defaultPdfTemplate) as Record<string, unknown>;
    delete legacy.backgroundAssetId;
    expect(pdfTemplateSchema.parse(legacy).backgroundAssetId).toBeNull();
  });
});
