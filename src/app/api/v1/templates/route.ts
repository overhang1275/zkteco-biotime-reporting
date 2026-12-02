import { NextRequest } from "next/server";
import { z } from "zod";
import { getActivePrincipal } from "@/server/auth/session";
import { apiJson, readJsonBody } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { createPdfTemplate, listPdfTemplates } from "@/server/reporting/templates";
import { assertTemplateMutationOrigin, templateFailure } from "./http";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const principal = await getActivePrincipal("templates:read");
    return apiJson({ items: listPdfTemplates(getAppDatabase(), principal.role === "admin" && request.nextUrl.searchParams.get("includeArchived") === "true")
      .filter(({ active }) => principal.role === "admin" || active) });
  } catch (error) {
    return templateFailure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertTemplateMutationOrigin(request);
    const principal = await getActivePrincipal("templates:manage");
    const input = z.object({
      name: z.string().trim().min(1).max(120), sourceTemplateId: z.string().min(1).max(128).optional(),
      departmentIds: z.array(z.string().min(1).max(128)).max(500).optional(),
    }).strict().parse(await readJsonBody(request, 65_536));
    return apiJson({ template: createPdfTemplate(getAppDatabase(), principal.id, input) }, 201);
  } catch (error) {
    return templateFailure(error);
  }
}
