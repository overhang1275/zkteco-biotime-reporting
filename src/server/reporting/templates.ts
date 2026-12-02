import { randomUUID } from "node:crypto";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { defaultPdfTemplate, pdfTemplateSchema, type PdfTemplate } from "../../lib/pdf-template";
import { writeAuditEvent } from "../security/audit";

type TemplateRow = { id: string; name: string; version: number; config_json: string; active: number; is_default: number };
export type PdfTemplateVersion = { version: number; definition: PdfTemplate };
export type PdfTemplateRevision = { version: number; createdAt: number; createdBy: string };
export type PdfTemplateSummary = Omit<PdfTemplateVersion, "definition"> & {
  id: string; name: string; active: boolean; isDefault: boolean; departmentIds: string[];
};
export type PdfTemplateRecord = PdfTemplateSummary & PdfTemplateVersion;

export class TemplateConflictError extends Error {
  constructor() {
    super("La plantilla cambió desde que se abrió. Recarga la página antes de guardar.");
  }
}

export class TemplateAssetError extends Error {
  constructor() {
    super("El fondo seleccionado no corresponde a un recurso gráfico disponible.");
  }
}

export class TemplateRevisionNotFoundError extends Error {
  constructor() {
    super("La revisión seleccionada ya no está disponible.");
  }
}

export class PdfTemplateNotFoundError extends Error {}
export class PdfTemplateArchivedError extends Error {
  constructor() { super("La plantilla está archivada y no puede utilizarse."); }
}
export class PdfTemplateDefaultError extends Error {
  constructor() { super("La plantilla predeterminada debe permanecer activa."); }
}

export class TemplateDepartmentError extends Error {
  constructor() { super("Selecciona departamentos existentes en BioTime."); }
}

export class TemplateDepartmentMismatchError extends Error {
  constructor() { super("La plantilla seleccionada no está asociada a todos los departamentos del reporte."); }
}

export class TemplateNameError extends Error {
  constructor() { super("El nombre debe contener entre 1 y 120 caracteres visibles."); }
}

export function getPdfTemplate(database: SqliteDatabase): PdfTemplateVersion {
  const id = defaultTemplateId(database);
  const { version, definition } = getPdfTemplateById(database, id);
  return { version, definition };
}

export function getDefaultPdfTemplate(database: SqliteDatabase): PdfTemplateRecord {
  return getPdfTemplateById(database, defaultTemplateId(database));
}

export function getPdfTemplateById(database: SqliteDatabase, id: string): PdfTemplateRecord {
  const row = findValidTemplate(database, id);
  if (!row) {
    if (id === "default") return virtualDefault(database);
    throw new PdfTemplateNotFoundError();
  }
  return toTemplateRecord(database, row);
}

export function listPdfTemplates(database: SqliteDatabase, includeArchived = false): PdfTemplateSummary[] {
  const rows = database.prepare(`
    SELECT id, name, version, config_json, active, is_default
    FROM report_templates ${includeArchived ? "" : "WHERE active = 1"}
    ORDER BY is_default DESC, name COLLATE NOCASE, id
    LIMIT 500
  `).all() as TemplateRow[];
  const items = rows.flatMap((row) => {
    const definition = parseDefinition(row.config_json);
    if (!definition) return [];
    const { id, name, version, active, isDefault, departmentIds } = toTemplateRecord(database, row, definition);
    return [{ id, name, version, active, isDefault, departmentIds }];
  });
  if (!findValidTemplate(database, "default")) {
    const template = virtualDefault(database);
    items.push({ id: template.id, name: template.name, version: template.version, isDefault: template.isDefault, active: template.active, departmentIds: template.departmentIds });
  }
  return items.sort((left, right) => Number(right.isDefault) - Number(left.isDefault) || left.name.localeCompare(right.name, "es-MX") || left.id.localeCompare(right.id));
}

export function createPdfTemplate(
  database: SqliteDatabase,
  actorId: string,
  input: { name: string; sourceTemplateId?: string; departmentIds?: string[] },
  now = Date.now(),
): PdfTemplateRecord {
  const name = validateName(input.name);
  const source = getPdfTemplateById(database, input.sourceTemplateId ?? "default");
  if (!source.active) throw new PdfTemplateArchivedError();
  const departmentIds = input.departmentIds ?? (input.sourceTemplateId ? source.departmentIds : []);
  validateDepartments(database, departmentIds);
  const definition = pdfTemplateSchema.parse(source.definition);
  const id = randomUUID();
  return database.transaction(() => {
    database.prepare(`
      INSERT INTO report_templates (id, name, config_json, version, active, is_default)
      VALUES (?, ?, ?, 1, 1, 0)
    `).run(id, name, JSON.stringify(definition));
    insertRevision(database, id, 1, definition, actorId, now);
    replaceTemplateDepartments(database, id, departmentIds);
    writeAuditEvent(database, { actorUserId: actorId, action: input.sourceTemplateId ? "templates.duplicated" : "templates.created", outcome: "success", now });
    return getPdfTemplateById(database, id);
  }).immediate();
}

