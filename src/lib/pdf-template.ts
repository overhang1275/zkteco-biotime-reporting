import { z } from "zod";

const elementKeys = ["employeeCode", "employeeName", "position", "week", "startDay", "endDay", "month", "year", "signature", "photo", "attendancePrimary", "attendanceSecondary"] as const;
const templateElementSchema = z.object({
  id: z.enum(elementKeys),
  label: z.string().min(1).max(80),
  x: z.number().finite().min(0).max(792),
  y: z.number().finite().min(0).max(612),
  width: z.number().finite().positive().max(792),
  height: z.number().finite().positive().max(612),
  fontSize: z.number().finite().min(6).max(48),
  fontFamily: z.enum(["helvetica", "times", "courier"]).default("helvetica"),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  align: z.enum(["left", "center", "right"]),
}).strict();

export const pdfTemplateSchema = z.object({
  schemaVersion: z.literal(1),
  page: z.object({ width: z.literal(792), height: z.literal(612) }).strict(),
  backgroundAssetId: z.string().uuid().nullable().default(null),
  elements: z.array(templateElementSchema).length(elementKeys.length),
}).strict().superRefine((template, context) => {
  const ids = new Set<string>();
  for (const [index, element] of template.elements.entries()) {
    if (ids.has(element.id)) context.addIssue({ code: "custom", path: ["elements", index, "id"], message: "El campo está duplicado." });
    ids.add(element.id);
    if (element.x + element.width > template.page.width || element.y + element.height > template.page.height) {
      context.addIssue({ code: "custom", path: ["elements", index], message: "El campo debe quedar dentro del papel." });
    }
  }
  if (elementKeys.some((key) => !ids.has(key))) context.addIssue({ code: "custom", path: ["elements"], message: "La plantilla requiere todos los campos conocidos." });
});

export type PdfTemplate = z.infer<typeof pdfTemplateSchema>;

export const defaultPdfTemplate: PdfTemplate = {
  schemaVersion: 1,
  page: { width: 792, height: 612 },
  backgroundAssetId: null,
  elements: [
    { id: "employeeCode", label: "Código", x: 655, y: 105, width: 120, height: 28, fontSize: 16, fontFamily: "helvetica", color: "#111111", align: "left" },
    { id: "employeeName", label: "Nombre", x: 90, y: 105, width: 250, height: 28, fontSize: 16, fontFamily: "helvetica", color: "#111111", align: "left" },
    { id: "position", label: "Puesto", x: 505, y: 105, width: 140, height: 28, fontSize: 12, fontFamily: "helvetica", color: "#111111", align: "left" },
    { id: "week", label: "Semana", x: 97, y: 135, width: 48, height: 28, fontSize: 16, fontFamily: "helvetica", color: "#111111", align: "left" },
    { id: "startDay", label: "Día inicial", x: 202, y: 135, width: 45, height: 28, fontSize: 16, fontFamily: "helvetica", color: "#111111", align: "left" },
    { id: "endDay", label: "Día final", x: 288, y: 135, width: 45, height: 28, fontSize: 16, fontFamily: "helvetica", color: "#111111", align: "left" },
    { id: "month", label: "Mes", x: 468, y: 135, width: 90, height: 28, fontSize: 16, fontFamily: "helvetica", color: "#111111", align: "left" },
    { id: "year", label: "Año", x: 670, y: 135, width: 55, height: 28, fontSize: 16, fontFamily: "helvetica", color: "#111111", align: "left" },
    { id: "signature", label: "Firma", x: 511, y: 415, width: 180, height: 28, fontSize: 12, fontFamily: "helvetica", color: "#111111", align: "center" },
    { id: "photo", label: "Fotografía", x: 576, y: 204, width: 108, height: 144, fontSize: 12, fontFamily: "helvetica", color: "#111111", align: "center" },
    { id: "attendancePrimary", label: "Tabla de checadas", x: 45, y: 180, width: 250, height: 350, fontSize: 11, fontFamily: "helvetica", color: "#111111", align: "left" },
    { id: "attendanceSecondary", label: "Tabla adicional", x: 320, y: 180, width: 250, height: 350, fontSize: 11, fontFamily: "helvetica", color: "#111111", align: "left" },
  ],
};

export function screenPointToPagePoint(
  point: { clientX: number; clientY: number },
  rect: { left: number; top: number; width: number; height: number },
  page: { width: number; height: number },
): { x: number; y: number } {
  return {
    x: (point.clientX - rect.left) * page.width / rect.width,
    y: (point.clientY - rect.top) * page.height / rect.height,
  };
}
