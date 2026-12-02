import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { z } from "zod";
import { writeAuditEvent } from "../security/audit";
import { companySettingsSchema, type CompanySettings } from "../settings/company";
import { hashPassword } from "../security/credentials";
import { encryptSecret } from "../security/encryption";
import { biotimeConnectionSchema, type BioTimeDepartment } from "../biotime/setup-connection";
import { createUserWithPasswordHash, type UserRecord } from "./users";
import { defaultPdfTemplate } from "../../lib/pdf-template";

const SETUP_TICKET_TTL_MS = 10 * 60 * 1000;

const setupDraftSchema = companySettingsSchema.extend({
  login: z.string().trim().min(3).max(120).refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value)),
  displayName: z.string().trim().min(1).max(160),
  password: z.string().min(12).max(256),
  passwordConfirmation: z.string().min(12).max(256),
  biotime: biotimeConnectionSchema,
  departments: z.array(z.object({ id: z.string().min(1).max(128), name: z.string().min(1).max(160), visible: z.boolean() })).min(1).max(500),
  template: z.object({ name: z.string().trim().min(1).max(120) }),
}).refine((draft) => draft.password === draft.passwordConfirmation, {
  path: ["passwordConfirmation"],
  message: "Las contraseñas no coinciden.",
});

const setupDraftPublicSchema = companySettingsSchema.extend({
  login: z.string().min(3).max(120),
  displayName: z.string().min(1).max(160),
  biotime: biotimeConnectionSchema.omit({ password: true }),
  departments: z.array(z.object({ id: z.string(), name: z.string(), visible: z.boolean() })).max(500),
  template: z.object({ name: z.string() }),
});

export type SetupDraftInput = z.infer<typeof setupDraftSchema>;
export type SetupDraftPublic = z.infer<typeof setupDraftPublicSchema>;

export type SetupDepartment = BioTimeDepartment & { visible: boolean };

type SetupTicket = { id: string; expires_at: number; consumed_at: number | null };

function assertInstallationOpen(database: SqliteDatabase): void {
  const installation = database.prepare("SELECT initialized_at FROM installation WHERE id = 1").get() as
    | { initialized_at: number | null }
    | undefined;
  if (!installation || installation.initialized_at !== null) throw new Error("La configuración inicial ya no está disponible.");
}

function ticketDigest(token: string): string {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("El ticket de configuración no es válido.");
  return createHash("sha256").update(token).digest("hex");
}

function findTicket(database: SqliteDatabase, token: string, now: number): SetupTicket {
  const ticket = database
    .prepare("SELECT id, expires_at, consumed_at FROM setup_tickets WHERE token_digest = ?")
    .get(ticketDigest(token)) as SetupTicket | undefined;
  if (!ticket || ticket.consumed_at !== null) throw new Error("La configuración inicial no está disponible.");
  if (ticket.expires_at <= now) throw new Error("El ticket de configuración venció.");
  return ticket;
}

