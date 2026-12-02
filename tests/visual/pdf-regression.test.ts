import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderAttendancePdf } from "../../src/server/reporting/pdf/render";
import { defaultPdfTemplate } from "../../src/lib/pdf-template";

const background = new Uint8Array(readFileSync("tests/fixtures/pdf/background-16bit.png"));
const photo = new Uint8Array(readFileSync("tests/fixtures/pdf/photo-synthetic.jpg"));
const temporaryDirectories: string[] = [];

function createPdf(employee: { punches: number; photo?: Uint8Array; name?: string }, template?: typeof defaultPdfTemplate) {
  return renderAttendancePdf({
    period: { from: "2024-03-10", to: "2024-03-10", weekNumber: "10" },
    background,
    ...(template ? { template } : {}),
    employees: [{
      id: "fixture-1",
      code: "0007",
      firstName: employee.name ?? "María",
      lastName: employee.name ? null : "Núñez",
      positionName: "Técnica de pruebas",
      departmentName: "Sintético",
      ...(employee.photo ? { photo: employee.photo } : {}),
      punches: Array.from({ length: employee.punches }, (_, index) => ({
        date: "10/03/2024",
        time: `08:${String(index).padStart(2, "0")}:00`,
        terminalAlias: `Reloj-${String(index + 1).padStart(2, "0")}`,
      })),
    }],
  }, { isCancelled: () => false, onEmployeeComplete: vi.fn(), onWarning: vi.fn() });
}

function inspectPdf(bytes: Uint8Array) {
  const directory = mkdtempSync(join(tmpdir(), "biotime-pdf-test-"));
  temporaryDirectories.push(directory);
  const path = join(directory, "report.pdf");
  writeFileSync(path, bytes);
  return {
    info: execFileSync("pdfinfo", [path], { encoding: "utf8" }),
    text: execFileSync("pdftotext", ["-layout", path, "-"], { encoding: "utf8" }),
    bounds: execFileSync("pdftotext", ["-bbox", path, "-"], { encoding: "utf8" }),
  };
}