export function updatePdfTemplate(
  database: SqliteDatabase,
  actorId: string,
  id: string,
  expectedVersion: number,
  input: { name: string; definition: unknown; departmentIds?: string[] },
  now = Date.now(),
  auditAction = "templates.updated",
): PdfTemplateRecord {
  const name = validateName(input.name);
  const definition = pdfTemplateSchema.parse(input.definition);
  validateBackground(database, definition);
  const current = getPdfTemplateById(database, id);
  if (!current.active) throw new PdfTemplateArchivedError();
  const departmentIds = input.departmentIds ?? current.departmentIds;
  validateDepartments(database, departmentIds);
  return database.transaction(() => {
    const latest = getPdfTemplateById(database, id);
    if (!latest.active) throw new PdfTemplateArchivedError();
    if (latest.version !== expectedVersion) throw new TemplateConflictError();
    const version = expectedVersion + 1;
    if (latest.version === 0) {
      if (latest.isDefault) database.prepare("UPDATE report_templates SET is_default = 0 WHERE is_default = 1").run();
      database.prepare(`
        INSERT INTO report_templates (id, name, config_json, version, active, is_default)
        VALUES ('default', ?, ?, ?, 1, ?)
      `).run(name, JSON.stringify(definition), version, latest.isDefault ? 1 : 0);
    } else {
      const result = database.prepare(`
        UPDATE report_templates SET name = ?, config_json = ?, version = ?
        WHERE id = ? AND version = ? AND active = 1
      `).run(name, JSON.stringify(definition), version, id, expectedVersion);
      if (result.changes !== 1) throw new TemplateConflictError();
    }
    insertRevision(database, id, version, definition, actorId, now);
    replaceTemplateDepartments(database, id, departmentIds);
    writeAuditEvent(database, { actorUserId: actorId, action: auditAction, outcome: "success", now });
    return getPdfTemplateById(database, id);
  }).immediate();
}

export function setPdfTemplateArchived(
  database: SqliteDatabase, actorId: string, id: string, archived: boolean, now = Date.now(),
): PdfTemplateRecord {
  return database.transaction(() => {
    const template = getPdfTemplateById(database, id);
    if (archived && template.isDefault) throw new PdfTemplateDefaultError();
    if (template.version === 0) throw new PdfTemplateDefaultError();
    database.prepare("UPDATE report_templates SET active = ? WHERE id = ?").run(archived ? 0 : 1, id);
    writeAuditEvent(database, { actorUserId: actorId, action: archived ? "templates.archived" : "templates.restored", outcome: "success", now });
    return getPdfTemplateById(database, id);
  }).immediate();
}

export function setPdfTemplateDefault(database: SqliteDatabase, actorId: string, id: string, now = Date.now()): PdfTemplateRecord {
  return database.transaction(() => {
    const template = getPdfTemplateById(database, id);
    if (!template.active) throw new PdfTemplateArchivedError();
    database.prepare("UPDATE report_templates SET is_default = 0 WHERE is_default = 1").run();
    if (template.version > 0) database.prepare("UPDATE report_templates SET is_default = 1 WHERE id = ? AND active = 1").run(id);
    writeAuditEvent(database, { actorUserId: actorId, action: "templates.default.changed", outcome: "success", now });
    return getPdfTemplateById(database, id);
  }).immediate();
}

export function listPdfTemplateRevisions(database: SqliteDatabase, templateId?: string): PdfTemplateRevision[] {
  const id = templateId ?? defaultTemplateId(database);
  return database.prepare(`
    SELECT v.version, v.created_at AS createdAt, u.display_name AS createdBy
    FROM report_template_versions v
    JOIN users u ON u.id = v.created_by
    WHERE v.template_id = ?
    ORDER BY v.version DESC
    LIMIT 50
  `).all(id) as PdfTemplateRevision[];
}

