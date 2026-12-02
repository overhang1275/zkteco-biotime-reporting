import { NextRequest } from "next/server";
import { apiFailure, apiJson, getProtectedPrincipal } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { listDepartments } from "@/server/biotime/queries";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    await getProtectedPrincipal(request, "attendance:read", "departments:read");
    const items = (await listDepartments(getAppDatabase())).filter((department) => department.visible);
    return apiJson({ items, nextCursor: null });
  } catch (error) {
    return apiFailure(error);
  }
}
