import { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, apiFailure, apiJson, getProtectedPrincipal, queryParameter } from "@/server/api/http";
import { getAttendanceSnapshotPage } from "@/server/reporting/attendance";
import { getAppDatabase } from "@/server/database/app-database";

export const runtime = "nodejs";
const pageSchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(25) }).strict();

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const principal = await getProtectedPrincipal(request, "attendance:read");
    if (principal.kind !== "user") throw new ApiError(403, "forbidden", "La integración no puede consultar capturas humanas.");
    const { id } = await context.params;
    const url = new URL(request.url);
    const { limit } = pageSchema.parse({ limit: queryParameter(url, "limit") });
    return apiJson(getAttendanceSnapshotPage(getAppDatabase(), principal, id, {
      limit,
      cursor: queryParameter(url, "cursor"),
    }));
  } catch (error) {
    return apiFailure(error);
  }
}