export function issueSetupTicket(
  database: SqliteDatabase,
  suppliedSecret: string,
  configuredSecret: string,
  now = Date.now(),
): { id: string; token: string; expiresAt: number } {
  if (Buffer.byteLength(configuredSecret, "utf8") < 32 || Buffer.byteLength(suppliedSecret, "utf8") > 256) {
    throw new Error("No autorizado para iniciar la configuración.");
  }
  const suppliedDigest = createHash("sha256").update(suppliedSecret).digest();
  const configuredDigest = createHash("sha256").update(configuredSecret).digest();
  if (!timingSafeEqual(suppliedDigest, configuredDigest)) throw new Error("No autorizado para iniciar la configuración.");

  const id = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const expiresAt = now + SETUP_TICKET_TTL_MS;
  database.transaction(() => {
    assertInstallationOpen(database);
    database.prepare("DELETE FROM setup_tickets WHERE consumed_at IS NOT NULL OR expires_at <= ?").run(now);
    database
      .prepare("INSERT INTO setup_tickets (id, token_digest, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(id, ticketDigest(token), now, expiresAt);
    database
      .prepare("INSERT INTO setup_drafts (ticket_id, updated_at, expires_at) VALUES (?, ?, ?)")
      .run(id, now, expiresAt);
  }).immediate();
  return { id, token, expiresAt };
}

export async function saveSetupDraft(
  database: SqliteDatabase,
  token: string,
  rawDraft: unknown,
  now = Date.now(),
): Promise<SetupDraftPublic> {
  const draft = setupDraftSchema.parse(rawDraft);
  const ticket = findTicket(database, token, now);
  const passwordHash = await hashPassword(draft.password);
  const publicInput = {
    companyName: draft.companyName,
    reportTimezone: draft.reportTimezone,
    dateFormat: draft.dateFormat,
    login: draft.login,
    displayName: draft.displayName,
    biotime: {
      host: draft.biotime.host,
      port: draft.biotime.port,
      databaseName: draft.biotime.databaseName,
      schemaName: draft.biotime.schemaName,
      username: draft.biotime.username,
      sslMode: draft.biotime.sslMode,
    },
    departments: draft.departments,
    template: draft.template,
  };
  const encryptedPassword = JSON.stringify(encryptSecret(draft.biotime.password));

  database.transaction(() => {
    assertInstallationOpen(database);
    const currentTicket = findTicket(database, token, now);
    if (currentTicket.id !== ticket.id) throw new Error("La configuración inicial no está disponible.");
    database
      .prepare(`
        INSERT INTO setup_drafts (ticket_id, public_input_json, private_input_json, admin_password_hash, revision, updated_at, expires_at)
        VALUES (?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT(ticket_id) DO UPDATE SET
          public_input_json = excluded.public_input_json,
          private_input_json = excluded.private_input_json,
          admin_password_hash = excluded.admin_password_hash,
          revision = setup_drafts.revision + 1,
          updated_at = excluded.updated_at,
          expires_at = excluded.expires_at
      `)
      .run(ticket.id, JSON.stringify(publicInput), JSON.stringify({ encryptedPassword }), passwordHash, now, ticket.expires_at);
  }).immediate();

  return publicInput;
}

export function getSetupDraft(database: SqliteDatabase, token: string, now = Date.now()): SetupDraftPublic | null {
  const ticket = findTicket(database, token, now);
  const row = database.prepare("SELECT public_input_json FROM setup_drafts WHERE ticket_id = ?").get(ticket.id) as
    | { public_input_json: string }
    | undefined;
  if (!row) return null;
  const parsed = setupDraftPublicSchema.safeParse(JSON.parse(row.public_input_json));
  return parsed.success ? parsed.data : null;
}

export function completeSetup(
  database: SqliteDatabase,
  token: string,
  now = Date.now(),
): { user: UserRecord; company: CompanySettings } {
  return database.transaction(() => {
    assertInstallationOpen(database);
    const ticket = findTicket(database, token, now);
    const row = database
      .prepare("SELECT public_input_json, private_input_json, admin_password_hash FROM setup_drafts WHERE ticket_id = ? AND expires_at > ?")
      .get(ticket.id, now) as { public_input_json: string; private_input_json: string | null; admin_password_hash: string | null } | undefined;
    if (!row?.admin_password_hash || !row.private_input_json) throw new Error("Completa los datos del administrador, BioTime, departamentos y plantilla antes de finalizar.");
    if (database.prepare("SELECT 1 FROM users LIMIT 1").get()) throw new Error("La configuración inicial no está disponible.");

    const { login, displayName, biotime, departments, template, ...company } = setupDraftPublicSchema.parse(JSON.parse(row.public_input_json));
    const user = createUserWithPasswordHash(database, {
      login,
      displayName,
      passwordHash: row.admin_password_hash,
      role: "admin",
    }, now);
    const result = database
      .prepare(`
        UPDATE installation SET initialized_at = ?, company_name = ?, report_timezone = ?, date_format = ?
        WHERE id = 1 AND initialized_at IS NULL
      `)
      .run(now, company.companyName, company.reportTimezone, company.dateFormat);
    if (result.changes !== 1) throw new Error("La configuración inicial ya no está disponible.");
    const { encryptedPassword } = JSON.parse(row.private_input_json) as { encryptedPassword: string };
    database.prepare(`
      INSERT INTO biotime_connection (id, host, port, database_name, schema_name, username, password_encrypted_json, ssl_mode, checked_at)
      VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(biotime.host, biotime.port, biotime.databaseName, biotime.schemaName, biotime.username, encryptedPassword, biotime.sslMode, now);
    const visibleDepartments = departments.filter((department) => department.visible);
    if (!visibleDepartments.length) throw new Error("Selecciona al menos un departamento visible.");
    const insertDepartment = database.prepare(`
      INSERT INTO department_preferences (source_department_id, department_name, visible, sort_order) VALUES (?, ?, ?, ?)
    `);
    departments.forEach((department, index) => insertDepartment.run(department.id, department.name, department.visible ? 1 : 0, index));
    database.prepare(`
      INSERT INTO report_templates (id, name, config_json, is_default) VALUES ('initial-default', ?, ?, 1)
    `).run(template.name, JSON.stringify(defaultPdfTemplate));
    const associateDepartment = database.prepare("INSERT INTO report_template_departments (template_id, source_department_id) VALUES ('initial-default', ?)");
    visibleDepartments.forEach((department) => associateDepartment.run(department.id));
    database.prepare("UPDATE setup_tickets SET consumed_at = ? WHERE consumed_at IS NULL").run(now);
    database.prepare("DELETE FROM setup_drafts").run();
    writeAuditEvent(database, { actorUserId: user.id, action: "setup.completed", outcome: "success", now });
    return { user, company };
  }).immediate();
}
