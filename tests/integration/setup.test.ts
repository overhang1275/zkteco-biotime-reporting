import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { completeSetup, issueSetupTicket, saveSetupDraft } from "../../src/server/auth/setup";
import { decryptSecret } from "../../src/server/security/encryption";
import { defaultPdfTemplate, pdfTemplateSchema } from "../../src/lib/pdf-template";

const directories: string[] = [];
const databases: Array<{ close: () => void }> = [];
const bootstrapSecret = "0123456789abcdef0123456789abcdef0123456789abcdef";

function createDatabase() {
  const directory = mkdtempSync(join(tmpdir(), "biotime-setup-"));
  directories.push(directory);
  const database = openDatabase(join(directory, "setup.sqlite"));
  databases.push(database);
  runMigrations(database, join(process.cwd(), "drizzle"));
  return database;
}

const draft = {
  login: "Admin@Example.test",
  displayName: "Administración",
  password: "a-secure-passphrase-123",
  passwordConfirmation: "a-secure-passphrase-123",
  companyName: "Empresa de prueba",
  reportTimezone: "America/Mexico_City",
  dateFormat: "dd/MM/yyyy" as const,
  biotime: { host: "127.0.0.1", port: 5432, databaseName: "biotime", schemaName: "public", username: "reader", password: "secret", sslMode: "disable" as const },
  departments: [{ id: "17", name: "Operación", visible: true }],
  template: { name: "Papeleta estándar" },
};

beforeEach(() => vi.stubEnv("CREDENTIAL_ENCRYPTION_KEY", Buffer.alloc(32, 9).toString("base64url")));

