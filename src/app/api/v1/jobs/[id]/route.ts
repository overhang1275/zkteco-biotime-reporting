import { getActivePrincipal } from "@/server/auth/session";
import { ApiError, apiFailure, apiJson } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { deleteJob, getJob } from "@/server/reporting/jobs";
import { isSameOriginRequest } from "@/server/security/environment";

export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const principal = await getActivePrincipal("reports:read:own");
    const { id } = await context.params;
    return apiJson({ job: getJob(getAppDatabase(), principal, id) });
  } catch (error) {
    return apiFailure(error);
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getActivePrincipal("reports:read:own");
    const { id } = await context.params;
    await deleteJob(getAppDatabase(), principal, id, process.env.DATA_DIR ?? "./data");
    return apiJson({ deleted: true });
  } catch (error) {
    return apiFailure(error);
  }
}
