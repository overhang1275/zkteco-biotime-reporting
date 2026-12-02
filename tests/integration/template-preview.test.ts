import { describe, expect, it } from "vitest";
import { defaultPdfTemplate } from "../../src/lib/pdf-template";
import { renderTemplatePreview } from "../../src/server/reporting/pdf/preview";

describe("template PDF preview", () => {
  it("renders the supplied template through the PDF worker thread with synthetic data", async () => {
    const pdf = await renderTemplatePreview(defaultPdfTemplate, new AbortController().signal);

    expect(Buffer.from(pdf).subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.byteLength).toBeGreaterThan(1_000);
  });
});
