import { describe, expect, it } from "vitest";

describe("export settings", () => {
  it("returns the 2.0-compatible defaults and preserves department IDs as text", async () => {
    const { defaultExportSettings, exportSettingsSchema } = await import("../../src/server/settings/export");
    expect(defaultExportSettings).toEqual({
      layout: "punches",
      blankRowBetweenEmployees: false,
      csvBom: false,
      rules: {
        earlyBonus: { enabled: false, startMinute: 300, endMinuteExclusive: 453, hours: 0.5, excludedDepartmentIds: [] },
        lateness: { enabled: false, startMinuteInclusive: 481, endMinuteInclusive: 720, referenceMinute: 480 },
        exitOvertime: { enabled: false, afterMinuteExclusive: 1110, blockMinutes: 30 },
      },
    });
    const settings = exportSettingsSchema.parse({
      ...defaultExportSettings,
      rules: { ...defaultExportSettings.rules, earlyBonus: { ...defaultExportSettings.rules.earlyBonus, excludedDepartmentIds: ["0009"] } },
    });
    expect(settings.rules.earlyBonus.excludedDepartmentIds).toEqual(["0009"]);
  });

  it("rejects invalid thresholds and duplicate excluded department IDs", async () => {
    const { defaultExportSettings, exportSettingsSchema } = await import("../../src/server/settings/export");
    expect(exportSettingsSchema.safeParse({
      ...defaultExportSettings,
      rules: { ...defaultExportSettings.rules, earlyBonus: { ...defaultExportSettings.rules.earlyBonus, startMinute: 500 } },
    }).success).toBe(false);
    expect(exportSettingsSchema.safeParse({
      ...defaultExportSettings,
      rules: { ...defaultExportSettings.rules, earlyBonus: { ...defaultExportSettings.rules.earlyBonus, excludedDepartmentIds: ["9", "9"] } },
    }).success).toBe(false);
    expect(exportSettingsSchema.safeParse({
      ...defaultExportSettings,
      rules: { ...defaultExportSettings.rules, lateness: { ...defaultExportSettings.rules.lateness, referenceMinute: 500 } },
    }).success).toBe(false);
  });
});