function rasterizePdf(bytes: Uint8Array): Buffer {
  const directory = mkdtempSync(join(tmpdir(), "biotime-pdf-raster-"));
  temporaryDirectories.push(directory);
  const path = join(directory, "report.pdf");
  const prefix = join(directory, "page");
  writeFileSync(path, bytes);
  execFileSync("pdftoppm", ["-f", "1", "-l", "1", "-singlefile", "-r", "72", "-png", path, prefix]);
  return readFileSync(`${prefix}.png`);
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("server PDF renderer proof of concept", () => {
  it("renders attendance table headings with readable contrast", async () => {
    const header = await sharp(rasterizePdf(createPdf({ punches: 1 })))
      .extract({ left: 45, top: 180, width: 250, height: 16 })
      .removeAlpha()
      .raw()
      .toBuffer();
    let brightPixels = 0;
    for (let offset = 0; offset < header.length; offset += 3) {
      if (header[offset] > 220 && header[offset + 1] > 220 && header[offset + 2] > 220) brightPixels += 1;
    }

    expect(brightPixels).toBeGreaterThan(50);
  });

  it("renders 14 punches with the synthetic 16-bit PNG on one landscape letter page", () => {
    const pdf = createPdf({ punches: 14 });
    const inspected = inspectPdf(pdf);

    expect(Buffer.from(pdf).subarray(0, 5).toString()).toBe("%PDF-");
    expect(inspected.info).toContain("Pages:           1");
    expect(inspected.info).toContain("Page size:       792 x 612 pts (letter)");
    expect(inspected.text).toContain("0007");
    expect(inspected.text).toContain("María Núñez");
    expect(inspected.text).toContain("Reloj-01");
    expect(inspected.text).toContain("Reloj-14");
  });

  it("keeps every punch at the 13-row split boundary", () => {
    const inspected = inspectPdf(createPdf({ punches: 13 }));
    expect(inspected.info).toContain("Pages:           1");
    for (let index = 1; index <= 13; index++) {
      expect(inspected.text).toContain(`Reloj-${String(index).padStart(2, "0")}`);
    }
    expect(inspected.text).not.toContain("Reloj-14");
  });

  it("embeds JPEG bytes when present and continues when an optional photo is corrupt", () => {
    expect(() => inspectPdf(createPdf({ punches: 1, photo }))).not.toThrow();

    const hooks = { isCancelled: () => false, onEmployeeComplete: vi.fn(), onWarning: vi.fn() };
    const pdf = renderAttendancePdf({
      period: { from: "2024-03-10", to: "2024-03-10", weekNumber: "10" },
      background,
      employees: [{ id: "fixture-1", code: "0007", firstName: "María", lastName: "Núñez", positionName: null,
        departmentName: null, photo: new Uint8Array([1, 2, 3]), punches: [] }],
    }, hooks);

    expect(pdf.byteLength).toBeGreaterThan(0);
    expect(hooks.onWarning).toHaveBeenCalledWith({ code: "optional_photo_invalid", employeeId: "fixture-1" });
  });

  it("retains all rows and employee identity on continuation pages", () => {
    const inspected = inspectPdf(createPdf({ punches: 70 }));
    const pages = Number(inspected.info.match(/Pages:\s+(\d+)/)?.[1]);

    expect(pages).toBeGreaterThan(1);
    expect(inspected.text.match(/0007/g)?.length).toBeGreaterThanOrEqual(2);
    for (let index = 1; index <= 70; index++) {
      expect(inspected.text).toContain(`Reloj-${String(index).padStart(2, "0")}`);
    }
  });

  it("keeps employees in one combined report", () => {
    const input = {
      period: { from: "2024-03-10", to: "2024-03-10", weekNumber: "10" },
      background,
      employees: ["0007", "0008"].map((code) => ({
        id: code,
        code,
        firstName: "Persona",
        lastName: "Sintética",
        positionName: null,
        departmentName: null,
        punches: [],
      })),
    };
    const hooks = { isCancelled: () => false, onEmployeeComplete: vi.fn(), onWarning: vi.fn() };
    const inspected = inspectPdf(renderAttendancePdf(input, hooks));

    expect(inspected.info).toContain("Pages:           2");
    expect(inspected.text).toContain("0007");
    expect(inspected.text).toContain("0008");
    expect(hooks.onEmployeeComplete).toHaveBeenNthCalledWith(2, 2);
  });

  it("uses the same persisted template coordinates when rendering fields", () => {
    const template = structuredClone(defaultPdfTemplate);
    template.elements.find(({ id }) => id === "employeeCode")!.x = 360;
    template.elements.find(({ id }) => id === "employeeCode")!.y = 80;
    const inspected = inspectPdf(createPdf({ punches: 0 }, template));
    const code = inspected.bounds.match(/<word xMin="([\d.]+)" yMin="([\d.]+)"[^>]*>0007<\/word>/);

    expect(code).not.toBeNull();
    expect(Number(code?.[1])).toBeCloseTo(360, 0);
  });

  it("keeps a raster reference within the visual regression tolerance", async () => {
    const actual = await sharp(rasterizePdf(createPdf({ punches: 14 }))).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const reference = await sharp(readFileSync("tests/fixtures/pdf/reference-synthetic-report-72dpi.png")).removeAlpha().raw().toBuffer({ resolveWithObject: true });

    expect(actual.info).toMatchObject({ width: 792, height: 612, channels: 3 });
    expect(reference.info).toMatchObject({ width: 792, height: 612, channels: 3 });
    let changedPixels = 0;
    const totalPixels = actual.info.width * actual.info.height;
    for (let pixel = 0; pixel < totalPixels; pixel += 1) {
      const offset = pixel * 3;
      if (Math.max(
        Math.abs(actual.data[offset] - reference.data[offset]),
        Math.abs(actual.data[offset + 1] - reference.data[offset + 1]),
        Math.abs(actual.data[offset + 2] - reference.data[offset + 2]),
      ) > 24) changedPixels += 1;
    }

    expect(changedPixels / totalPixels).toBeLessThan(0.002);
  });

  it.each(["left", "center", "right"] as const)("keeps %s text aligned inside its canvas field", (align) => {
    const template = structuredClone(defaultPdfTemplate);
    const field = template.elements.find(({ id }) => id === "employeeName")!;
    field.x = 120;
    field.y = 80;
    field.width = 300;
    field.align = align;
    const inspected = inspectPdf(createPdf({ punches: 0 }, template));
    const words = [...inspected.bounds.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(María|Núñez)<\/word>/g)]
      .filter((word) => Number(word[2]) < 150);
    const left = Math.min(...words.map((word) => Number(word[1])));
    const right = Math.max(...words.map((word) => Number(word[3])));
    const actualAnchor = align === "left" ? left : align === "center" ? (left + right) / 2 : right;
    const expectedAnchor = align === "left" ? field.x : align === "center" ? field.x + field.width / 2 : field.x + field.width;

    expect(words).toHaveLength(2);
    expect(Math.abs(actualAnchor - expectedAnchor)).toBeLessThan(1);
  });

  it("rejects text that cannot fit in a template field instead of silently overflowing", () => {
    const template = structuredClone(defaultPdfTemplate);
    const field = template.elements.find(({ id }) => id === "employeeName")!;
    field.width = 60;
    field.height = 10;

    expect(() => createPdf({ punches: 0, name: "Nombre sintético demasiado largo para el espacio disponible" }, template))
      .toThrow(/contenido no cabe en el campo Nombre/i);
  });

  it("keeps a long attendance table inside its configured canvas region on every page", () => {
    const template = structuredClone(defaultPdfTemplate);
    template.elements.find(({ id }) => id === "attendanceSecondary")!.height = 80;
    const inspected = inspectPdf(createPdf({ punches: 70 }, template));
    const tableRows = [...inspected.bounds.matchAll(/<word xMin="([\d.]+)" yMin="[\d.]+" xMax="[\d.]+" yMax="([\d.]+)">Reloj-\d+<\/word>/g)];
    const secondaryRows = tableRows.filter((row) => Number(row[1]) >= 320);

    expect(tableRows).toHaveLength(70);
    expect(secondaryRows).toHaveLength(57);
    expect(secondaryRows.every((row) => Number(row[2]) <= 260)).toBe(true);
  });

  it("rejects empty batches and more than 100 employees", () => {
    const base = {
      period: { from: "2024-03-10", to: "2024-03-10", weekNumber: "10" },
      background,
    };
    const employee = { id: "fixture", code: "0007", firstName: "Prueba", lastName: "Sintética", positionName: null,
      departmentName: null, punches: [] };
    const hooks = { isCancelled: () => false, onEmployeeComplete: vi.fn(), onWarning: vi.fn() };

    expect(() => renderAttendancePdf({ ...base, employees: [] }, hooks)).toThrow(/empleado/i);
    expect(() => renderAttendancePdf({ ...base, employees: Array.from({ length: 101 }, (_, index) => ({ ...employee, id: String(index) })) }, hooks))
      .toThrow(/100/i);
  });
});
