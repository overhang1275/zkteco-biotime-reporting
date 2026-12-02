import type { Database as SqliteDatabase } from "better-sqlite3";
import { z } from "zod";
import { hasPermission } from "../auth/permissions";
import { AuthorizationError, type ActivePrincipal } from "../auth/session";
import { writeAuditEvent } from "../security/audit";

const minute = z.number().int().min(0).max(1439);

export const exportSettingsSchema = z.object({
  layout: z.enum(["punches", "daily"]),
  blankRowBetweenEmployees: z.boolean(),
  csvBom: z.boolean(),
  rules: z.object({
    earlyBonus: z.object({
      enabled: z.boolean(),
      startMinute: minute,
      endMinuteExclusive: z.number().int().min(1).max(1440),
      hours: z.number().positive().max(24),
      excludedDepartmentIds: z.array(z.string().trim().min(1).max(128)).max(500)
        .refine((ids) => new Set(ids).size === ids.length, "No repitas departamentos."),
    }).strict().refine((rule) => rule.startMinute < rule.endMinuteExclusive, "El inicio debe ser anterior al final."),
    lateness: z.object({
      enabled: z.boolean(),
      startMinuteInclusive: minute,
      endMinuteInclusive: minute,
      referenceMinute: minute,
    }).strict()
      .refine((rule) => rule.startMinuteInclusive <= rule.endMinuteInclusive, "El inicio debe ser anterior o igual al final.")
      .refine((rule) => rule.referenceMinute <= rule.startMinuteInclusive, "La referencia no puede ser posterior al inicio del rango."),
    exitOvertime: z.object({
      enabled: z.boolean(),
      afterMinuteExclusive: minute,
      blockMinutes: z.number().int().min(1).max(1440),
    }).strict(),
  }).strict(),
}).strict();

export type ExportSettings = z.infer<typeof exportSettingsSchema>;

export const defaultExportSettings: ExportSettings = {
  layout: "punches",
  blankRowBetweenEmployees: false,
  csvBom: false,
  rules: {
    earlyBonus: { enabled: false, startMinute: 300, endMinuteExclusive: 453, hours: 0.5, excludedDepartmentIds: [] },
    lateness: { enabled: false, startMinuteInclusive: 481, endMinuteInclusive: 720, referenceMinute: 480 },
    exitOvertime: { enabled: false, afterMinuteExclusive: 1110, blockMinutes: 30 },
  },
};

type StoredExportSettings = { config_json: string };

export function getExportSettings(database: SqliteDatabase): ExportSettings {
  const row = database.prepare("SELECT config_json FROM export_settings WHERE id = 1").get() as StoredExportSettings | undefined;
  if (!row) return structuredClone(defaultExportSettings);

  try {
    const parsed = exportSettingsSchema.safeParse(JSON.parse(row.config_json) as unknown);
    if (parsed.success) return parsed.data;
  } catch {
    // Invalid persisted settings must not silently change report output to defaults.
  }
  throw new Error("Stored export settings are invalid.");
}

export function saveExportSettings(
  database: SqliteDatabase,
  actor: ActivePrincipal,
  input: unknown,
  requestId: string,
  now = Date.now(),
): ExportSettings {
  if (!hasPermission(actor.role, "settings:manage")) throw new AuthorizationError(403);
  const settings = exportSettingsSchema.parse(input);
  database.transaction(() => {
    database.prepare(`
      INSERT INTO export_settings (id, config_json, updated_by_user_id, updated_at)
      VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        config_json = excluded.config_json,
        updated_by_user_id = excluded.updated_by_user_id,
        updated_at = excluded.updated_at
    `).run(JSON.stringify(settings), actor.id, now);
    writeAuditEvent(database, {
      actorUserId: actor.id, action: "settings.export-rules.updated", outcome: "success", requestId, now,
    });
  }).immediate();
  return settings;
}
