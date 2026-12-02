import { NextRequest } from "next/server";
import { z } from "zod";
import { getActivePrincipal } from "@/server/auth/session";
import { apiJson, readJsonBody } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { createPdfTemplate } from "@/server/reporting/templates";
import { assertTemplateMutationOrigin, templateFailure } from "../../http";

export const runtime = "nodejs";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    assertTemplateMutationOrigin(request);
    const principal = await getActivePrincipal("templates:manage");
    const { id } = await context.params;
    const { name } = z.object({ name: z.string().trim().min(1).max(120) }).strict().parse(await readJsonBody(request, 4096));
    return apiJson({ template: createPdfTemplate(getAppDatabase(), principal.id, { name, sourceTemplateId: id }) }, 201);
  } catch (error) {
    return templateFailure(error);
  }
}
