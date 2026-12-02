import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiError, apiFailure, apiJson, getProtectedPrincipal, readJsonBody } from "@/server/api/http";
import { createApiToken, listApiTokens, apiTokenScopes } from "@/server/auth/api-tokens";
import { getAppDatabase } from "@/server/database/app-database";
import { writeAuditEvent } from "@/server/security/audit";
import { isSameOriginRequest } from "@/server/security/environment";

export const runtime = "nodejs";
const createSchema = z.object({
  label: z.string().trim().min(1).max(120),
  scopes: z.array(z.enum(apiTokenScopes)).min(1).max(apiTokenScopes.length),
  expiresAt: z.string().datetime({ offset: true }).nullable().refine((value) => value === null || Date.parse(value) > Date.now(), "La expiración debe ser futura."),
}).strict();

export async function GET(request: NextRequest) {
  try {
    await getProtectedPrincipal(request, "users:manage");
    return apiJson({ items: listApiTokens(getAppDatabase()) });
  } catch (error) {
    return apiFailure(error);
  }
}

export async function POST(request: NextRequest) {
  const requestId = randomUUID();
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getProtectedPrincipal(request, "users:manage");
    if (principal.kind !== "user") throw new ApiError(403, "forbidden", "Solo una sesión administradora puede crear integraciones.");
    const input = createSchema.parse(await readJsonBody(request, 4_096));
    const database = getAppDatabase();
    const token = database.transaction(() => {
      const created = createApiToken(database, principal.id, {
        label: input.label,
        scopes: input.scopes,
        expiresAt: input.expiresAt === null ? null : Date.parse(input.expiresAt),
      });
      writeAuditEvent(database, { actorUserId: principal.id, action: "integration.created", outcome: "success", requestId });
      return created;
    })();
    return apiJson(token, 201, requestId);
  } catch (error) {
    return apiFailure(error, requestId);
  }
}
