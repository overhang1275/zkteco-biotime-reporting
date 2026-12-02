import { getActivePrincipal } from "@/server/auth/session";
import { apiFailure, apiJson, ApiError } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { requestJobCancellation } from "@/server/reporting/jobs";
import { isSameOriginRequest } from "@/server/security/environment";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getActivePrincipal("reports:read:own");
    const { id } = await context.params;
    return apiJson({ job: requestJobCancellation(getAppDatabase(), principal, id) });
  } catch (error) {
    return apiFailure(error);
  }
}
