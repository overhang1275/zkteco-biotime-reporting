import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { defaultPdfTemplate } from "../../src/lib/pdf-template";
import { getPdfTemplate, savePdfTemplate } from "../../src/server/reporting/templates";

const directories: string[] = [];
const databases: Array<{ close: () => void }> = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setupDatabase() {
  const directory = mkdtempSync(join(tmpdir(), "biotime-template-"));
  directories.push(directory);
  const database = openDatabase(join(directory, "app.sqlite"));
  databases.push(database);
  runMigrations(database, join(process.cwd(), "drizzle"));
  const admin = createUserWithPasswordHash(database, {
    login: "admin",
    displayName: "Administrador",
    passwordHash: "scrypt$32768$8$1$YWJj$ZGVm",
    role: "admin",
  });
  return { database, admin };
}

describe("PDF template storage", () => {
  it("returns the initial design and persists immutable revisions", () => {
    const { database, admin } = setupDatabase();

    expect(getPdfTemplate(database)).toEqual({ version: 0, definition: defaultPdfTemplate });
    const changed = structuredClone(defaultPdfTemplate);
    changed.elements[0].x = 640;
    expect(savePdfTemplate(database, admin.id, 0, changed)).toEqual({ version: 1, definition: changed });

    const next = structuredClone(changed);
    next.elements[0].x = 620;
    expect(savePdfTemplate(database, admin.id, 1, next)).toEqual({ version: 2, definition: next });
    expect(database.prepare("SELECT version, definition_json FROM report_template_versions ORDER BY version").all()).toEqual([
      { version: 1, definition_json: JSON.stringify(changed) },
      { version: 2, definition_json: JSON.stringify(next) },
    ]);
  });

  it("rejects a stale revision without overwriting the latest template", () => {
    const { database, admin } = setupDatabase();
    const first = structuredClone(defaultPdfTemplate);
    first.elements[0].x = 640;
    savePdfTemplate(database, admin.id, 0, first);
    const stale = structuredClone(defaultPdfTemplate);
    stale.elements[0].x = 600;

    expect(() => savePdfTemplate(database, admin.id, 0, stale)).toThrow(/cambió/i);
    expect(getPdfTemplate(database)).toEqual({ version: 1, definition: first });
  });

  it("rejects a template background that is not a stored background asset", () => {
    const { database, admin } = setupDatabase();
    const invalid = structuredClone(defaultPdfTemplate);
    invalid.backgroundAssetId = "d9428888-122b-4b65-8445-50fb3f3f55a0";

    expect(() => savePdfTemplate(database, admin.id, 0, invalid)).toThrow(/fondo.*recurso|recurso.*fondo/i);
  });

  it("prevents edits or deletion of saved template revisions", () => {
    const { database, admin } = setupDatabase();
    savePdfTemplate(database, admin.id, 0, defaultPdfTemplate);

    expect(() => database.prepare("UPDATE report_template_versions SET definition_json = '{}' WHERE template_id = 'default'").run())
      .toThrow(/inmutable/i);
    expect(() => database.prepare("DELETE FROM report_template_versions WHERE template_id = 'default'").run())
      .toThrow(/inmutable/i);
  });
});
