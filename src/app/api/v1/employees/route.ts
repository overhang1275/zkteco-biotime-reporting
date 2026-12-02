import { NextRequest } from "next/server";
import { z } from "zod";
import { apiFailure, apiJson, decodePageCursor, encodePageCursor, getProtectedPrincipal, queryParameter } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { searchEmployees } from "@/server/biotime/queries";

export const runtime = "nodejs";
const pageSchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(25) }).strict();

export async function GET(request: NextRequest) {
  try {
    await getProtectedPrincipal(request, "attendance:read", "employees:read");
    const url = new URL(request.url);
    const page = pageSchema.parse({ limit: queryParameter(url, "limit") });
    const q = queryParameter(url, "q");
    const departmentId = queryParameter(url, "departmentId");
    const filters = { ...(q === undefined ? {} : { q }), ...(departmentId === undefined ? {} : { departmentId }) };
    const { items, nextOffset } = await searchEmployees({
      ...filters,
      limit: page.limit,
      offset: decodePageCursor(queryParameter(url, "cursor"), filters),
    }, getAppDatabase());
    return apiJson({ items, nextCursor: encodePageCursor(nextOffset, filters) });
  } catch (error) {
    return apiFailure(error);
  }
}
