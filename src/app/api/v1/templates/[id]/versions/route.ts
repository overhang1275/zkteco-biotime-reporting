import { NextRequest } from "next/server";
import { z } from "zod";
import { getActivePrincipal } from "@/server/auth/session";
import { ApiError, apiJson, readJsonBody } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { isSameOriginRequest } from "@/server/security/environment";
import {
  listPdfTemplateRevisions, restorePdfTemplateRevision, TemplateAssetError, TemplateConflictError,
  TemplateRevisionNotFoundError,
} from "@/server/reporting/templates";
import { templateFailure } from "../../http";

export const runtime = "nodejs";

export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    await getActivePrincipal("templates:manage");
    const { id } = await context.params;
    return apiJson({ items: listPdfTemplateRevisions(getAppDatabase(), id) });
  } catch (error) { return templateFailure(error); }
}

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getActivePrincipal("templates:manage");
    const { id } = await context.params;
    const input = z.object({ expectedVersion: z.number().int().min(0), restoreVersion: z.number().int().min(1) }).strict()
      .parse(await readJsonBody(request, 4096));
    const database = getAppDatabase();
    try {
      const template = restorePdfTemplateRevision(database, principal.id, input.expectedVersion, input.restoreVersion, id);
      return apiJson({ ...template, revisions: listPdfTemplateRevisions(database, id) });
    } catch (error) {
      if (error instanceof TemplateConflictError) throw new ApiError(409, "template_conflict", error.message);
      if (error instanceof TemplateRevisionNotFoundError) throw new ApiError(404, "template_revision_not_found", error.message);
      if (error instanceof TemplateAssetError) throw new ApiError(422, "invalid_template_asset", error.message);
      throw error;
    }
  } catch (error) { return templateFailure(error); }
}
