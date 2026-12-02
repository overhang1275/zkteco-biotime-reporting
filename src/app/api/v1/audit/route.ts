import { z } from "zod";
import { ApiError, apiFailure, apiJson, queryParameter } from "@/server/api/http";
import { getActivePrincipal } from "@/server/auth/session";
import { getAppDatabase } from "@/server/database/app-database";
import { listAuditEvents } from "@/server/security/audit";

export const runtime = "nodejs";

const cursorSchema = z.object({ occurredAt: z.number().int().nonnegative(), id: z.string().uuid() }).strict();

export async function GET(request: Request) {
  try {
    await getActivePrincipal("audit:read");
    const url = new URL(request.url);
    const rawLimit = queryParameter(url, "limit");
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ApiError(400, "invalid_limit", "El límite debe ser un número entre 1 y 100.");
    const rawCursor = queryParameter(url, "cursor");
    let cursor: { occurredAt: number; id: string } | undefined;
    if (rawCursor) {
      let value: unknown;
      try { value = JSON.parse(Buffer.from(rawCursor, "base64url").toString("utf8")) as unknown; }
      catch { throw new ApiError(400, "invalid_cursor", "El cursor no es válido."); }
      const parsed = cursorSchema.safeParse(value);
      if (!parsed.success) throw new ApiError(400, "invalid_cursor", "El cursor no es válido.");
      cursor = parsed.data;
    }
    const page = listAuditEvents(getAppDatabase(), { limit, ...(cursor ? { cursor } : {}) });
    return apiJson({
      items: page.items,
      nextCursor: page.nextCursor ? Buffer.from(JSON.stringify(page.nextCursor)).toString("base64url") : null,
    });
  } catch (error) {
    return apiFailure(error);
  }
}
