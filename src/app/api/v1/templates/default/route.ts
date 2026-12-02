import { NextRequest } from "next/server";
import { getActivePrincipal } from "@/server/auth/session";
import { apiFailure, apiJson, ApiError, readJsonBody } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { isSameOriginRequest } from "@/server/security/environment";
import { getPdfTemplate, listPdfTemplateRevisions, savePdfTemplate, TemplateAssetError, TemplateConflictError, updatePdfTemplate } from "@/server/reporting/templates";
import { pdfTemplateSchema } from "@/lib/pdf-template";
import { z } from "zod";
import { templateFailure, templateUpdateSchema } from "../http";

export const runtime = "nodejs";

export async function GET() {
  try {
    await getActivePrincipal("templates:manage");
    return apiJson(getPdfTemplate(getAppDatabase()));
  } catch (error) {
    return apiFailure(error);
  }
}

export async function PUT(request: NextRequest) {
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getActivePrincipal("templates:manage");
    const body = z.object({ expectedVersion: z.number().int().min(0), definition: pdfTemplateSchema }).strict()
      .parse(await readJsonBody(request, 65_536));
    try {
      const database = getAppDatabase();
      const saved = savePdfTemplate(database, principal.id, body.expectedVersion, body.definition);
      return apiJson({ ...saved, revisions: listPdfTemplateRevisions(database) });
    } catch (error) {
      if (error instanceof TemplateConflictError) {
        throw new ApiError(409, "template_conflict", error.message);
      }
      if (error instanceof TemplateAssetError) throw new ApiError(422, "invalid_template_asset", error.message);
      throw error;
    }
  } catch (error) {
    return apiFailure(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getActivePrincipal("templates:manage");
    const input = templateUpdateSchema.parse(await readJsonBody(request, 128 * 1024));
    const database = getAppDatabase();
    try {
      const template = updatePdfTemplate(database, principal.id, "default", input.expectedVersion, input);
      return apiJson({ template, revisions: listPdfTemplateRevisions(database, template.id) });
    } catch (error) {
      if (error instanceof TemplateConflictError) throw new ApiError(409, "template_conflict", error.message);
      return templateFailure(error);
    }
  } catch (error) {
    return apiFailure(error);
  }
}