export function restorePdfTemplateRevision(
  database: SqliteDatabase,
  actorId: string,
  expectedVersion: number,
  restoreVersion: number,
  templateId?: string,
): PdfTemplateVersion {
  const row = database.prepare(`
    SELECT definition_json FROM report_template_versions WHERE template_id = ? AND version = ?
  `).get(templateId ?? defaultTemplateId(database), restoreVersion) as { definition_json: string } | undefined;
  if (!row) throw new TemplateRevisionNotFoundError();
  const id = templateId ?? defaultTemplateId(database);
  const current = getPdfTemplateById(database, id);
  const saved = updatePdfTemplate(database, actorId, id, expectedVersion, {
    name: current.name, definition: JSON.parse(row.definition_json) as unknown,
  }, Date.now(), "templates.revision.restored");
  return { version: saved.version, definition: saved.definition };
}

export function savePdfTemplate(
  database: SqliteDatabase,
  actorId: string,
  expectedVersion: number,
  rawDefinition: unknown,
  now = Date.now(),
): PdfTemplateVersion {
  const current = getPdfTemplate(database);
  if (current.version !== expectedVersion) throw new TemplateConflictError();
  const id = defaultTemplateId(database);
  const saved = updatePdfTemplate(database, actorId, id, expectedVersion, {
    name: current.version === 0 ? "Plantilla predeterminada" : getPdfTemplateById(database, id).name,
    definition: rawDefinition,
  }, now);
  return { version: saved.version, definition: saved.definition };
}

function defaultTemplateId(database: SqliteDatabase): string {
  const row = (database.prepare(`
    SELECT id, name, version, config_json, active, is_default
    FROM report_templates WHERE active = 1 AND is_default = 1
    ORDER BY id LIMIT 1
  `).all() as TemplateRow[]).find((candidate) => parseDefinition(candidate.config_json));
  return row?.id ?? "default";
}

function virtualDefault(database: SqliteDatabase): PdfTemplateRecord {
  return {
    id: "default", name: "Plantilla predeterminada", version: 0, definition: defaultPdfTemplate,
    active: true, isDefault: defaultTemplateId(database) === "default", departmentIds: [],
  };
}

function findValidTemplate(database: SqliteDatabase, id: string): TemplateRow | undefined {
  const row = database.prepare(`
    SELECT id, name, version, config_json, active, is_default FROM report_templates WHERE id = ?
  `).get(id) as TemplateRow | undefined;
  return row && parseDefinition(row.config_json) ? row : undefined;
}

function parseDefinition(value: string): PdfTemplate | null {
  try {
    const parsed = pdfTemplateSchema.safeParse(JSON.parse(value) as unknown);
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}

function toTemplateRecord(database: SqliteDatabase, row: TemplateRow, definition = pdfTemplateSchema.parse(JSON.parse(row.config_json) as unknown)): PdfTemplateRecord {
  const departmentIds = database.prepare(`
    SELECT source_department_id FROM report_template_departments WHERE template_id = ? ORDER BY source_department_id
  `).all(row.id) as Array<{ source_department_id: string }>;
  return {
    id: row.id, name: row.name, version: row.version, definition, active: row.active === 1,
    isDefault: row.is_default === 1, departmentIds: departmentIds.map(({ source_department_id }) => source_department_id),
  };
}

function validateName(value: string): string {
  const name = value.trim();
  if (name.length < 1 || name.length > 120 || /[\p{Cc}\p{Cf}]/u.test(name)) throw new TemplateNameError();
  return name;
}

function validateDepartments(database: SqliteDatabase, departmentIds: string[]): void {
  if (new Set(departmentIds).size !== departmentIds.length) throw new TemplateDepartmentError();
  const exists = database.prepare("SELECT 1 FROM department_preferences WHERE source_department_id = ?");
  if (departmentIds.some((id) => !exists.get(id))) throw new TemplateDepartmentError();
}

function validateBackground(database: SqliteDatabase, definition: PdfTemplate): void {
  if (!definition.backgroundAssetId) return;
  const asset = database.prepare("SELECT 1 FROM report_assets WHERE id = ? AND kind = 'background'").get(definition.backgroundAssetId);
  if (!asset) throw new TemplateAssetError();
}

function replaceTemplateDepartments(database: SqliteDatabase, templateId: string, departmentIds: string[]): void {
  database.prepare("DELETE FROM report_template_departments WHERE template_id = ?").run(templateId);
  const insert = database.prepare("INSERT INTO report_template_departments (template_id, source_department_id) VALUES (?, ?)");
  departmentIds.forEach((departmentId) => insert.run(templateId, departmentId));
}

function insertRevision(database: SqliteDatabase, templateId: string, version: number, definition: PdfTemplate, actorId: string, now: number): void {
  database.prepare(`
    INSERT INTO report_template_versions (template_id, version, definition_json, created_by, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(templateId, version, JSON.stringify(definition), actorId, now);
}
