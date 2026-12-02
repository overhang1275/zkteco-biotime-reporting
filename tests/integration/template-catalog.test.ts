import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { defaultPdfTemplate } from "../../src/lib/pdf-template";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import {
  createPdfTemplate, getPdfTemplateById, listPdfTemplates, setPdfTemplateArchived,
  setPdfTemplateDefault, updatePdfTemplate, savePdfTemplate,
} from "../../src/server/reporting/templates";

const directories: string[] = [];
const databases: Array<{ close: () => void }> = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setupDatabase() {
  const directory = mkdtempSync(join(tmpdir(), "biotime-template-catalog-"));
  directories.push(directory);
  const database = openDatabase(join(directory, "app.sqlite"));
  databases.push(database);
  runMigrations(database, join(process.cwd(), "drizzle"));
  const admin = createUserWithPasswordHash(database, {
    login: "admin", displayName: "Administrador sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "admin",
  });
  return { database, admin };
}

function addDepartment(database: ReturnType<typeof openDatabase>, id = "9") {
  database.prepare("INSERT INTO department_preferences (source_department_id, department_name, visible, sort_order) VALUES (?, ?, 1, 0)")
    .run(id, `Departamento ${id}`);
}

describe("PDF template catalog", () => {
  it("lists the virtual default and skips legacy setup configuration", () => {
    const { database } = setupDatabase();
    database.prepare("INSERT INTO report_templates (id, name, config_json, is_default) VALUES ('initial-default', 'Plantilla estándar', '{\"paperSize\":\"letter\"}', 1)").run();

    expect(listPdfTemplates(database)).toEqual([{
      id: "default", name: "Plantilla predeterminada", version: 0, isDefault: true, active: true, departmentIds: [],
    }]);
  });

  it("duplicates definitions and department associations into a new revision", () => {
    const { database, admin } = setupDatabase();
    addDepartment(database);
    const original = createPdfTemplate(database, admin.id, { name: "Semana", departmentIds: ["9"] }, 100);

    const duplicate = createPdfTemplate(database, admin.id, { name: "Copia semana", sourceTemplateId: original.id }, 200);

    expect(duplicate).toMatchObject({ name: "Copia semana", version: 1, isDefault: false, departmentIds: ["9"] });
    expect(duplicate.id).not.toBe(original.id);
    expect(duplicate.definition).toEqual(original.definition);
    expect(database.prepare("SELECT version, definition_json FROM report_template_versions WHERE template_id = ?").all(duplicate.id))
      .toEqual([{ version: 1, definition_json: JSON.stringify(defaultPdfTemplate) }]);
  });

  it("keeps exactly one active default and does not archive it", () => {
    const { database, admin } = setupDatabase();
    const first = createPdfTemplate(database, admin.id, { name: "Semana" }, 100);
    const second = createPdfTemplate(database, admin.id, { name: "Quincena" }, 200);

    setPdfTemplateDefault(database, admin.id, second.id, 300);
    expect(listPdfTemplates(database).filter(({ isDefault }) => isDefault).map(({ id }) => id)).toEqual([second.id]);
    expect(() => setPdfTemplateArchived(database, admin.id, second.id, true, 400)).toThrow(/predeterminada/i);

    expect(setPdfTemplateArchived(database, admin.id, first.id, true, 500).active).toBe(false);
    expect(setPdfTemplateArchived(database, admin.id, first.id, false, 600).active).toBe(true);
  });

  it("restores an archived legacy default without substituting the virtual template", () => {
    const { database, admin } = setupDatabase();
    savePdfTemplate(database, admin.id, 0, defaultPdfTemplate, 10);
    const replacement = createPdfTemplate(database, admin.id, { name: "Reemplazo" }, 20);
    setPdfTemplateDefault(database, admin.id, replacement.id, 30);
    setPdfTemplateArchived(database, admin.id, "default", true, 40);

    expect(listPdfTemplates(database, true).find(({ id }) => id === "default")).toMatchObject({
      id: "default", version: 1, active: false, isDefault: false,
    });
    expect(listPdfTemplates(database).map(({ id }) => id)).not.toContain("default");
  });

  it("saves a new definition as an immutable revision", () => {
    const { database, admin } = setupDatabase();
    const template = createPdfTemplate(database, admin.id, { name: "Semana" }, 100);
    const definition = structuredClone(defaultPdfTemplate);
    definition.elements[0].x = 640;

    const saved = updatePdfTemplate(database, admin.id, template.id, 1, { name: "Semana ajustada", definition }, 200);

    expect(saved).toMatchObject({ name: "Semana ajustada", version: 2, definition });
    expect(() => database.prepare("UPDATE report_template_versions SET definition_json = '{}' WHERE template_id = ? AND version = 1").run(template.id))
      .toThrow(/inmutable/i);
    expect(getPdfTemplateById(database, template.id)).toEqual(saved);
  });

  it("migrates legacy defaults and adds a nullable template ID to old jobs", () => {
    const { database } = setupDatabase();
    const columns = database.pragma("table_info(report_jobs)") as Array<{ name: string; notnull: number }>;
    const index = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'report_templates_single_default'").get() as { sql: string };

    expect(columns.find(({ name }) => name === "template_id")).toMatchObject({ notnull: 0 });
    expect(index.sql).toContain("WHERE is_default = 1");
    expect((database.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number }).version).toBe(12);
  });
});
