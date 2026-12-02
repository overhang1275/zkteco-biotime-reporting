import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { ApiError, apiFailure, apiJson, readJsonBody } from "@/server/api/http";
import { getActivePrincipal } from "@/server/auth/session";
import { getAppDatabase } from "@/server/database/app-database";
import { isSameOriginRequest } from "@/server/security/environment";
import { getExportSettings, saveExportSettings } from "@/server/settings/export";

export const runtime = "nodejs";

export async function GET() {
  try {
    await getActivePrincipal("settings:manage");
    return apiJson({ settings: getExportSettings(getAppDatabase()) });
  } catch (error) {
    return apiFailure(error);
  }
}

export async function PUT(request: NextRequest) {
  const requestId = randomUUID();
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getActivePrincipal("settings:manage");
    const settings = saveExportSettings(getAppDatabase(), principal, await readJsonBody(request, 64 * 1024), requestId);
    return apiJson({ settings }, 200, requestId);
  } catch (error) {
    return apiFailure(error, requestId);
  }
}
