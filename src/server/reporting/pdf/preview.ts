import sharp from "sharp";
import { pdfTemplateSchema, type PdfTemplate } from "../../../lib/pdf-template";
import { renderPdfInThread } from "../../../worker/processors/render-thread-client";

export async function renderTemplatePreview(rawTemplate: unknown, signal: AbortSignal, suppliedBackground?: Uint8Array): Promise<Buffer> {
  const template = pdfTemplateSchema.parse(rawTemplate);
  let background: Uint8Array<ArrayBuffer> | undefined;
  if (suppliedBackground) {
    background = new Uint8Array(suppliedBackground.byteLength);
    background.set(suppliedBackground);
  } else if (!template.backgroundAssetId) {
    const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background: "#ffffff" } }).png().toBuffer();
    background = new Uint8Array(bytes.byteLength);
    background.set(bytes);
  }
  if (!background) throw new Error("template_background_unavailable");
  const renderTemplate: PdfTemplate = template;
  return renderPdfInThread({
    period: { from: "2024-03-11", to: "2024-03-17", weekNumber: "10" },
    background,
    template: renderTemplate,
    employees: [{
      id: "synthetic-preview",
      code: "0007",
      firstName: "Persona",
      lastName: "de prueba",
      positionName: "Puesto sintético",
      departmentName: "Departamento de muestra",
      punches: [
        { date: "2024-03-11", time: "08:00:00", terminalAlias: "Terminal de muestra" },
        { date: "2024-03-11", time: "17:00:00", terminalAlias: "Terminal de muestra" },
      ],
    }],
  }, signal, () => undefined);
}
