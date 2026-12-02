import { describe, expect, it } from "vitest";
import { defaultPdfTemplate, pdfTemplateSchema, screenPointToPagePoint } from "../../src/lib/pdf-template";

describe("PDF template geometry", () => {
  it("starts with editable fields inside a landscape letter page", () => {
    const template = pdfTemplateSchema.parse(defaultPdfTemplate);

    expect(template.page).toEqual({ width: 792, height: 612 });
    expect(template.elements.length).toBeGreaterThan(5);
    expect(template.elements.every(({ x, y, width, height }) => x >= 0 && y >= 0 && x + width <= 792 && y + height <= 612)).toBe(true);
  });

  it("converts pointer coordinates from the rendered view to page points", () => {
    expect(screenPointToPagePoint({ clientX: 60, clientY: 30 }, { left: 10, top: 10, width: 600, height: 300 }, { width: 792, height: 396 }))
      .toEqual({ x: 66, y: 26.4 });
  });

  it("rejects elements outside the physical page", () => {
    const invalid = structuredClone(defaultPdfTemplate);
    invalid.elements[0].x = 790;

    expect(pdfTemplateSchema.safeParse(invalid).success).toBe(false);
  });
});
