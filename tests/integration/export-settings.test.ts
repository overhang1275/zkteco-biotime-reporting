import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "better-sqlite3";
import { AuthorizationError, type ActivePrincipal } from "../../src/server/auth/session";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";

let database: Database | undefined;
afterEach(() => { database?.close(); database = undefined; });

function setup() {
  database = openDatabase(":memory:");
  runMigrations(database, "drizzle");
  const admin = createUserWithPasswordHash(database, {
    login: "export-admin", displayName: "Admin sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "admin",
  });
  const principal: ActivePrincipal = { id: admin.id, role: "admin", name: admin.displayName, sessionVersion: 0 };
  return principal;
}

describe("persisted export settings", () => {
  it("returns defaults until saved and persists admin changes with an audit event", async () => {
    const admin = setup();
    const { defaultExportSettings, getExportSettings, saveExportSettings } = await import("../../src/server/settings/export");
    expect(getExportSettings(database!)).toEqual(defaultExportSettings);
    const updated = { ...defaultExportSettings, layout: "daily" as const, csvBom: true };

    expect(saveExportSettings(database!, admin, updated, "request-settings-1", 1234)).toEqual(updated);
    expect(getExportSettings(database!)).toEqual(updated);
    expect(database!.prepare("SELECT updated_by_user_id, updated_at FROM export_settings WHERE id = 1").get()).toEqual({
      updated_by_user_id: admin.id, updated_at: 1234,
    });
    expect(database!.prepare("SELECT action, outcome, request_id FROM audit_events WHERE request_id = ?").get("request-settings-1")).toEqual({
      action: "settings.export-rules.updated", outcome: "success", request_id: "request-settings-1",
    });
  });

  it("rejects direct saves by a principal without settings permission", async () => {
    const admin = setup();
    const { defaultExportSettings, saveExportSettings } = await import("../../src/server/settings/export");
    const operator: ActivePrincipal = { ...admin, role: "operator" };
    expect(() => saveExportSettings(database!, operator, defaultExportSettings, "request-settings-2")).toThrow(AuthorizationError);
  });

  it("fails closed when persisted JSON is malformed", async () => {
    setup();
    const { getExportSettings, saveExportSettings, defaultExportSettings } = await import("../../src/server/settings/export");
    const admin = createUserWithPasswordHash(database!, {
      login: "another-admin", displayName: "Admin", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "admin",
    });
    saveExportSettings(database!, { id: admin.id, role: "admin", name: admin.displayName, sessionVersion: 0 }, defaultExportSettings, "request-settings-3");
    database!.pragma("ignore_check_constraints = ON");
    database!.prepare("UPDATE export_settings SET config_json = ? WHERE id = 1").run("{");
    expect(() => getExportSettings(database!)).toThrow(/export settings/i);
  });
});