afterEach(() => {
  vi.unstubAllEnvs();
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("initial installation", () => {
  it("stores only a digest for the short-lived setup ticket", () => {
    const database = createDatabase();
    const ticket = issueSetupTicket(database, bootstrapSecret, bootstrapSecret, 1_000);
    const stored = database.prepare("SELECT token_digest FROM setup_tickets WHERE id = ?").get(ticket.id) as { token_digest: string };

    expect(stored.token_digest).not.toBe(ticket.token);
    expect(ticket.expiresAt).toBe(601_000);
  });

  it("saves the draft without plaintext password and consumes its ticket once", async () => {
    const database = createDatabase();
    const ticket = issueSetupTicket(database, bootstrapSecret, bootstrapSecret, 1_000);
    await saveSetupDraft(database, ticket.token, draft, 2_000);
    const storedDraft = database.prepare("SELECT public_input_json, private_input_json, admin_password_hash FROM setup_drafts").get() as {
      public_input_json: string;
      private_input_json: string;
      admin_password_hash: string;
    };

    expect(storedDraft.public_input_json).not.toContain(draft.password);
    expect(storedDraft.public_input_json).not.toContain(draft.biotime.password);
    expect(storedDraft.private_input_json).not.toContain(draft.biotime.password);
    expect(typeof storedDraft.admin_password_hash).toBe("string");
    expect(storedDraft.admin_password_hash).toMatch(/^scrypt\$/);
    expect(completeSetup(database, ticket.token, 3_000)).toMatchObject({ company: { companyName: draft.companyName }, user: { role: "admin" } });
    expect(database.prepare("SELECT initialized_at, company_name FROM installation WHERE id = 1").get()).toEqual({
      initialized_at: 3_000,
      company_name: draft.companyName,
    });
    expect(database.prepare("SELECT count(*) AS count FROM users WHERE active = 1 AND role = 'admin'").get()).toEqual({ count: 1 });
    const connection = database.prepare("SELECT host, port, database_name, username, password_encrypted_json, ssl_mode FROM biotime_connection WHERE id = 1").get() as {
      host: string; port: number; database_name: string; username: string; password_encrypted_json: string; ssl_mode: string;
    };
    expect(connection).toMatchObject({ host: "127.0.0.1", port: 5432, database_name: "biotime", username: "reader", ssl_mode: "disable" });
    expect(decryptSecret(JSON.parse(connection.password_encrypted_json))).toBe(draft.biotime.password);
    expect(database.prepare("SELECT source_department_id, department_name, visible FROM department_preferences").get()).toEqual({ source_department_id: "17", department_name: "Operación", visible: 1 });
    const initialTemplate = database.prepare("SELECT name, config_json, is_default FROM report_templates WHERE id = 'initial-default'").get() as { name: string; config_json: string; is_default: number };
    expect(initialTemplate).toMatchObject({ name: "Papeleta estándar", is_default: 1 });
    expect(pdfTemplateSchema.parse(JSON.parse(initialTemplate.config_json))).toEqual(defaultPdfTemplate);
    expect(() => completeSetup(database, ticket.token, 4_000)).toThrow(/no está disponible/i);
  });

  it("rejects expired or invalid bootstrap tickets and preserves one setup winner", async () => {
    const database = createDatabase();
    expect(() => issueSetupTicket(database, "incorrect", bootstrapSecret, 1_000)).toThrow(/no autorizado/i);
    expect(database.prepare("SELECT count(*) AS count FROM setup_tickets").get()).toEqual({ count: 0 });
    const expired = issueSetupTicket(database, bootstrapSecret, bootstrapSecret, 1_000);
    await expect(saveSetupDraft(database, expired.token, draft, 602_000)).rejects.toThrow(/venc/i);
  });

  it("allows exactly one of two setup tickets to create the first administrator", async () => {
    const database = createDatabase();
    const firstTicket = issueSetupTicket(database, bootstrapSecret, bootstrapSecret, 1_000);
    const secondTicket = issueSetupTicket(database, bootstrapSecret, bootstrapSecret, 1_000);
    await saveSetupDraft(database, firstTicket.token, draft, 2_000);
    await saveSetupDraft(database, secondTicket.token, { ...draft, login: "second-admin" }, 2_000);

    const results = await Promise.allSettled([
      Promise.resolve().then(() => completeSetup(database, firstTicket.token, 3_000)),
      Promise.resolve().then(() => completeSetup(database, secondTicket.token, 3_000)),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(database.prepare("SELECT count(*) AS count FROM users WHERE active = 1 AND role = 'admin'").get()).toEqual({ count: 1 });
    expect(database.prepare("SELECT count(*) AS count FROM setup_tickets WHERE consumed_at IS NULL").get()).toEqual({ count: 0 });
    expect(database.prepare("SELECT count(*) AS count FROM setup_drafts").get()).toEqual({ count: 0 });
    const unusedTicket = results[0].status === "fulfilled" ? secondTicket : firstTicket;
    expect(() => completeSetup(database, unusedTicket.token, 4_000)).toThrow(/no está disponible/i);
  });

  it("rejects invalid time zones before persisting a draft", async () => {
    const database = createDatabase();
    const ticket = issueSetupTicket(database, bootstrapSecret, bootstrapSecret, 1_000);
    await expect(saveSetupDraft(database, ticket.token, { ...draft, reportTimezone: "Not/A_Zone" }, 2_000)).rejects.toThrow(/zona horaria/i);
    expect(database.prepare("SELECT revision, admin_password_hash FROM setup_drafts").get()).toEqual({ revision: 0, admin_password_hash: null });
  });

  it("rejects a password confirmation mismatch without storing a draft", async () => {
    const database = createDatabase();
    const ticket = issueSetupTicket(database, bootstrapSecret, bootstrapSecret, 1_000);
    await expect(saveSetupDraft(database, ticket.token, { ...draft, passwordConfirmation: "different-passphrase-456" }, 2_000)).rejects.toThrow(/coinciden/i);
    expect(database.prepare("SELECT revision, admin_password_hash FROM setup_drafts").get()).toEqual({ revision: 0, admin_password_hash: null });
  });

  it("rejects setup without a visible department before creating anything", async () => {
    const database = createDatabase();
    const ticket = issueSetupTicket(database, bootstrapSecret, bootstrapSecret, 1_000);
    await expect(saveSetupDraft(database, ticket.token, { ...draft, departments: [{ ...draft.departments[0], visible: false }] }, 2_000)).resolves.toBeDefined();
    expect(() => completeSetup(database, ticket.token, 3_000)).toThrow(/departamento visible/i);
    expect(database.prepare("SELECT count(*) AS count FROM users").get()).toEqual({ count: 0 });
  });
});
