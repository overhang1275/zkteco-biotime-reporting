import { NextRequest } from "next/server";
import { z } from "zod";
import { getActivePrincipal } from "@/server/auth/session";
import { ApiError, apiFailure, apiJson, readJsonBody } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import {
  getPdfTemplateById, setPdfTemplateArchived, setPdfTemplateDefault, TemplateConflictError, updatePdfTemplate,
  listPdfTemplateRevisions,
} from "@/server/reporting/templates";
import { assertTemplateMutationOrigin, templateFailure, templateUpdateSchema } from "../http";

export const runtime = "nodejs";
const stateSchema = z.object({ archived: z.boolean().optional(), isDefault: z.literal(true).optional() }).strict()
  .refine((value) => Number(value.archived !== undefined) + Number(value.isDefault !== undefined) === 1);

export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    await getActivePrincipal("templates:manage");
    const { id } = await context.params;
    return apiJson({ template: getPdfTemplateById(getAppDatabase(), id) });
  } catch (error) {
    return templateFailure(error);
  }
}

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    assertTemplateMutationOrigin(request);
    const principal = await getActivePrincipal("templates:manage");
    const { id } = await context.params;
    const input = templateUpdateSchema.parse(await readJsonBody(request, 128 * 1024));
    const database = getAppDatabase();
    const template = updatePdfTemplate(database, principal.id, id, input.expectedVersion, input);
    return apiJson({ template, revisions: listPdfTemplateRevisions(database, id) });
  } catch (error) {
    if (error instanceof TemplateConflictError) return apiFailure(new ApiError(409, "template_conflict", error.message));
    return templateFailure(error);
  }
}

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    assertTemplateMutationOrigin(request);
    const principal = await getActivePrincipal("templates:manage");
    const { id } = await context.params;
    const input = stateSchema.parse(await readJsonBody(request, 4096));
    const database = getAppDatabase();
    const template = input.archived !== undefined
      ? setPdfTemplateArchived(database, principal.id, id, input.archived)
      : setPdfTemplateDefault(database, principal.id, id);
    return apiJson({ template });
  } catch (error) {
    return templateFailure(error);
  }
}
