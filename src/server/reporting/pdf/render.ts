import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import { z } from "zod";
import { defaultPdfTemplate, pdfTemplateSchema, type PdfTemplate } from "../../../lib/pdf-template.ts";

const MAX_EMPLOYEES = 100;
const MAX_PUNCHES = 50_000;
const FIRST_TABLE_ROWS = 13;
const PAGE_WIDTH_IN = 11;
const PAGE_HEIGHT_IN = 8.5;
const MONTHS = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

const imageBytes = z.instanceof(Uint8Array).refine((value) => value.byteLength > 0);
const punchSchema = z.object({ date: z.string().min(1).max(32), time: z.string().min(1).max(32), terminalAlias: z.string().max(256).nullable() }).strict();
const employeeSchema = z.object({
  id: z.string().min(1).max(128),
  code: z.string().min(1).max(128),
  firstName: z.string().max(160).nullable(),
  lastName: z.string().max(160).nullable(),
  positionName: z.string().max(256).nullable(),
  departmentName: z.string().max(256).nullable(),
  photo: imageBytes.optional(),
  punches: z.array(punchSchema).max(MAX_PUNCHES),
}).strict();
const inputSchema = z.object({
  period: z.object({ from: z.iso.date(), to: z.iso.date(), weekNumber: z.string().regex(/^\d{1,2}$/) }).strict()
    .refine(({ from, to }) => from <= to, "El periodo PDF no es válido."),
  background: imageBytes,
  template: pdfTemplateSchema.default(defaultPdfTemplate),
  employees: z.array(employeeSchema)
    .min(1, "El lote debe incluir al menos un empleado.")
    .max(MAX_EMPLOYEES, `El lote admite hasta ${MAX_EMPLOYEES} empleados.`),
}).strict();

export type PdfRenderInput = z.input<typeof inputSchema>;
export type PdfRenderWarning = { code: "optional_photo_invalid"; employeeId: string };
export type PdfRenderHooks = {
  isCancelled: () => boolean;
  onEmployeeComplete: (completedEmployees: number) => void;
  onWarning: (warning: PdfRenderWarning) => void;
};

export class PdfRenderCancelledError extends Error {
  constructor() {
    super("La generación PDF fue cancelada.");
  }
}

export function renderAttendancePdf(rawInput: unknown, hooks: PdfRenderHooks): Buffer {
  const input = inputSchema.parse(rawInput);
  const totalPunches = input.employees.reduce((count, employee) => count + employee.punches.length, 0);
  if (totalPunches > MAX_PUNCHES) throw new Error(`El lote supera el límite de ${MAX_PUNCHES} checadas.`);

  const backgroundFormat = detectImageFormat(input.background);
  if (!backgroundFormat) throw new Error("El fondo debe ser una imagen PNG o JPEG válida.");

  const document = new jsPDF({ orientation: "landscape", unit: "in", format: [8.5, 11] });
  const renderedPages = new Set<number>();
  const warnedPhotos = new Set<string>();

  for (const [employeeIndex, employee] of input.employees.entries()) {
    if (hooks.isCancelled()) throw new PdfRenderCancelledError();
    if (employeeIndex > 0) document.addPage();

    const ensurePage = () => {
      const pageNumber = document.getCurrentPageInfo().pageNumber;
      if (renderedPages.has(pageNumber)) return;
      renderedPages.add(pageNumber);
      document.addImage(input.background, backgroundFormat, 0, 0, PAGE_WIDTH_IN, PAGE_HEIGHT_IN);
      drawEmployeeFields(document, employee, input.period, input.template);
      if (employee.photo) {
        const photoFormat = detectImageFormat(employee.photo);
        try {
          if (!photoFormat) throw new Error("invalid photo bytes");
          const photo = input.template.elements.find(({ id }) => id === "photo")!;
          document.addImage(employee.photo, photoFormat, photo.x / 72, photo.y / 72, photo.width / 72, photo.height / 72);
        } catch {
          if (!warnedPhotos.has(employee.id)) {
            warnedPhotos.add(employee.id);
            hooks.onWarning({ code: "optional_photo_invalid", employeeId: employee.id });
          }
        }
      }
    };

    ensurePage();
    const rows = employee.punches.map((punch) => [punch.date, punch.time, punch.terminalAlias ?? ""]);
    const tableOptions = (id: "attendancePrimary" | "attendanceSecondary") => {
      const table = input.template.elements.find((element) => element.id === id)!;
      return {
      head: [["Fecha", "Hora", "Dispositivo"]],
      styles: { font: table.fontFamily, fontSize: table.fontSize, textColor: hexToRgb(table.color) },
      headStyles: {
        fontStyle: "bold" as const,
        halign: "center" as const,
        fillColor: [31, 41, 55] as [number, number, number],
        textColor: [255, 255, 255] as [number, number, number],
      },
      tableWidth: table.width / 72,
      startY: table.y / 72,
      margin: {
        left: table.x / 72,
        right: (input.template.page.width - table.x - table.width) / 72,
        bottom: (input.template.page.height - table.y - table.height) / 72,
      },
      willDrawPage: ensurePage,
      };
    };

    autoTable(document, { ...tableOptions("attendancePrimary"), body: rows.slice(0, FIRST_TABLE_ROWS) });
    autoTable(document, {
      ...tableOptions("attendanceSecondary"),
      body: rows.slice(FIRST_TABLE_ROWS),
    });

    if (hooks.isCancelled()) throw new PdfRenderCancelledError();
    hooks.onEmployeeComplete(employeeIndex + 1);
  }

  return Buffer.from(document.output("arraybuffer"));
}

function drawEmployeeFields(
  document: jsPDF,
  employee: z.infer<typeof employeeSchema>,
  period: z.infer<typeof inputSchema.shape.period>,
  template: PdfTemplate,
): void {
  const name = [employee.firstName, employee.lastName].filter(Boolean).join(" ");
  const [year, month] = period.to.split("-");
  const values: Record<string, string> = {
    employeeCode: employee.code,
    employeeName: name,
    position: employee.positionName ?? "",
    week: period.weekNumber,
    startDay: period.from.slice(8, 10),
    endDay: period.to.slice(8, 10),
    month: MONTHS[Number(month) - 1],
    year,
    signature: name,
  };

  for (const element of template.elements) {
    const value = values[element.id];
    if (value === undefined) continue;
    let fontSize = element.fontSize;
    let lines: string[] = [];
    while (fontSize >= 6) {
      document.setFont(element.fontFamily, "normal");
      document.setFontSize(fontSize);
      lines = document.splitTextToSize(value || " ", element.width / 72);
      if (lines.length * fontSize <= element.height) break;
      fontSize -= 1;
    }
    if (fontSize < 6) {
      throw new Error(`El contenido no cabe en el campo ${element.label} de la plantilla.`);
    }

    const anchorX = element.align === "center" ? element.x + element.width / 2
      : element.align === "right" ? element.x + element.width : element.x;
    document.setTextColor(...hexToRgb(element.color));
    document.setFontSize(fontSize);
    document.text(lines, anchorX / 72, (element.y + fontSize) / 72, {
      align: element.align,
      lineHeightFactor: 1.15,
    });
  }
}

function hexToRgb(color: string): [number, number, number] {
  return [1, 3, 5].map((offset) => Number.parseInt(color.slice(offset, offset + 2), 16)) as [number, number, number];
}

function detectImageFormat(bytes: Uint8Array): "PNG" | "JPEG" | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).every((byte, index) => byte === [137, 80, 78, 71, 13, 10, 26, 10][index])) return "PNG";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "JPEG";
  return null;
}
