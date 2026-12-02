import { describe, expect, it } from "vitest";

const period = { from: "2024-01-01", to: "2024-01-15", timezone: "America/Mexico_City" };
const employees = [{
  id: "internal-1",
  code: "0007",
  departmentId: "9",
  firstName: "=HYPERLINK(\"x\")",
  lastName: "Álvarez",
  departmentName: "Ventas",
  positionName: "Analista",
  punches: [{ at: "2024-01-02T08:30:00.000Z", date: "2024-01-02", time: "02:30", terminalAlias: "+entrada" }],
}];

describe("report export serializers", () => {
  it("escapes CSV and neutralizes formula-like text while preserving UTF-8", async () => {
    const { renderCsv } = await import("../../src/server/reporting/exports");
    const { defaultExportSettings } = await import("../../src/server/settings/export");
    const csv = renderCsv(employees);
    const text = csv.toString("utf8");
    expect(text).toContain("0007");
    expect(text).toContain("'=HYPERLINK(\"\"x\"\")");
    expect(text).toContain("'+entrada");
    expect(text).toContain("Álvarez");
    expect(text.startsWith("\uFEFF")).toBe(false);
    const bom = renderCsv([{ ...employees[0], firstName: "\u2003=SUM(1,1)" }], { ...defaultExportSettings, csvBom: true }).toString("utf8");
    expect(bom.startsWith("\uFEFF")).toBe(true);
    expect(bom).toContain("'\u2003=SUM(1,1)");
  });

  it("returns stable JSON without internal employee ids", async () => {
    const { renderJson } = await import("../../src/server/reporting/exports");
    const value = JSON.parse(renderJson(employees, period).toString("utf8"));
    expect(value).toEqual({
      schemaVersion: 1,
      period,
      employees: [{
        code: "0007", firstName: "=HYPERLINK(\"x\")", lastName: "Álvarez", positionName: "Analista", departmentName: "Ventas",
        punches: [{ date: "2024-01-02", time: "02:30", terminalAlias: "+entrada" }],
      }],
    });
  });

  it("writes a genuine XLSX with text employee codes and no formula cells", async () => {
    const { renderXlsx } = await import("../../src/server/reporting/exports");
    const { unzipSync, strFromU8 } = await import("fflate");
    const bytes = await renderXlsx(employees, period);
    const entries = unzipSync(bytes);
    expect(entries["[Content_Types].xml"]).toBeDefined();
    expect(entries["xl/workbook.xml"]).toBeDefined();
    const sheet = strFromU8(entries["xl/worksheets/sheet1.xml"]);
    const sharedStrings = strFromU8(entries["xl/sharedStrings.xml"]);
    expect(sharedStrings).toContain("0007");
    expect(sharedStrings).toContain("Álvarez");
    expect(sharedStrings).toContain("2024-01-02");
    expect(sharedStrings).toContain("02:30");
    expect(sharedStrings).toContain("=HYPERLINK");
    expect(sheet).not.toMatch(/<f[ >]/);
  });

  it("builds daily rows with all marks and aliases after the sixth", async () => {
    const { buildExportRows } = await import("../../src/server/reporting/exports");
    const { defaultExportSettings } = await import("../../src/server/settings/export");
    const employee = { ...employees[0], punches: Array.from({ length: 14 }, (_, index) => ({
      at: `2024-01-02T${String(5 + Math.floor(index / 60)).padStart(2, "0")}:${String(index).padStart(2, "0")}:00.000Z`,
      date: "2024-01-02", time: `05:${String(index).padStart(2, "0")}:00`, terminalAlias: `Terminal ${index + 1}`,
    })).concat([{ at: "2024-01-03T08:00:00.000Z", date: "2024-01-03", time: "08:00:00", terminalAlias: "Terminal 15" }]) };
    const result = buildExportRows([employee], { ...defaultExportSettings, layout: "daily" });
    expect(result.headers).toContain("H14");
    expect(result.headers).toContain("Dispositivo H14");
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toContain("05:13:00");
    expect(result.rows[0]).toContain("Terminal 14");
    expect(result.rows[0]?.slice(-3)).toEqual(["", "", ""]);
  });

  it("keeps punches layout, applies employee separators and configurable BOM", async () => {
    const { buildExportRows, renderCsv } = await import("../../src/server/reporting/exports");
    const { defaultExportSettings } = await import("../../src/server/settings/export");
    const second = { ...employees[0], id: "internal-2", code: "0008", punches: employees[0]!.punches };
    const settings = { ...defaultExportSettings, blankRowBetweenEmployees: true, csvBom: true };
    const result = buildExportRows([employees[0]!, second], settings);
    expect(result.headers).toEqual(["Código", "Nombre", "Apellidos", "Puesto", "Departamento", "Fecha", "Hora", "Dispositivo"]);
    expect(result.rows).toHaveLength(3);
    expect(result.rows[1]).toEqual(Array(result.headers.length).fill(""));
    expect(renderCsv([employees[0]!, second], settings).toString("utf8")).toMatch(/^\uFEFF/);
  });

  it("applies daily calculations only when enabled and uses department IDs for exclusions", async () => {
    const { buildExportRows } = await import("../../src/server/reporting/exports");
    const { defaultExportSettings } = await import("../../src/server/settings/export");
    const settings = {
      ...defaultExportSettings, layout: "daily" as const,
      rules: {
        earlyBonus: { ...defaultExportSettings.rules.earlyBonus, enabled: true, excludedDepartmentIds: ["0009"] },
        lateness: { ...defaultExportSettings.rules.lateness, enabled: true },
        exitOvertime: { ...defaultExportSettings.rules.exitOvertime, enabled: true },
      },
    };
    const at = (time: string, departmentId = "9") => ({ ...employees[0]!, departmentId, punches: [
      { at: `2024-01-02T${time}.000Z`, date: "2024-01-02", time, terminalAlias: null },
    ] });
    const extract = (time: string, departmentId?: string) => {
      const result = buildExportRows([at(time, departmentId)], settings);
      return Object.fromEntries(result.headers.map((header, index) => [header, result.rows[0]![index]]));
    };
    expect(extract("05:00:00")["Extras Entrada"]).toBe("0.5");
    expect(extract("07:32:59")["Extras Entrada"]).toBe("0.5");
    expect(extract("07:33:00")["Extras Entrada"]).toBe("");
    expect(extract("05:00:00", "0009")["Extras Entrada"]).toBe("");
    expect(extract("08:00:00")["Retardo"]).toBe("");
    expect(extract("08:01:00")["Retardo"]).toBe("0:01");
    expect(extract("12:00:00")["Retardo"]).toBe("4:00");
    expect(extract("12:01:00")["Retardo"]).toBe("");
    expect(extract("18:30:00")["Extras Salida"]).toBe("");
    expect(extract("19:00:00")["Extras Salida"]).toBe("0.5");
    expect(extract("19:29:00")["Extras Salida"]).toBe("0.5");
    expect(extract("19:30:00")["Extras Salida"]).toBe("1");
  });

  it("serializes matching tabular headers and rows to XLSX and CSV", async () => {
    const { buildExportRows, renderCsv, renderXlsx } = await import("../../src/server/reporting/exports");
    const { defaultExportSettings } = await import("../../src/server/settings/export");
    const settings = { ...defaultExportSettings, layout: "daily" as const };
    const multiPunchEmployee = { ...employees[0]!, punches: Array.from({ length: 14 }, (_, index) => ({
      at: "2024-01-02T05:00:00.000Z", date: "2024-01-02", time: `05:${String(index).padStart(2, "0")}:00`, terminalAlias: `Terminal ${index + 1}`,
    })) };
    const projected = buildExportRows([multiPunchEmployee], settings);
    const csv = renderCsv([multiPunchEmployee], settings).toString("utf8");
    const { unzipSync, strFromU8 } = await import("fflate");
    const xlsx = unzipSync(await renderXlsx([multiPunchEmployee], period, settings));
    expect(csv).toContain(projected.headers.join(","));
    expect(csv).toContain("05:13:00");
    expect(csv).toContain("Terminal 14");
    expect(strFromU8(xlsx["xl/sharedStrings.xml"]!)).toContain("N° Empleado");
    expect(strFromU8(xlsx["xl/sharedStrings.xml"]!)).toContain("Dia Semana");
    expect(strFromU8(xlsx["xl/sharedStrings.xml"]!)).toContain("Terminal 14");
    expect(strFromU8(xlsx["xl/sharedStrings.xml"]!)).toContain("=HYPERLINK");
    expect(strFromU8(xlsx["xl/worksheets/sheet1.xml"]!)).not.toMatch(/<f[ >]/);
  });

  it("rejects a daily XLSX wider than the Excel column limit instead of dropping marks", async () => {
    const { renderXlsx } = await import("../../src/server/reporting/exports");
    const { defaultExportSettings } = await import("../../src/server/settings/export");
    const employee = { ...employees[0]!, punches: Array.from({ length: 8_188 }, () => ({
      at: "2024-01-02T08:00:00.000Z", date: "2024-01-02", time: "08:00:00", terminalAlias: "Terminal",
    })) };
    await expect(renderXlsx([employee], period, { ...defaultExportSettings, layout: "daily" })).rejects.toThrow(/columnas de Excel/i);
  });
});
