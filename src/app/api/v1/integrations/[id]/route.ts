import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { ApiError, apiFailure, apiJson, getProtectedPrincipal } from "@/server/api/http";
import { revokeApiToken } from "@/server/auth/api-tokens";
import { getAppDatabase } from "@/server/database/app-database";
import { writeAuditEvent } from "@/server/security/audit";
import { isSameOriginRequest } from "@/server/security/environment";

export const runtime = "nodejs";

export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const requestId = randomUUID();
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getProtectedPrincipal(request, "users:manage");
    if (principal.kind !== "user") throw new ApiError(403, "forbidden", "Solo una sesión administradora puede revocar integraciones.");
    const { id } = await context.params;
    const database = getAppDatabase();
    const revoked = database.transaction(() => {
      const didRevoke = revokeApiToken(database, id, Date.now());
      if (didRevoke) writeAuditEvent(database, { actorUserId: principal.id, action: "integration.revoked", outcome: "success", requestId });
      return didRevoke;
    })();
    if (!revoked) throw new ApiError(404, "integration_not_found", "La integración no está disponible.");
    return apiJson({ revoked: true }, 200, requestId);
  } catch (error) {
    return apiFailure(error, requestId);
  }
}
